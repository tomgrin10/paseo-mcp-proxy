import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "@getpaseo/client";
import type { RpcInput } from "@getpaseo/plugin";
import {
  read,
  change,
  attention,
  attentionFeed,
  needsKey,
  groupName,
  trustCard,
  groupCard,
  signInLink,
  endpointAccess,
  cancelSignIn,
  defaultGroups,
  mcpId,
  scopeKind,
  workspaceId,
  workspaceScope,
} from "./shared/contracts";
import { Store, digest } from "./server/store";
import { ProxyRuntime, projectName } from "./server/proxy";
import { agentTools, loopback, type Capabilities } from "./server/tools";
import { Endpoint } from "./server/endpoint";
import { SignInAttention } from "./server/attention";
import { AttentionFeed } from "./server/attention-feed";
import { NextStep, askKey, groupKey, keepsTrust } from "./server/next-step";
import { finder, invokePlugin, type Find } from "./server/daemon";
import { pluginCaller, type CallPlugin } from "./server/call-plugin/index";
import type { AttentionReporterOptions } from "./server/call-plugin/attention";

// `deps` replaces the cross-plugin call, the resend timer and the call to its own RPC in tests.
export default function contribute(
  server: PluginServerContext,
  deps: {
    call?: CallPlugin;
    setTimer?: AttentionReporterOptions["setTimer"];
    self?: () => Promise<unknown>;
    find?: Find;
  } = {},
) {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const store = new Store(home);
  const rt = new ProxyRuntime(store);
  const endpoint = new Endpoint(rt, join(home, "plugin-data/lerenn/paseo-mcp-proxy/endpoint.key"));
  const signIns = new SignInAttention(rt, deps.call ?? pluginCaller(invokePlugin(home)), deps.setTimer);
  const find = deps.find ?? finder(home);
  // Who asked for each trust and sign-in. Kept on disk so a restart mid-sign-in still reaches the agent.
  const nextStep = new NextStep(
    join(home, "plugin-data/lerenn/paseo-mcp-proxy/next-step.json"),
    deps.self ?? (() => invokePlugin(home)("paseo-mcp-proxy", attention.name, {})),
    find.agent,
  );
  // Paseo 0.23+ has an API for the plugin's whole life. On 0.22 the hooks bring one.
  const lasting = (server as { paseo?: PaseoApi }).paseo;
  if (lasting) nextStep.use(lasting);
  // Every RPC that gets the Paseo API is registered here. Paseo 0.23 closes that API when the handler returns, so
  // nothing keeps it: messages that still wait go out before the RPC ends.
  type Handler = (input: unknown, context: PluginHandlerContext) => unknown;
  const register = server.handle as (contract: unknown, handler: Handler) => void;
  const handle = ((contract: unknown, handler: Handler) =>
    register(contract, async (input, context) => {
      try {
        return await handler(input, context);
      } finally {
        await nextStep.during(context.paseo);
      }
    })) as PluginServerContext["handle"];
  const search = () => rt.toolMode() === "search";
  rt.onSignIn = (c, event) => nextStep.signIn(askKey(c.scope, c.d.name), event, search());
  let last = 0;
  let unnamedKeys: Record<string, string> = {};
  let projectNames: Record<string, string> = {};
  const gone = new Set<string>();
  // Asks Paseo, and once more if that fails. A lookup that failed is never "not found": it throws.
  async function ask<T>(lookup: () => Promise<T>, failure: string): Promise<T> {
    try {
      return await lookup().catch(lookup);
    } catch (error) {
      const reason = error instanceof Error ? error.message.replace(/\.$/, "") : String(error);
      throw Error(failure + " (" + reason + "). MCP Proxy needs it to pick the MCPs. Try again in a moment.");
    }
  }
  async function discover(api: PaseoApi) {
    if (Date.now() - last < 30000) return;
    const { projects } = await ask(() => api.projects.list(), "Paseo couldn't list its projects");
    projectNames = Object.fromEntries(
      projects.map((p) => [p.projectRootPath, p.projectCustomName || p.projectDisplayName]),
    );
    unnamedKeys = Object.fromEntries(
      projects.flatMap((p) =>
        !p.projectCustomName && p.projectKey?.startsWith("remote:") ? [[p.projectRootPath, p.projectKey]] : [],
      ),
    );
    rt.projects = new Set(Object.keys(projectNames));
    for (const [id, connection] of rt.connections) {
      if (scopeKind(connection.scope) === "project" && !rt.projects.has(connection.scope)) rt.remove(id);
    }
    // Name the workspaces groups list, so the screen can show them. After a failed lookup the next call asks again.
    let ids: string[] = [];
    try {
      ids = store.groups().flatMap((g) => g.workspaces);
    } catch {}
    const named = await Promise.allSettled(ids.map((id) => workspace(api, workspaceScope(id))));
    if (named.every((n) => n.status === "fulfilled")) last = Date.now();
  }
  // Where a workspace is, from Paseo; `fresh` asks even when it is known. Undefined when Paseo no longer knows it.
  // When Paseo can't answer, the last known place stands; without one it throws.
  async function workspace(api: PaseoApi, scope: string, fresh = false) {
    const id = workspaceId(scope);
    if (!id) return undefined;
    const known = rt.workspaces.get(scope);
    if (!fresh && known?.name) return known;
    let w;
    try {
      // Paseo hides a workspace without a project from this API: only a second null means it is gone. The screen's
      // polls don't ask that again.
      w = await ask(async () => {
        const seen = await api.workspaces.ref(id).refresh();
        return seen ?? (!fresh && gone.has(id) ? null : await find.workspace(id));
      }, "Paseo couldn't look up this workspace");
    } catch (error) {
      if (known) return known;
      throw error;
    }
    if (!w) {
      gone.add(id);
      if (!fresh) return known;
      rt.workspaces.delete(scope);
      return undefined;
    }
    gone.delete(id);
    const info = {
      project: w.projectRootPath ?? "",
      directory: w.workspaceDirectory ?? "",
      name: w.title || w.name || "",
    };
    rt.learn(scope, info);
    if (info.project) rt.projects.add(info.project);
    return info;
  }
  // What the badge and the chat cards show, told to the open windows when it changes. A connection that keeps retrying
  // reads as one state, so it doesn't make every card ask again.
  const feed = new AttentionFeed();
  server.handle(attentionFeed, (_input, context) => feed.open(context));
  function announce() {
    const rows = rt.reconcile("", true).rows.map((r) => ({
      ...r,
      tools: r.tools.length,
      status: r.status.endsWith("retrying") || r.status === "Connecting" ? "" : r.status,
    }));
    let groups: unknown;
    try {
      groups = store.groups();
    } catch {}
    feed.publish({ count: rt.attentionCount(), revision: digest(rows, groups) });
  }
  const tick = () => {
    announce();
    endpoint.sync();
    for (const c of rt.connections.values())
      nextStep.settled(askKey(c.scope, c.d.name), c.status, c.tools.length, search());
  };
  tick();
  const timer = setInterval(() => {
    tick();
    void nextStep.flush();
    void signIns.sync();
  }, 3000);
  server.addHook("workspace.create.after", async (_event, { paseo }) => {
    nextStep.use(paseo);
    last = 0;
    await discover(paseo);
  });
  async function scopeOf(agent: { workspaceId: string | null; cwd: string }, paseo: PaseoApi) {
    if (!agent.workspaceId) {
      let failed: unknown;
      await discover(paseo).catch((error) => (failed = error));
      const project = [...rt.projects]
        .filter((p) => agent.cwd === p || agent.cwd.startsWith(p + sep))
        .sort((a, b) => b.length - a.length)[0];
      // Only a list Paseo gave can say the agent is in no project.
      if (!project && failed) throw failed;
      return project ?? "";
    }
    // An agent in a workspace draws on global, its project's and its workspace's MCPs.
    const scope = workspaceScope(agent.workspaceId);
    const w = await workspace(paseo, scope, true);
    if (!w) return undefined;
    return scope;
  }
  // A card appended during a turn folds into the collapsed tool calls, so cards wait for the turn to end.
  type Card = { kind: string; version: number; key: string; data: Record<string, string> };
  const cards = new Map<string, Map<string, Card>>();
  function card(agentId: string, item: Card) {
    if (!cards.has(agentId)) cards.set(agentId, new Map());
    cards.get(agentId)!.set(item.kind + "\n" + item.key, item);
  }
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    nextStep.use(paseo);
    const pending = cards.get(agent.id);
    cards.delete(agent.id);
    for (const { kind, version, data } of pending?.values() ?? [])
      await paseo.agents
        .ref(agent.id)
        .timeline.append({ type: "plugin", id: randomUUID(), kind, version, data })
        .catch(() => {});
  });
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    nextStep.use(paseo);
    if (request.purpose === "history") return;
    const scope = await scopeOf(request, paseo);
    if (scope === undefined) return;
    const taken = new Set(request.tools.map((t) => t.name));
    // Older hosts send no capabilities and always deliver attached tools.
    const capabilities = (request as { capabilities?: Capabilities }).capabilities;
    const managed = agentsManage(request)
      ? agentTools({ rt, store, apply, scopeOf, card, signIns, nextStep }, taken, capabilities)
      : [];
    const { tools, instructions } = await rt.session(scope, taken);
    return {
      ...request,
      tools: [...request.tools, ...managed, ...tools],
      ...(instructions.length ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...instructions] } : {}),
    };
  });
  handle(attention, async (_input, { paseo }) => {
    await discover(paseo);
    return { count: rt.attentionCount() };
  });
  handle(read, async ({ scope, overview }, { paseo }) => {
    await discover(paseo);
    if (scopeKind(scope) === "workspace" && !(await workspace(paseo, scope))) throw Error("Unknown workspace");
    if (scopeKind(scope) === "project" && !rt.projects.has(scope)) throw Error("Unknown project");
    let groups = defaultGroups;
    try {
      groups = store.groups();
    } catch {}
    const listed = new Set([
      ...rt.workspaceScopes(),
      ...groups.flatMap((g) => g.workspaces.map(workspaceScope)),
      ...(scopeKind(scope) === "workspace" ? [scope] : []),
    ]);
    const workspaces = Object.fromEntries(
      [...listed].flatMap((s) => {
        const w = rt.workspaces.get(s);
        return w ? [[s, { name: w.name, project: w.project, group: rt.groupOf(s)?.name }]] : [];
      }),
    );
    return {
      ...rt.reconcile(scope, overview),
      projectNames,
      unnamedKeys,
      callback: rt.callbacks.config()?.url,
      groups,
      workspaces,
      group: scope ? rt.groupOf(scope)?.name : undefined,
    };
  });
  function agentsManage(request: { background?: boolean }) {
    if (request.background) return false;
    try {
      return !!store.load("").agentTools;
    } catch {
      return false;
    }
  }
  // Groups live in the global config. A project or workspace is in one group at most.
  function changeGroups(action: string, name: string, scope: string, value: string | null | undefined) {
    const config = store.load("");
    const groups = (config.groups ?? defaultGroups).map((g) => ({ ...g }));
    const found = groups.find((g) => g.name === name);
    if (action === "addGroup") {
      const id = mcpId(value ?? name) || name;
      if (groups.some((g) => g.name === id)) throw Error("A group with this name exists.");
      groups.push({ name: id, displayName: value?.trim() || id, projects: [], workspaces: [] });
    } else if (action === "renameGroup") {
      if (!found) throw Error("No group with ID " + name + ".");
      if (!value?.trim()) throw Error("Enter a group name.");
      found.displayName = value.trim();
    } else if (action === "removeGroup") {
      if (!found) throw Error("No group with ID " + name + ".");
      const only = config.servers.filter((s) => s.groups?.length === 1 && s.groups[0] === name);
      if (only.length)
        throw Error(
          "Only this group gets " +
            only.map((s) => s.displayName ?? s.name).join(", ") +
            ". Change who gets them first.",
        );
      config.servers = config.servers.map((s) => (s.groups ? { ...s, groups: s.groups.filter((n) => n !== name) } : s));
      groups.splice(groups.indexOf(found), 1);
    } else {
      // setGroup: put the project or workspace in group `name`, or take it out with group: null.
      const kind = scopeKind(scope);
      if (kind === "global") throw Error("Choose a project or workspace.");
      if (value !== null && !found) throw Error("No group with ID " + name + ".");
      const member = workspaceId(scope) ?? scope;
      const list = kind === "workspace" ? "workspaces" : "projects";
      for (const g of groups) g[list] = g[list].filter((m) => m !== member);
      if (value !== null) found![list] = [...found![list], member];
    }
    config.groups = groups;
    store.write("", config);
    rt.log(
      "",
      name,
      {
        addGroup: "Group added",
        renameGroup: "Group renamed",
        removeGroup: "Group removed",
        setGroup: value === null ? "Removed from group" : "Added to group",
      }[action as "addGroup"],
    );
  }
  // Agents change MCPs through here too, but what they add to a project or workspace waits for the user's trust.
  async function apply(
    { action, name, scope, id, server: d, key, clientSecret, callback, group }: RpcInput<typeof change>,
    by: { agent?: boolean } = {},
  ) {
    if (["setGroup", "addGroup", "renameGroup", "removeGroup"].includes(action)) {
      if (by.agent) throw Error("Only the user changes groups.");
      changeGroups(action, name, scope, group);
      rt.reconcile("", true);
      return {};
    }
    if (scopeKind(scope) === "project" && !rt.projects.has(scope)) throw Error("Unknown project");
    if (scopeKind(scope) === "workspace" && !rt.workspaces.has(scope)) throw Error("Unknown workspace");
    if (d?.groups && scope) throw Error("Groups apply to global MCPs only.");
    if (d?.groups) {
      const known = store.groups().map((g) => g.name);
      const unknown = d.groups.filter((g) => !known.includes(g));
      if (unknown.length) throw Error("No group with ID " + unknown.join(", ") + ".");
      if (!d.groups.length) throw Error("Choose at least one group, or leave groups out for everyone.");
    }
    const config = store.load(scope);
    const prev = config.servers.find((s) => s.name === name);
    if (action === "hide" || action === "restore") {
      config.disabled = config.disabled.filter((n) => n !== name);
      if (action === "hide") config.disabled.push(name);
      store.write(scope, config);
    } else {
      if (action === "save" && prev && !id) throw Error("This MCP ID is already in use.");
      if ((prev ? digest(scope, prev) : undefined) !== id) throw Error("Definition changed. Review it again.");
      if (action === "save" && d && d.name === name) {
        const env = store.environment(scope);
        const approval = store.approval(scope, d, env);
        const binding = key || clientSecret !== undefined ? env.resolve(d).server : d;
        if (prev) {
          let resolved = prev;
          try {
            resolved = env.resolve(prev).server;
          } catch {}
          store.replace(scope, prev, d, resolved);
        }
        config.servers = config.servers.filter((s) => s.name !== name).concat(d);
        store.write(scope, config);
        if (d.oauthClient && !d.oauthClient.secretEnv && clientSecret !== undefined)
          store.setClientSecret(scope, d, clientSecret, binding);
        if (key && d.auth === "key" && !d.keyEnv) store.setApiKey(scope, d, key, binding);
        if (scope && !by.agent) store.trust(approval, scope);
        else if (scope && prev && keepsTrust(prev, d) && store.trusted(store.approval(scope, prev, env)))
          store.trust(approval, scope);
        const w = rt.workspaces.get(scope);
        if (w && scopeKind(scope) === "workspace") store.setWorkspace(scope, w);
        if (id) rt.remove(id);
      } else if (id && prev) {
        if (action === "disable" || action === "enable") store.setDisabled(scope, prev, action === "disable");
        if (action === "trust" && scope) {
          store.trust(store.approval(scope, prev), scope);
          // The card's one press: trust, then the sign-in page it started, for the card to open.
          if (!by.agent) {
            const url = await afterTrust(scope, name);
            return url ? { url } : {};
          }
        }
        if (action === "remove") {
          config.servers = config.servers.filter((s) => s.name !== name);
          store.write(scope, config);
          store.forget(scope, prev);
        }
        if (action === "connect" || action === "disconnect") {
          store.setDisconnected(scope, prev, action === "disconnect");
          rt.remove(id);
          if (action === "disconnect") rt.log(scope, name, "Disconnected");
        }
        if (action === "cancelLogin") {
          const cancelled = !!rt.connections.get(id)?.cancelSignIn();
          void signIns.forget(id);
          return { cancelled };
        }
        if (action === "login" || action === "finishLogin") {
          const c = rt.connections.get(id);
          if (!c || (prev.auth !== "oauth" && prev.auth !== "auto")) throw Error("Enable and trust the server first");
          if (action === "finishLogin") {
            await c.finishSignIn(callback ?? "");
            return {};
          }
          return { url: await c.signIn() };
        }
      } else throw Error("Invalid server");
    }
    rt.reconcile(scope);
    return {};
  }
  handle(change, async (input) => {
    const result = await apply(input);
    if (input.action === "setGroup" && input.group !== null) joined(input.scope, input.name);
    announce();
    return result;
  });
  // The user put a workspace or project in a group: the agents that asked hear which MCPs they reach now.
  function joined(scope: string, group: string) {
    let g;
    try {
      g = store.groups().find((x) => x.name === group);
    } catch {}
    if (!g) return;
    const where = (scopeKind(scope) === "workspace" ? "workspace " : "project ") + placeName(scope);
    const rows = rt.effective(scope).filter((r) => !r.scope && r.server.groups?.includes(group));
    const each = rows.map((r) => {
      const title = r.server.displayName ?? r.server.name;
      if (r.status === "Connected")
        return title + " (" + r.tools.length + (r.tools.length === 1 ? " tool)" : " tools)");
      if (needsKey(r)) return title + " (needs an API key: call mcp_proxy_sign_in)";
      if (r.status === "Sign in required" || r.status === "Authentication required")
        return title + " (needs a sign-in: call mcp_proxy_sign_in)";
      return title + " (" + r.status + ")";
    });
    const reach = !rows.some((r) => r.status === "Connected")
      ? ""
      : search()
        ? " You can reach the connected ones now through mcp_search and mcp_call."
        : " Agents opened here from now on get their tools; this chat keeps the tools it opened with.";
    nextStep.answered(
      groupKey(scope, group),
      "MCP Proxy: the user put " +
        where +
        " in " +
        groupName(g) +
        ". " +
        (each.length ? "Its agents get " + each.join(", ") + "." : "No MCPs are limited to " + groupName(g) + " yet.") +
        reach,
    );
  }
  function placeName(scope: string) {
    return workspaceId(scope) ? rt.workspaces.get(scope)?.name || "this workspace" : projectName(scope);
  }
  // The user trusted an MCP an agent added: start its sign-in, with its card in that agent's chat, or tell the
  // agent it is ready. Only the first trust after the agent's request does anything.
  async function afterTrust(scope: string, name: string): Promise<string | undefined> {
    const key = askKey(scope, name);
    const ask = nextStep.trusted(key);
    if (!ask) return;
    rt.reconcile(scope);
    const row = rt.reconcile(scope).rows.find((r) => r.scope === scope && r.server.name === name);
    const c = row && rt.connections.get(row.id);
    if (!row || !c) return void nextStep.forget(key);
    let timer: NodeJS.Timeout | number | undefined;
    await Promise.race([c.refresh(), new Promise((resolve) => (timer = setTimeout(resolve, 5000)))]);
    clearTimeout(timer);
    const title = ask.title;
    if (c.status === "Sign in required" && (c.d.auth === "oauth" || c.d.auth === "auto")) {
      let url: string;
      try {
        url = await c.signIn();
      } catch (error) {
        const reason = error instanceof Error ? error.message.replace(/\.$/, "") : "it did not start";
        nextStep.forget(key);
        for (const agentId of ask.agents)
          nextStep.tell(
            agentId,
            "MCP Proxy: the user trusted " + title + ", but its sign-in could not start: " + reason + ".",
          );
        return undefined;
      }
      rt.log(scope, name, "Sign-in started after trust");
      // The trust card the agent posted turns into the sign-in in place, so no second card goes to the chat.
      void signIns.asked(name, { id: row.id, agentId: ask.agents.at(-1)!, title, paste: loopback(url) });
      return url;
    }
    // It takes an API key: the trust card asks for it in place, and the agent hears once it connects.
    if (needsKey(c)) return void nextStep.awaitKey(key);
    nextStep.forget(key);
    const text =
      "MCP Proxy: the user trusted " +
      title +
      ". " +
      (c.status === "Connected"
        ? "It is connected with " +
          c.tools.length +
          (c.tools.length === 1 ? " tool" : " tools") +
          (search()
            ? ", which you can reach now through mcp_search and mcp_call"
            : "; agents opened from now on get them") +
          ". Continue the task that needed it."
        : "Its status is " + c.status + ".");
    for (const agentId of ask.agents) nextStep.tell(agentId, text);
  }
  // The attention row's button: a fresh link per press, or finish from the pasted callback address.
  handle(signInLink, async ({ id, callback }) => {
    const c = rt.connections.get(id);
    if (!c) throw Error("This MCP changed or was removed. Ask an agent to start the sign-in again.");
    const name = c.d.name;
    if (callback?.trim()) {
      await c.finishSignIn(callback.trim());
      rt.log(c.scope, name, "Signed in");
      void signIns.sync();
      return {};
    }
    const url = await c.signIn().finally(() => void signIns.sync());
    rt.log(c.scope, name, "Sign-in started");
    await signIns.relinked(id, loopback(url));
    return { url };
  });
  server.handle(endpointAccess, ({ start }) => (start === false ? (endpoint.address() ?? {}) : endpoint.access()));
  handle(cancelSignIn, async ({ id }) => {
    const c = rt.connections.get(id);
    const cancelled = !!c?.cancelSignIn();
    if (c && cancelled) rt.log(c.scope, c.d.name, "Sign-in cancelled");
    await signIns.forget(id);
    return { cancelled };
  });
  return () => {
    signIns.stop();
    clearInterval(timer);
    endpoint.close();
    rt.close();
  };
}
