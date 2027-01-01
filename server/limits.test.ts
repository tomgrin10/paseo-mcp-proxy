import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { definition } from "../shared/contracts";
import { Endpoint } from "./endpoint";
import { ProxyRuntime } from "./proxy";
import { Store } from "./store";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn();
  cleanup.length = 0;
});
function home() {
  const dir = mkdtempSync(join(tmpdir(), "limits-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  return { dir, store, scope: join(dir, "library") };
}
// An MCP with two tools, which counts what reaches it. While `slow.until` is set, it answers nothing before that.
async function books() {
  const calls: string[] = [];
  const slow: { until?: Promise<void>; asked: () => void } = { asked: () => {} };
  const mcp = new McpServer({ name: "books", version: "1" });
  for (const name of ["find", "shelve"])
    mcp.registerTool(name, { description: name + " a book", inputSchema: { title: z.string() } }, ({ title }) => {
      calls.push(name);
      return { content: [{ type: "text", text: name + " " + title }] };
    });
  const http = new StreamableHTTPServerTransport({ sessionIdGenerator: () => "session" });
  await mcp.connect(http);
  const server = createServer(async (req, res) => {
    slow.asked();
    await slow.until;
    await http.handleRequest(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
    return mcp.close();
  });
  const target = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  return { calls, slow, server: definition.parse({ name: "books", transport: "http", target, auth: "none" }) };
}
// The plugin as Paseo runs it, for an agent in the library project.
async function plugin() {
  const { dir, store, scope } = home();
  const hooks = new Map<string, Function>();
  const { default: contribute } = await import("../index.server");
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = dir;
  try {
    const host = { handle() {}, addHook: (name: string, fn: Function) => hooks.set(name, fn) };
    cleanup.push(contribute(host as unknown as PluginServerContext));
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  }
  const paseo = { workspaces: { ref: () => ({ refresh: async () => ({ projectRootPath: scope }) }) } };
  const agent = { id: "agent-1", title: "Reader", workspaceId: "workspace", cwd: scope };
  const ctx = { paseo, agent, signal: new AbortController().signal };
  const open = async (extra: object = {}) => {
    const request = { workspaceId: "workspace", cwd: scope, purpose: "interactive", background: false, tools: [] };
    const result = await hooks.get("agent.open.before")!({ request: { ...request, ...extra } }, ctx);
    return (result?.tools ?? []) as AgentToolDefinition[];
  };
  const call = (tools: AgentToolDefinition[], name: string, input: unknown) => {
    const tool = tools.find((t) => t.name === name)!;
    return Promise.resolve(tool.execute(tool.input.parse(input), ctx as never));
  };
  return { store, scope, open, call };
}
const names = (tools: AgentToolDefinition[]) => tools.map((t) => t.name);

describe("tools Paseo turns off for an agent", () => {
  it("are not attached", async () => {
    const { store, open } = await plugin();
    store.write("", { servers: [(await books()).server], disabled: [] });
    expect(names(await open())).toEqual(["books_find", "books_shelve"]);
    expect(names(await open({ capabilities: { tools: true, disabledTools: ["books_shelve"] } }))).toEqual([
      "books_find",
    ]);
  });
  it("are neither found nor called in search mode", async () => {
    const { store, open, call } = await plugin();
    const { server, calls } = await books();
    store.write("", { servers: [server], disabled: [], toolMode: "search" });
    const tools = await open({ capabilities: { tools: true, disabledTools: ["books_shelve"] } });
    expect((await call(tools, "mcp_call", { name: "books_find", arguments: { title: "Tides" } })).isError).toBe(false);
    const answer = await call(tools, "mcp_call", { name: "books_shelve", arguments: { title: "Tides" } });
    expect({ refused: answer.isError, calls }).toEqual({ refused: true, calls: ["find"] });
    expect((await call(tools, "mcp_search", { query: "book" })).text).not.toContain("books_shelve");
  });
  it("leave nothing when the session takes no tools", async () => {
    const { store, open } = await plugin();
    store.write("", { servers: [(await books()).server], disabled: [] });
    expect(names(await open({ capabilities: { tools: false } }))).toEqual([]);
  });
  it("leave nothing for a background helper", async () => {
    const { store, open } = await plugin();
    store.write("", { servers: [(await books()).server], disabled: [] });
    expect(names(await open({ background: true }))).toEqual([]);
  });
});

describe("a change while a call waits for the MCPs", () => {
  async function waiting() {
    const { store, scope } = home();
    const rt = new ProxyRuntime(store);
    rt.projects.add(scope);
    cleanup.push(() => rt.close());
    const { server, calls } = await books();
    const groups = (projects: string[]) => [{ name: "work", projects, workspaces: [] }];
    const write = (extra: object, projects = [scope]) =>
      store.write("", {
        servers: [{ ...server, groups: ["work"], ...extra }],
        disabled: [],
        toolMode: "search",
        groups: groups(projects),
      });
    write({});
    const [search, call] = (await rt.session(scope, new Set())).tools;
    const ctx = { signal: new AbortController().signal } as never;
    const shelve = () => Promise.resolve(call.execute({ name: "books_shelve", arguments: { title: "Tides" } }, ctx));
    const find = () => Promise.resolve(search.execute({ query: "book" }, ctx));
    expect((await shelve()).isError).toBe(false);
    calls.length = 0;
    return { write, shelve, find, calls };
  }
  it("applies to a tool turned off", async () => {
    const { write, shelve, calls } = await waiting();
    const pending = shelve();
    write({ disabledTools: ["shelve"] });
    expect({ refused: (await pending).isError, calls }).toEqual({ refused: true, calls: [] });
  });
  it("applies to a project that leaves the MCP's group", async () => {
    const { write, shelve, find, calls } = await waiting();
    const pending = shelve();
    const finding = find();
    write({}, []);
    expect({ refused: (await pending).isError, calls }).toEqual({ refused: true, calls: [] });
    expect((await finding).text).not.toContain("books_shelve");
    // And it stays so afterwards.
    expect((await shelve()).isError).toBe(true);
  });
});

it.each(["search", "all"] as const)("the endpoint's groups are checked at every call, tools: %s", async (tools) => {
  const { dir, store } = home();
  const rt = new ProxyRuntime(store);
  const made = new Endpoint(rt, join(dir, "endpoint.key"));
  cleanup.push(
    () => rt.close(),
    () => made.close(),
  );
  const { server, calls, slow } = await books();
  const { url } = await made.access();
  const { port } = store.load("").endpoint!;
  const write = (groups: string[]) =>
    store.write("", {
      servers: [{ ...server, groups: ["work"] }],
      disabled: [],
      groups: [{ name: "work", projects: [], workspaces: [] }],
      endpoint: { port, tools, groups },
    });
  write(["work"]);
  const key = readFileSync(join(dir, "endpoint.key"), "utf8").trim();
  const shelve = { name: "books_shelve", arguments: { title: "Tides" } };
  const call = async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + key,
        connection: "close",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: tools === "all" ? shelve : { name: "mcp_call", arguments: shelve },
      }),
    });
    return ((await response.json()) as { result: { isError?: boolean } }).result;
  };
  expect((await call()).isError).toBeFalsy();
  expect(calls).toEqual(["shelve"]);
  calls.length = 0;
  // The MCP lists its tools again, and the call waits for that.
  let answer = () => {};
  slow.until = new Promise((done) => (answer = done));
  const asked = new Promise<void>((done) => (slow.asked = done));
  (Array.from(rt.connections.values())[0] as unknown as { next: number }).next = 0;
  const pending = call();
  await asked;
  write([]);
  answer();
  expect({ refused: (await pending).isError, calls }).toEqual({ refused: true, calls: [] });
  expect((await call()).isError).toBe(true);
});

it("an open session can't manage MCPs once agent management is off", async () => {
  const { store, open, call } = await plugin();
  const off = { servers: [], disabled: [] };
  store.write("", { ...off, agentTools: true });
  const tools = await open();
  expect((await call(tools, "mcp_proxy_list", {})).isError).toBeFalsy();
  store.write("", off);
  expect(names(await open())).toEqual([]);
  const server = { name: "pens", transport: "stdio", target: process.execPath, args: ["--version"], disabled: true };
  const saved = await call(tools, "mcp_proxy_save", { server });
  expect({ refused: saved.isError, servers: store.load("").servers }).toEqual({ refused: true, servers: [] });
  expect((await call(tools, "mcp_proxy_list", {})).isError).toBe(true);
});

describe("the endpoint's key", () => {
  async function endpoint() {
    const { dir, store } = home();
    const rt = new ProxyRuntime(store);
    const file = join(dir, "endpoint.key");
    const made = new Endpoint(rt, file);
    cleanup.push(
      () => rt.close(),
      () => made.close(),
    );
    const { url: at } = await made.access();
    const key = readFileSync(file, "utf8").trim();
    // 405 past the key, 401 without it, 0 when nothing listens.
    const ask = (key: string) =>
      fetch(at, { headers: { authorization: "Bearer " + key, connection: "close" } }).then(
        (r) => r.status,
        () => 0,
      );
    expect([await ask(key), await ask("wrong")]).toEqual([405, 401]);
    return { store, made, file, key, ask };
  }
  it("stops working once the file holds another", async () => {
    const { made, file, key, ask } = await endpoint();
    writeFileSync(file, "another-key-of-the-library");
    made.sync();
    await expect.poll(() => ask("another-key-of-the-library")).toBe(405);
    expect(await ask(key)).toBe(401);
  });
  it("stops working once the file holds none that can be used", async () => {
    const { made, file, key, ask } = await endpoint();
    writeFileSync(file, "short");
    made.sync();
    expect(await ask(key)).toBe(0);
  });
});
