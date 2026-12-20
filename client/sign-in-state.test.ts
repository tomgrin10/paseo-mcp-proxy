import { expect, it } from "vitest";
import type { Row } from "../shared/contracts";
import { offersSignIn, signInView, trustedLine, trustedStep } from "./sign-in-state";

const loop = "https://id.example.com/authorize?redirect_uri=" + encodeURIComponent("http://localhost:3118/callback");
const shared =
  "https://id.example.com/authorize?redirect_uri=" + encodeURIComponent("https://dev-box.example.ts.net/cb");
const row = (over: Partial<Row> = {}, auth: "oauth" | "auto" | "none" = "oauth"): Row =>
  ({
    server: { name: "docs", transport: "http", target: "https://docs.example.com/mcp", auth },
    scope: "",
    id: "docs",
    trusted: true,
    disabled: false,
    status: "Signing in",
    tools: [],
    ...over,
  }) as Row;

it("offers the paste field only on the open link of a loopback sign-in", () => {
  expect(signInView(row({ signIn: loop }), true, loop)).toMatchObject({ waiting: true, paste: true });
  expect(signInView(row({ signIn: shared }), true, shared)).toMatchObject({ waiting: true, paste: false });
  // A card whose link a newer one replaced, or a finished sign-in, has nothing to paste into.
  expect(signInView(row({ signIn: loop + "&n=2" }), true, loop)).toMatchObject({
    paste: false,
    text: "A newer sign-in link replaced this one",
  });
  expect(signInView(row({ status: "Connected", tools: ["a"] }), true, loop)).toMatchObject({
    paste: false,
    text: "Connected · 1 tool",
    tone: "success",
  });
});

it("says why a sign-in failed, and tells a cancel or an expired link apart", () => {
  const ended = (over: Partial<Row>) => signInView(row({ status: "Sign in required", ...over }), true, loop);
  expect(ended({ signInFailure: "the provider declined the sign-in (access_denied)" })).toMatchObject({
    retry: true,
    text: "Sign-in failed: the provider declined the sign-in (access_denied)",
    tone: "warning",
  });
  expect(ended({ signInCancelled: true })).toMatchObject({ cancelled: true, text: "Sign-in cancelled" });
  expect(ended({}).text).toBe("The link expired or the sign-in ended");
  expect(signInView(undefined, true, loop).text).toBe("This MCP was removed");
});

it("keeps the trust card to Trusted when a sign-in card carries the status", () => {
  for (const r of [
    row({ status: "Signing in" }),
    row({ status: "Connected", tools: ["a", "b"] }),
    row({ status: "Connected", tools: ["a"], signedIn: true }, "auto"),
    row({ status: "Sign in required" }, "auto"),
  ])
    expect(trustedLine(r).text).toBe("Trusted");
  // No sign-in follows: the trust card says how it connected.
  expect(trustedLine(row({ status: "Connected", tools: ["a", "b"] }, "none"))).toEqual({
    text: "Connected · 2 tools",
    connected: true,
  });
  expect(trustedLine(row({ status: "Connected", tools: ["a"] }, "auto")).text).toBe("Connected · 1 tool");
});

it("offers Sign in on the MCPs screen only while signing in is the next step", () => {
  expect(offersSignIn(row({ status: "Connected", tools: ["a"] }))).toBe(false);
  expect(offersSignIn(row({ status: "Connected", tools: ["a"] }, "auto"))).toBe(false);
  expect(offersSignIn(row({ status: "Connection failed · retrying" }))).toBe(false);
  expect(offersSignIn(row({ status: "Sign in required" }))).toBe(true);
  expect(offersSignIn(row({ status: "Authentication required" }, "auto"))).toBe(true);
  // A sign-in under way can be started over with a new link.
  expect(offersSignIn(row({ status: "Signing in" }))).toBe(true);
  expect(offersSignIn(row({ status: "Sign in required" }, "none"))).toBe(false);
});

it("turns a trusted MCP's trust card into its next step: the sign-in, the API key, or its status", () => {
  expect(trustedStep(row({ status: "Sign in required" }))).toBe("signIn");
  // A connected OAuth MCP stays a sign-in card, which then reads Connected.
  expect(trustedStep(row({ status: "Connected" }))).toBe("signIn");
  expect(trustedStep(row({ status: "API key required" }, "none"))).toBe("key");
  const keyed = (status: string, keyEnv?: string) =>
    trustedStep({ ...row({ status }, "none"), server: { ...row().server, auth: "key", keyEnv } } as Row);
  expect(keyed("Connecting")).toBe("key");
  expect(keyed("Connected")).toBe("status");
  // A key read from a variable is set on the computer, not on the card.
  expect(keyed("Connecting", "DOCS_KEY")).toBe("status");
  expect(trustedStep(row({ status: "Connected" }, "none"))).toBe("status");
});
