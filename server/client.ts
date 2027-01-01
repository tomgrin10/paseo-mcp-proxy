import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { ListToolsResultSchema, type ListToolsResult, type Request } from "@modelcontextprotocol/sdk/types.js";
import type { JsonSchemaType, JsonSchemaValidator, jsonSchemaValidator } from "@modelcontextprotocol/sdk/validation";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

// Checks structured answers against a tool's output schema. The client asks for every tool's check at every listing, once
// a minute per MCP, and its own validator keeps all it ever compiled for as long as the MCP stays connected: gigabytes
// in days. Here each check is compiled when an answer first needs it, and nothing outlives the listing it came from.
const outputChecks: jsonSchemaValidator = {
  getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
    let check: JsonSchemaValidator<T> | undefined;
    return (answer) => {
      try {
        check ??= new AjvJsonSchemaValidator().getValidator<T>(schema);
      } catch {
        // A schema we can't read says nothing about the answer, and the call has already been made: pass it on.
        check = (data) => ({ valid: true, data: data as T, errorMessage: undefined });
      }
      return check(answer);
    };
  },
};

export class ProxyClient extends Client {
  constructor() {
    super({ name: "paseo-mcp-proxy", version: "0.1.0" }, { jsonSchemaValidator: outputChecks });
  }

  // SDK 1.32 replaces all tool metadata on each listTools call. Collect pages
  // before that step so validation and task requirements apply to every tool.
  override async request<T extends AnySchema>(
    request: Request,
    schema: T,
    options?: RequestOptions,
  ): Promise<SchemaOutput<T>> {
    const result = await super.request(request, schema, options);
    if (request.method !== "tools/list" || !Object.is(schema, ListToolsResultSchema)) return result;
    const list = result as ListToolsResult;
    const seen = new Set<string>();
    while (list.nextCursor) {
      const cursor = list.nextCursor;
      if (seen.has(cursor)) throw Error("Repeated tools/list cursor");
      seen.add(cursor);
      const page = await super.request(
        { ...request, params: { ...request.params, cursor } },
        ListToolsResultSchema,
        options,
      );
      list.tools.push(...page.tools);
      list.nextCursor = page.nextCursor;
    }
    return result;
  }
}
