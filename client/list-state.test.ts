import { expect, it } from "vitest";
import { nextStep, recent, section, stepText } from "./list-state";

const row = (status: string, more: Record<string, unknown> = {}) => ({
  status,
  trusted: true,
  disabled: false,
  server: { name: "x", transport: "auto", target: "https://x.test", auth: "auto", args: [] },
  ...more,
});

it("gives each MCP one next step, or none when it works", () => {
  expect(nextStep(row("Connected") as never)).toBeUndefined();
  expect(nextStep(row("Connecting") as never)).toBeUndefined();
  // Trust opens the definition first; it never trusts from the row.
  expect(nextStep(row("Connected", { trusted: false }) as never)).toBe("review");
  expect(nextStep(row("API key required") as never)).toBe("key");
  expect(nextStep(row("Sign in required") as never)).toBe("signIn");
  expect(nextStep(row("Signing in", { server: { ...row("").server, auth: "oauth" } }) as never)).toBe("finish");
  expect(nextStep(row("Connection failed · retrying") as never)).toBe("address");
  expect(nextStep(row("Disconnected") as never)).toBeUndefined();
});

it("puts every MCP in exactly one section", () => {
  const states = [
    row("Connected"),
    row("Sign in required"),
    row("API key required"),
    row("Connected", { trusted: false }),
    row("Disabled", { disabled: true }),
    row("Disconnected"),
    row("Connection failed · retrying"),
  ];
  expect(states.map((r) => section(r as never))).toEqual(["working", "needs", "needs", "needs", "off", "off", "needs"]);
  // Hidden here, overridden here, or only for other groups: not used here, whatever it waits on.
  expect(section(row("Sign in required") as never, true)).toBe("off");
});

it("keeps the last three events about one MCP in its own scope", () => {
  const lines = [
    "2026-12-20T14:39:00Z · Global · tracker · Signed in",
    "2026-12-20T14:38:00Z · /acme · tracker · Saved",
    "2026-12-20T14:37:00Z · Global · tracker · Sign-in started by agent · Helper",
    "2026-12-20T14:36:00Z · Global · wiki · Saved",
    "2026-12-20T14:35:00Z · Global · tracker · Saved",
    "2026-12-20T14:34:00Z · Global · tracker · Trusted",
  ];
  const got = recent(lines, "tracker", (scope) => scope === "Global");
  expect(got).toHaveLength(3);
  expect(got[0]).toMatch(/Signed in$/);
  expect(got[1]).toMatch(/Sign-in started by agent · Helper$/);
  expect(got[2]).toMatch(/Saved$/);
});

it("says plainly when an address can't be reached", () => {
  expect(stepText("address", { status: "Connection failed · retrying" }, "")).toBe(
    "Can't reach its address · retrying",
  );
  expect(stepText("address", { status: "Connection failed" }, "")).toBe("Can't reach its address");
});
