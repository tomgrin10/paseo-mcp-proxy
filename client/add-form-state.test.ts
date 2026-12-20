import { expect, it } from "vitest";
import { fromAddress, isLink } from "./add-form-state";

it("tells a link from a command", () => {
  for (const link of ["https://calendar.example/mcp", "http://127.0.0.1:9/mcp", "${SERVICE_URL}", "localhost:8080/mcp"])
    expect(isLink(link), link).toBe(true);
  for (const command of ["acme-mcp --readonly", "npx -y @acme/mcp", "/usr/local/bin/acme"])
    expect(isLink(command), command).toBe(false);
});

it("turns a command typed in Address into a Local stdio MCP with its arguments", () => {
  expect(fromAddress({ transport: "auto", target: " acme-mcp --readonly ", auth: "auto" }, "[]")).toEqual({
    transport: "stdio",
    target: "acme-mcp",
    auth: "none",
    args: '["--readonly"]',
  });
  // Arguments already given under More options win over the words after the program.
  expect(fromAddress({ transport: "stdio", target: "acme-mcp", auth: "none" }, '["--x"]').args).toBe('["--x"]');
  expect(fromAddress({ transport: "auto", target: "acme-mcp", auth: "key" }, "[]").auth).toBe("key");
});

it("leaves a link and its chosen transport and sign-in alone", () => {
  expect(fromAddress({ transport: "sse", target: "https://x.test/sse", auth: "oauth" }, "[]")).toEqual({
    transport: "sse",
    target: "https://x.test/sse",
    auth: "oauth",
    args: "[]",
  });
});
