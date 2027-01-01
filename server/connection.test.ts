import { afterEach, expect, it } from "vitest";
import { createServer } from "node:http";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { Connection } from "./connection";
import { definition } from "../shared/contracts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn();
  cleanup.length = 0;
});

// A connection to an MCP with these tools; each answers with the structured content it was called with.
async function connect(tools: Tool[]) {
  const http = createServer(async (req, res) => {
    const mcp = new Server({ name: "fixture", version: "1" }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
    mcp.setRequestHandler(CallToolRequestSchema, ({ params }) => ({
      content: [{ type: "text", text: "done" }],
      structuredContent: params.arguments,
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  cleanup.push(() => {
    http.closeAllConnections();
    http.close();
  });
  const target = "http://127.0.0.1:" + (http.address() as { port: number }).port;
  const connection = new Connection(
    definition.parse({ name: "books", transport: "http", target, auth: "none" }),
    "",
    {},
    () => {},
    () => {},
  );
  cleanup.push(() => connection.close());
  // What the minute timer does, without the minute.
  const list = async () => {
    (connection as unknown as { next: number }).next = 0;
    await connection.refresh();
  };
  await list();
  return { connection, list };
}
const book = (outputSchema: object): Tool => ({
  name: "find_book",
  inputSchema: { type: "object" },
  outputSchema: outputSchema as Tool["outputSchema"],
});
const titled = { type: "object", properties: { title: { type: "string" } }, required: ["title"] };

it("lets go of every earlier listing while the MCP stays connected", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const { connection, list } = await connect([book(titled)]);
  const client = connection.client;
  const earlier: WeakRef<object>[] = [];
  for (let i = 0; i < 5; i++) {
    earlier.push(new WeakRef(connection.tools[0].outputSchema!));
    // A call compiles the check, so that must go with the listing too.
    await client!.callTool({ name: "find_book", arguments: { title: "Tides" } });
    await list();
  }
  expect(connection.client).toBe(client);
  const held = async () => {
    await new Promise((done) => setImmediate(done));
    gc();
    return earlier.filter((ref) => ref.deref()).length;
  };
  await expect.poll(held, { timeout: 3000 }).toBe(0);
});

it("still checks a structured answer against the tool's latest output schema", async () => {
  const tools = [book(titled)];
  const { connection, list } = await connect(tools);
  const call = (args: Record<string, unknown>) => connection.client!.callTool({ name: "find_book", arguments: args });
  expect((await call({ title: "Tides" })).structuredContent).toEqual({ title: "Tides" });
  await expect(call({ title: 7 })).rejects.toThrow("does not match the tool's output schema");
  tools[0] = book({ type: "object", properties: { title: { type: "number" } }, required: ["title"] });
  await list();
  expect((await call({ title: 7 })).structuredContent).toEqual({ title: 7 });
  await expect(call({ title: "Tides" })).rejects.toThrow("does not match the tool's output schema");
});

it("connects an MCP with an output schema that can't be read, and passes its answers on unchecked", async () => {
  const { connection } = await connect([book({ type: "object", properties: { title: { $ref: "#/nowhere" } } })]);
  expect(connection.status).toBe("Connected");
  const answer = await connection.client!.callTool({ name: "find_book", arguments: { title: "Tides" } });
  expect(answer.structuredContent).toEqual({ title: "Tides" });
});
