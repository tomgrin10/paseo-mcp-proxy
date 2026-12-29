import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  CLIENT_SPECIFIER,
  DEFAULT_LISTEN,
  findWebSocket,
  resolveEndpoint,
  webSocketFactory,
} from "./daemon-endpoint/index.mjs";
import { PluginUnreachableError, type InvokePluginRpc } from "./call-plugin/index";

type Client = {
  connect(): Promise<void>;
  close(): Promise<void>;
  invokePluginRpc?(pluginId: string, method: string, input: unknown): Promise<unknown>;
  fetchAgent?(options: { agentId: string }): Promise<FoundAgent | null>;
  findWorkspace?(id: string): Promise<FoundWorkspace | null>;
};
export type FoundAgent = { agent: { archivedAt?: string | null } };
export type FoundWorkspace = {
  projectRootPath: string | null;
  workspaceDirectory?: string | null;
  title?: string | null;
  name?: string | null;
};
// Looks up what the API Paseo gives plugins didn't find. Null: Paseo really doesn't know it. Throws when it can't ask.
export type Find = {
  agent(id: string): Promise<FoundAgent | null>;
  workspace(id: string): Promise<FoundWorkspace | null>;
};

function read(path: string) {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return undefined;
  }
}

// The host's own client, so the protocol always matches the daemon.
function hostClient(): new (options: Record<string, unknown>) => Client {
  try {
    return createRequire(process.argv[1]!)(CLIENT_SPECIFIER).DaemonClient;
  } catch {
    return createRequire(import.meta.url)(CLIENT_SPECIFIER).DaemonClient;
  }
}

function options(home: string) {
  let listen: string | undefined;
  try {
    listen = JSON.parse(read(join(home, "config.json")) ?? "{}").daemon?.listen;
  } catch {}
  const endpoint = resolveEndpoint(listen, process.env, home);
  const WebSocket = findWebSocket();
  const password =
    process.env.PASEO_PASSWORD || (process.env.PASEO_PASSWORD_FILE ? read(process.env.PASEO_PASSWORD_FILE) : undefined);
  // The local credential belongs to the daemon that wrote paseo.pid; use it only for that listener.
  let lock: string | undefined;
  try {
    lock = JSON.parse(read(join(home, "paseo.pid")) ?? "{}").listen;
  } catch {}
  const local =
    !process.env.PASEO_DAEMON_URL && typeof lock === "string" && lock.trim() === (listen?.trim() || DEFAULT_LISTEN);
  return {
    url: endpoint.url,
    clientId: "paseo-mcp-proxy",
    clientType: "cli",
    reconnect: { enabled: false },
    connectTimeoutMs: 5000,
    suppressSendErrors: true,
    capabilities: { projectless_workspaces: true },
    ...(WebSocket ? { webSocketFactory: webSocketFactory(WebSocket, endpoint) } : {}),
    ...(password ? { password } : local ? { localCredential: () => read(join(home, "local-credential")) } : {}),
  };
}

// A connection opened for one call and closed after it, so nothing stays open while there is nothing to ask. One that
// doesn't open is "couldn't ask", never "not installed" or "not found".
async function once<T>(home: string, work: (client: Client) => Promise<T>): Promise<T> {
  let client: Client | undefined;
  try {
    client = new (hostClient())(options(home));
    await client.connect();
  } catch (error) {
    await client?.close().catch(() => {});
    throw new PluginUnreachableError(error instanceof Error ? error.message : String(error));
  }
  try {
    return await work(client);
  } finally {
    await client.close().catch(() => {});
  }
}

/** Calls another plugin's RPC. */
export function invokePlugin(home: string): InvokePluginRpc {
  return (pluginId, method, input) =>
    once(home, async (client) => {
      if (!client.invokePluginRpc) throw new PluginUnreachableError("This Paseo cannot call other plugins.");
      return client.invokePluginRpc(pluginId, method, input);
    });
}

/**
 * Paseo 0.22+ hides workspaces without a project, and their agents, from a client that doesn't say it can show them.
 * The API it gives plugins doesn't, so there they look like ones that never existed. This connection does say so.
 */
export function finder(home: string): Find {
  // A Paseo without these methods has no such workspaces.
  return {
    agent: (agentId) => once(home, async (client) => (await client.fetchAgent?.({ agentId })) ?? null),
    workspace: (id) => once(home, async (client) => (await client.findWorkspace?.(id)) ?? null),
  };
}
