import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver, type QueryObserverOptions } from "@tanstack/react-query";
import { McpProxySidebarItem } from "./screen";
import { SignInCard } from "./sign-in-card";
import { GroupCard, KeyCard, TrustCard } from "./request-cards";

// Runs each surface's real query against a fake clock and counts what it asks the daemon.
const h = vi.hoisted(() => {
  // React Query only polls where there is a window.
  (globalThis as { window?: unknown }).window ??= globalThis;
  return {
    options: [] as unknown[],
    client: undefined as unknown,
    asked: 0,
    answer: {} as unknown,
    feed: "connecting",
    onEvent: undefined as ((event: { count: number; revision: string }) => void) | undefined,
    cleanups: [] as Array<() => void>,
  };
});
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => [initial, () => {}],
  useEffect: (run: () => (() => void) | undefined) => {
    const cleanup = run();
    if (cleanup) h.cleanups.push(cleanup);
  },
}));
vi.mock("react-native", () => ({ Platform: { OS: "web" }, View: "", Text: "", Pressable: "", TextInput: "" }));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "", ScrollView: "", SidebarRow: "" }));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: () => {},
  useRpc: () => async () => {
    h.asked++;
    return h.answer;
  },
  useSubscription: (_contract: unknown, _input: unknown, onEvent: typeof h.onEvent) => {
    h.onEvent = onEvent;
    return { status: h.feed };
  },
}));
vi.mock("@tanstack/react-query", async (original) => ({
  ...(await original<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => h.client,
  useMutation: () => ({}),
  useQuery: (options: unknown) => {
    h.options.push(options);
    return {};
  },
}));

const host = { id: "desktop" };
const theme = { colors: {} };
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
let client: QueryClient;
beforeEach(() => {
  vi.useFakeTimers();
  h.client = client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  h.feed = "connecting";
});
afterEach(() => {
  for (const cleanup of [...h.cleanups.splice(0), ...open.splice(0)]) cleanup();
  client.clear();
  vi.useRealTimers();
});
const open: Array<() => void> = [];
async function show(surface: () => unknown) {
  h.options = [];
  // Some cards only wrap the panel that does the work.
  let node = surface() as { type?: unknown; props?: unknown } | undefined;
  while (typeof node?.type === "function") node = node.type(node.props);
  const observer = new QueryObserver(client, h.options[0] as QueryObserverOptions);
  open.push(observer.subscribe(() => {}));
  await vi.advanceTimersByTimeAsync(0);
  h.asked = 0;
  return observer;
}
const badge = () => show(() => McpProxySidebarItem({ host, theme } as never));
// The feed as the badge's surface sees it: live once the plugin acknowledged it.
async function badgeWithFeed() {
  h.feed = "live";
  const observer = await badge();
  h.onEvent?.({ count: 0, revision: "a" });
  return observer;
}
const row = (over: object) => ({
  rows: [{ id: "one", scope: "", trusted: true, tools: [], server: { name: "docs", auth: "oauth" }, ...over }],
  groups: [{ name: "work", projects: [], workspaces: [] }],
});
const data = { scope: "", name: "docs", title: "Docs", id: "one", url: "https://example.com/sign-in" };
const card = (Component: unknown, over: object = {}) =>
  show(() => (Component as (p: unknown) => unknown)({ host, theme, item: { data: { ...data, ...over } } }));

describe("the sidebar badge", () => {
  it("asks at most once a minute", async () => {
    h.answer = { count: 0 };
    await badge();
    await minutes(10);
    expect(h.asked).toBeLessThanOrEqual(10);
    expect(h.asked).toBeGreaterThan(5);
  });
  it("shows a pushed count without asking", async () => {
    h.answer = { count: 0 };
    const observer = await badgeWithFeed();
    h.asked = 0;
    h.onEvent!({ count: 2, revision: "b" });
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.getCurrentResult().data).toEqual({ count: 2 });
    expect(h.asked).toBe(0);
  });
});

describe("a card left in a chat", () => {
  const settled: Array<[string, unknown, object, object?]> = [
    ["a sign-in that connected", SignInCard, row({ status: "Connected" })],
    ["a sign-in for an MCP that was removed", SignInCard, { rows: [], groups: [] }],
    ["trust that was given", TrustCard, row({ status: "Connected" })],
    ["trust for an MCP that was removed", TrustCard, { rows: [], groups: [] }],
    ["trust for a definition that changed", TrustCard, row({ status: "Trust required", trusted: false, id: "two" })],
    ["an API key that works", KeyCard, row({ status: "Connected" })],
    ["a group that was removed", GroupCard, { rows: [], groups: [] }, { group: "work" }],
  ];
  it.each(settled)("never asks again: %s", async (_name, Component, answer, over) => {
    h.answer = answer;
    await card(Component, over);
    await minutes(10);
    expect(h.asked).toBe(0);
  });

  const unanswered: Array<[string, unknown, object, object?]> = [
    ["a sign-in whose link expired", SignInCard, row({ status: "Sign in required" })],
    ["trust not given yet", TrustCard, row({ status: "Trust required", trusted: false })],
    ["an API key not entered yet", KeyCard, row({ status: "Key required" })],
    ["a group request not answered yet", GroupCard, row({ status: "Connected" }), { scope: "/lab", group: "work" }],
  ];
  it.each(unanswered)("waits for the feed instead of asking: %s", async (_name, Component, answer, over) => {
    h.answer = { ...answer, count: 0 };
    await badgeWithFeed();
    client.removeQueries({ queryKey: ["mcp-proxy-attention"] });
    open.splice(0).forEach((close) => close());
    await card(Component, over);
    await minutes(10);
    expect(h.asked).toBe(0);
    h.onEvent!({ count: 1, revision: "a" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.asked).toBe(0);
    h.onEvent!({ count: 1, revision: "b" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.asked).toBe(1);
  });
  it.each(unanswered)("asks once a minute without the feed: %s", async (_name, Component, answer, over) => {
    h.answer = answer;
    await card(Component, over);
    await minutes(10);
    expect(h.asked).toBeLessThanOrEqual(10);
    expect(h.asked).toBeGreaterThan(5);
  });
  it("goes back to asking when the feed stops", async () => {
    h.answer = { ...row({ status: "Sign in required" }), count: 0 };
    await badgeWithFeed();
    open.splice(0).forEach((close) => close());
    await card(SignInCard);
    h.cleanups.splice(0).forEach((cleanup) => cleanup());
    await minutes(5);
    expect(h.asked).toBeGreaterThan(3);
    expect(h.asked).toBeLessThanOrEqual(6);
  });
  it("follows a sign-in under way closely", async () => {
    h.answer = row({ status: "Signing in" });
    await card(SignInCard);
    await minutes(1);
    expect(h.asked).toBe(30);
    h.answer = row({ status: "Connected" });
    await minutes(1);
    expect(h.asked).toBe(31);
  });
});
