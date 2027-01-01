import { setTimeout, clearTimeout } from "node:timers";
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { ErrorCode, McpError, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { callLimit, toolPrefix, toolName, workspaceId, type Row } from "../shared/contracts";
import { EnvironmentError } from "./environment";
import { Connection, type SignInEvent } from "./connection";
import { Callbacks } from "./oauth";
import { ConfigFileError, digest, Store, type WorkspaceInfo } from "./store";

const searchLimit = 10;
const descriptionLimit = 160;
const headLines = 20;
const headBytes = 4000;
// Added to the system prompt in search mode, so agents look here before deciding an MCP tool is missing.
export const searchInstructions =
  "MCP tools from MCP Proxy are not in ToolSearch: find them with mcp_search and run them with mcp_call. When an MCP tool looks missing, run mcp_search before deciding it is unavailable; it doesn't list your own mcp__paseo__ tools. For big results, give mcp_call saveTo (a file to read or grep) or maxBytes.";
// What mcp_search says when it finds nothing. An agent may be looking for one of its own tools, so say where those are.
const noMatches =
  "No matching MCP tools. This search only lists tools of servers connected through MCP Proxy. Tools from Paseo and its plugins are a Paseo agent's own tools: call them by their full name, mcp__paseo__<name> (in Codex's code mode they are in ALL_TOOLS).";

// The first line of a tool description, kept short.
function oneLine(description: string) {
  const line = description.trim().split("\n")[0].trim();
  return line.length > descriptionLimit ? line.slice(0, descriptionLimit - 1) + "…" : line;
}
// A result as plain text: text blocks as they are, any other block as JSON.
function plainText(result: { text: string; structuredContent?: unknown }, upstream?: CallToolResult) {
  const content = upstream?.content;
  if (Array.isArray(content) && content.length)
    return content.map((b) => (b.type === "text" ? b.text : JSON.stringify(b))).join("\n");
  if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
  return result.text;
}
// The longest start of text that fits in max bytes, never splitting a character.
function cutBytes(text: string, max: number) {
  const bytes = Buffer.from(text);
  if (bytes.length <= max) return text;
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString();
}
function inside(path: string, root: string) {
  const r = relative(root, path);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}
// saveTo writes only inside the agent's project folder or the temp folder, and never through a link.
function savePath(saveTo: string, scope: string) {
  const roots = [scope, tmpdir()].filter((r) => r && isAbsolute(r));
  const path = isAbsolute(saveTo) || !scope ? resolve(saveTo) : resolve(scope, saveTo);
  const where = "saveTo must be inside the project folder or " + tmpdir();
  if (!roots.some((r) => inside(path, r))) throw new Error(where + ".");
  mkdirSync(dirname(path), { recursive: true });
  const real = realpathSync(dirname(path));
  if (!roots.some((r) => inside(join(real, "x"), realpathSync(r)))) throw new Error(where + ", not behind a link.");
  let link = false;
  try {
    link = lstatSync(path).isSymbolicLink();
  } catch {}
  if (link) throw new Error("saveTo must not be a link.");
  return path;
}

// Turning an upstream schema into zod is slow, and the endpoint makes a session for every request. So each is turned
// once, when first needed, and kept with the tool as its MCP listed it: a new listing brings new objects.
const inputs = new WeakMap<Tool, z.ZodType>();
function inputOf(tool: Tool) {
  let input = inputs.get(tool);
  if (input) return input;
  try {
    input = z.fromJSONSchema(tool.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
    z.toJSONSchema(input);
  } catch {
    input = z.looseObject({});
  }
  inputs.set(tool, input);
  return input;
}

// Our own limit ran out, or Node gave up on a server that sent nothing for 5 minutes. A cancelled call and an error
// the server returned are not timeouts, though the SDK may give them the same code.
function timedOut(error: unknown, limit: number) {
  if (error instanceof McpError)
    return (
      error.code === ErrorCode.RequestTimeout && (error.data as { timeout?: number } | undefined)?.timeout === limit
    );
  const cause = error instanceof Error ? (error.cause as { code?: string } | undefined) : undefined;
  return cause?.code === "UND_ERR_HEADERS_TIMEOUT";
}

// A project's short name: the last folder of its path.
export function projectName(scope: string) {
  return scope.split(/[\\/]/).filter(Boolean).at(-1) ?? scope;
}
type Groups = string[] | (() => string[]);
export class ProxyRuntime {
  projects = new Set<string>();
  // Workspaces seen this run, by scope. Ones with their own MCPs are also saved in the store.
  workspaces = new Map<string, WorkspaceInfo>();
  activity: string[] = [];
  connections = new Map<string, Connection>();
  // Each connection's sign-in starts and ends, for whoever asked for the sign-in.
  onSignIn?: (connection: Connection, event: SignInEvent) => void;
  callbacks = new Callbacks(() => {
    try {
      return this.store.load("").oauthCallback;
    } catch {}
  });
  // The upstream result behind each agent tool result, for clients that speak MCP themselves.
  upstream = new WeakMap<object, CallToolResult>();
  constructor(readonly store: Store) {
    this.projects = store.trustedProjects();
    for (const [scope, info] of Object.entries(store.workspaces())) this.workspaces.set(scope, info);
  }
  // The scopes an agent there draws MCPs from, least specific first: global, project, workspace.
  chain(scope: string) {
    if (!scope) return [""];
    const workspace = this.workspaces.get(scope);
    if (!workspaceId(scope)) return ["", scope];
    return workspace?.project ? ["", workspace.project, scope] : ["", scope];
  }
  // A config file the proxy can't read, in words: whose file and where, never the file's full path.
  fileProblem(scope: string, error: unknown) {
    const id = workspaceId(scope);
    const who = !scope
      ? "Your global MCP file"
      : (id ? "Workspace " + (this.workspaces.get(scope)?.name || "this workspace") : "Project " + projectName(scope)) +
        ": its MCP file";
    if (!(error instanceof ConfigFileError)) return who + " can't be read.";
    return error.kind === "mistake"
      ? who + " has a mistake near line " + error.where + "."
      : who + " has a setting MCP Proxy doesn't understand, at " + error.where + ".";
  }
  // Higher wins when two scopes define the same MCP ID.
  rank(scope: string, of: string) {
    return this.chain(scope).indexOf(of);
  }
  // The group of a workspace, else of its project.
  groupOf(scope: string) {
    let groups;
    try {
      groups = this.store.groups();
    } catch {
      return undefined;
    }
    const chain = this.chain(scope);
    for (const s of [...chain].reverse()) {
      if (!s) continue;
      const id = workspaceId(s);
      const g = groups.find((g) => (id ? g.workspaces.includes(id) : g.projects.includes(s)));
      if (g) return g;
    }
    return undefined;
  }
  // Workspaces with their own MCPs, which stay connected like projects do.
  workspaceScopes() {
    return Object.keys(this.store.workspaces());
  }
  learn(scope: string, info: WorkspaceInfo) {
    this.workspaces.set(scope, info);
    if (Object.hasOwn(this.store.workspaces(), scope)) this.store.setWorkspace(scope, info);
  }
  log(scope: string, name: string, message: string) {
    this.activity.unshift([new Date().toISOString(), scope || "Global", name, message].join(" · "));
    this.activity.length = Math.min(100, this.activity.length);
  }
  remove(id: string) {
    this.connections.get(id)?.close();
    this.connections.delete(id);
  }
  close() {
    for (const id of this.connections.keys()) this.remove(id);
  }
  reconcile(scope: string, all = false) {
    const rows: Row[] = [];
    const errors: string[] = [];
    const active = new Set<string>();
    let disabled: string[] = [];
    const roots = new Set(all ? ["", ...this.projects, ...this.workspaceScopes()] : this.chain(scope));
    for (const root of roots) {
      try {
        const config = this.store.load(root);
        const env = this.store.environment(root);
        if (root === scope) disabled = config.disabled;
        for (const server of config.servers) {
          const id = digest(root, server);
          const disabled = this.store.isDisabled(root, server);
          const disconnected = this.store.isDisconnected(root, server);
          let connection: Connection | undefined;
          let trusted = !root;
          let problem = "";
          try {
            trusted = trusted || this.store.trusted(this.store.approval(root, server, env));
            if (trusted && !disabled && !disconnected) {
              const resolved = env.resolve(server);
              const fingerprint = digest(resolved);
              connection = this.connections.get(id);
              if (connection && connection.fingerprint !== fingerprint) {
                this.remove(id);
                connection = undefined;
              }
              if (!connection) {
                connection = new Connection(
                  resolved.server,
                  root,
                  this.store.secret(root, server, resolved.server),
                  () => this.store.persist(),
                  (msg) => this.log(root, server.name, msg),
                  fingerprint,
                  resolved.key ?? this.store.apiKey(root, server, resolved.server),
                  resolved.clientSecret ?? this.store.clientSecret(root, server, resolved.server),
                  this.callbacks,
                  (workspaceId(root) ? this.workspaces.get(root)?.directory : root) || undefined,
                );
                const made = connection;
                made.onSignIn = (event) => this.onSignIn?.(made, event);
                this.connections.set(id, connection);
              }
              active.add(id);
              void connection.refresh();
            }
          } catch (error) {
            if (!(error instanceof EnvironmentError)) throw error;
            problem = error.message;
          }
          rows.push({
            scope: root,
            id,
            server,
            trusted,
            disabled,
            status:
              problem ||
              (!trusted
                ? "Trust required"
                : disabled
                  ? "Disabled"
                  : disconnected
                    ? "Disconnected"
                    : (connection?.status ?? "Connecting")),
            tools: connection?.tools.map((t) => t.name) ?? [],
            signIn: connection?.signInUrl,
            ...(connection?.signInCancelled ? { signInCancelled: true } : {}),
            ...(connection?.signInFailure ? { signInFailure: connection.signInFailure } : {}),
            ...(connection?.signedIn ? { signedIn: true } : {}),
          });
        }
      } catch (error) {
        errors.push(this.fileProblem(root, error));
      }
    }
    for (const [id, c] of this.connections) if (roots.has(c.scope) && !active.has(id)) this.remove(id);
    return {
      rows,
      errors,
      disabled,
      projects: [...this.projects],
      activity: this.activity.filter((a) => [...roots].some((r) => a.includes(" · " + (r || "Global") + " · "))),
    };
  }
  attentionCount() {
    return [...this.connections.values()].filter(
      (c) => c.status === "Sign in required" || c.status === "Authentication required",
    ).length;
  }
  // What an agent there gets: global MCPs for everyone or its group, then project, then workspace ones. A more
  // specific scope replaces an MCP with the same ID, and its hidden list hides less specific ones.
  // `groups` overrides the scope's own group, e.g. for the local endpoint; a function is asked again every time.
  effective(scope: string, groups?: Groups) {
    const { rows, errors } = this.reconcile(scope);
    if (errors.length) return [];
    const chain = this.chain(scope);
    const own = this.groupOf(scope)?.name;
    const reach = (typeof groups === "function" ? groups() : groups) ?? (own ? [own] : []);
    let hidden: string[][];
    try {
      hidden = chain.map((s) => (s ? this.store.load(s).disabled : []));
    } catch {
      return [];
    }
    const reaches = (r: Row) => r.scope || !r.server.groups || r.server.groups.some((g) => reach.includes(g));
    const offered = rows.filter(reaches);
    return offered.filter((r) => {
      const rank = chain.indexOf(r.scope);
      return (
        !offered.some((p) => p.server.name === r.server.name && chain.indexOf(p.scope) > rank) &&
        !hidden.some((names, i) => i > rank && names.includes(r.server.name))
      );
    });
  }
  // Waits up to 3 s for the effective servers to list their tools.
  async ready(scope: string, groups?: Groups) {
    const rows = this.effective(scope, groups);
    let timer: NodeJS.Timeout | number | undefined;
    try {
      await Promise.race([
        Promise.all(rows.map((r) => this.connections.get(r.id)?.refresh())),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 3000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    return rows;
  }
  // `via` names a non-agent client in the activity log.
  async invoke(scope: string, c: Connection, tool: string, args: unknown, signal: AbortSignal, via = "") {
    const limit = (c.d.timeoutSeconds ?? callLimit) * 1000;
    const started = Date.now();
    try {
      const response = await c.client!.callTool({ name: tool, arguments: args as Record<string, unknown> }, undefined, {
        signal,
        timeout: limit,
      });
      this.log(scope, c.d.name, tool + (response.isError ? " failed" : " succeeded") + (via && " via " + via));
      const result = {
        text: JSON.stringify(response.content),
        structuredContent: response.structuredContent,
        isError: !!response.isError,
      };
      if (Array.isArray(response.content)) this.upstream.set(result, response as CallToolResult);
      return result;
    } catch (error) {
      c.checkAuthentication(error);
      if (timedOut(error, limit)) {
        const after = Math.round((Date.now() - started) / 1000) + " s";
        this.log(scope, c.d.name, tool + " timed out after " + after + (via && " via " + via));
        return {
          isError: true,
          text:
            `No answer from ${c.d.name} after ${after}, so MCP Proxy stopped waiting. The call may still have gone ` +
            "through, so check before you repeat it. The limit is timeoutSeconds in this MCP's definition.",
        };
      }
      this.log(scope, c.d.name, tool + " failed" + (via && " via " + via));
      // What the server itself answered. Other errors stay out: they can hold its address or a response body.
      if (error instanceof McpError && !signal.aborted) return { isError: true, text: error.message };
      return { isError: true, text: "MCP call failed or cancelled." };
    }
  }
  // mcp_call's saveTo and maxBytes: the full result goes to the file, a capped part to the agent.
  shape(result: { text: string; structuredContent?: unknown; isError: boolean }, path?: string, maxBytes?: number) {
    const text = plainText(result, this.upstream.get(result));
    const total = Buffer.byteLength(text);
    if (path !== undefined) {
      try {
        writeFileSync(path, text, { mode: 0o600 });
      } catch {
        return { isError: true, text: "Could not write saveTo; the result was not saved." };
      }
      const lines = text.split("\n");
      const head = cutBytes(lines.slice(0, headLines).join("\n"), maxBytes ?? headBytes);
      const saved = `Saved ${total} bytes (${text ? lines.length : 0} lines) to ${path}.`;
      return { isError: result.isError, text: head ? saved + "\nFirst lines:\n" + head : saved };
    }
    const shown = cutBytes(text, maxBytes!);
    const kept = Buffer.byteLength(shown);
    if (kept === total) return { isError: result.isError, text };
    const note = `\n[cut: showed ${kept} of ${total} bytes; pass saveTo for the full result]`;
    return { isError: result.isError, text: shown + note };
  }
  // Resolved on every call so servers connected after the session opened are usable. Takes no rows from before a wait:
  // what the scope may use can change while its MCPs list their tools.
  available(scope: string, groups?: Groups) {
    return this.effective(scope, groups).flatMap((r) => {
      const c = this.connections.get(r.id);
      if (!r.trusted || r.disabled || !c?.client) return [];
      return c.tools
        .filter((t) => !r.server.disabledTools.includes(t.name))
        .map((tool) => ({ name: toolName(r.server.name, tool.name), mcp: r.server.name, tool, c }));
    });
  }
  toolMode() {
    try {
      return this.store.load("").toolMode ?? "all";
    } catch {
      return "all";
    }
  }
  search(scope: string, taken: Set<string>, via = "", groups?: Groups) {
    const guidance = this.effective(scope, groups).flatMap((r) =>
      r.trusted && !r.disabled && r.server.instructions ? ["MCP " + r.server.name + ": " + r.server.instructions] : [],
    );
    const tools: AgentToolDefinition[] = [
      {
        name: "mcp_search",
        description: [
          "Find tools of the connected MCP servers by keyword. Returns up to " +
            searchLimit +
            " matches with name, MCP and a one-line description. Search an exact tool name, or pass schema: true, for the full description and input schema. Run one with mcp_call.",
          ...guidance,
        ].join("\n"),
        input: z.object({
          query: z
            .string()
            .describe("Keywords matched against tool names, MCP IDs and descriptions, or an exact tool name."),
          schema: z.boolean().optional().describe("Include every match's full description and input schema."),
        }),
        execute: async (input) => {
          const { query, schema } = input as { query: string; schema?: boolean };
          const exact = query.trim();
          const terms = query.toLowerCase().split(/\W+/).filter(Boolean);
          await this.ready(scope, groups);
          const matches = this.available(scope, groups)
            .filter((m) => !taken.has(m.name))
            .map((m) => {
              const text = [m.name, m.mcp, m.tool.description ?? ""].join(" ").toLowerCase();
              return {
                m,
                score: terms.filter((t) => text.includes(t)).length + (m.name === exact ? searchLimit * 100 : 0),
              };
            })
            .filter((x) => x.score || !terms.length)
            .sort((a, b) => b.score - a.score)
            .slice(0, searchLimit)
            .map(({ m }) =>
              schema || m.name === exact
                ? { name: m.name, mcp: m.mcp, description: m.tool.description ?? "", inputSchema: m.tool.inputSchema }
                : { name: m.name, mcp: m.mcp, description: oneLine(m.tool.description ?? "") },
            );
          return { text: matches.length ? JSON.stringify(matches) : noMatches };
        },
      },
      {
        name: "mcp_call",
        description:
          "Call an MCP tool by the name mcp_search returned. For big results, saveTo writes the full result to a file and returns its path, size and first lines; maxBytes caps what comes back.",
        input: z.object({
          name: z.string(),
          arguments: z.record(z.string(), z.unknown()).default({}),
          saveTo: z
            .string()
            .min(1)
            .optional()
            .describe(
              "File for the full result, in the project folder (relative paths start there) or the temp folder.",
            ),
          maxBytes: z
            .number()
            .int()
            .positive()
            .optional()
            .describe("Most bytes of the result to return; the rest is cut."),
        }),
        execute: async (input, { signal }) => {
          const {
            name,
            arguments: args,
            saveTo,
            maxBytes,
          } = input as {
            name: string;
            arguments: Record<string, unknown>;
            saveTo?: string;
            maxBytes?: number;
          };
          await this.ready(scope, groups);
          const m = this.available(scope, groups).find((m) => m.name === name && !taken.has(name));
          if (!m) return { isError: true, text: "MCP tool unavailable. Search again." };
          let path: string | undefined;
          try {
            path = saveTo === undefined ? undefined : savePath(saveTo, scope);
          } catch (error) {
            return { isError: true, text: (error as Error).message };
          }
          const result = await this.invoke(scope, m.c, m.tool.name, args, signal, via);
          // Without an answer there is nothing to save or cut, only the reason.
          if ((path === undefined && maxBytes === undefined) || !("structuredContent" in result)) return result;
          return this.shape(result, path, maxBytes);
        },
      },
    ];
    return { tools: tools.filter((t) => !taken.has(t.name)), instructions: [searchInstructions] };
  }
  async session(scope: string, taken: Set<string>, via = "", mode = this.toolMode(), groups?: Groups) {
    if (mode === "search") return this.search(scope, taken, via, groups);
    const result: AgentToolDefinition[] = [];
    const instructions: string[] = [];
    const rows = await this.ready(scope, groups);
    for (const row of rows) {
      const d = row.server;
      const endpoint = this.connections.get(row.id)?.d;
      if (!endpoint) continue;
      const start = result.length;
      for (const tool of this.connections.get(row.id)?.tools ?? []) {
        if (d.disabledTools.includes(tool.name)) continue;
        const name = toolName(d.name, tool.name);
        if (taken.has(name)) continue;
        taken.add(name);
        result.push({
          name,
          description: tool.description || name,
          get input() {
            return inputOf(tool);
          },
          execute: async (args, { signal }) => {
            // Toggling a sibling tool changes the approval digest but keeps this endpoint.
            const current = this.effective(scope, groups).find(
              (r) =>
                r.trusted &&
                r.scope === row.scope &&
                !r.disabled &&
                !r.server.disabledTools.includes(tool.name) &&
                this.store.endpoint(r.scope, r.server) === this.store.endpoint(row.scope, d),
            );
            const c = current && this.connections.get(current.id);
            if (
              !c?.client ||
              this.store.endpoint(row.scope, endpoint) !== this.store.endpoint(row.scope, c.d) ||
              !c.tools.some((t) => t.name === tool.name)
            )
              return { isError: true, text: "MCP tool unavailable. Refresh the session." };
            return this.invoke(scope, c, tool.name, args, signal, via);
          },
        });
      }
      if (result.length > start && d.instructions) {
        instructions.push(
          `MCP ${d.name} (tools beginning with ${toolPrefix(d.name)}, e.g. ${result[start].name})\n${d.instructions}`,
        );
      }
    }
    return { tools: result, instructions };
  }
}
