import type { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { attention, attentionFeed, read, Row } from "../shared/contracts";

type ReadData = z.output<typeof read.output>;
type Count = z.output<typeof attention.output>;
type Event = z.output<typeof attentionFeed.event>;

const fallback = 60_000;

// Hosts whose feed is live, with the last state each one told. One feed per window serves the badge and every card.
const live = new Set<string>();
const seen = new Map<string, string>();

const badgeKey = (hostId: string) => ["mcp-proxy-attention", hostId];

// The badge's count comes from the feed. The poll only makes up for a missed event, or an app without the feed.
export function badgeQuery(hostId: string, get: () => Promise<Count>) {
  return { queryKey: badgeKey(hostId), queryFn: get, refetchInterval: fallback };
}
export function feedEvent(client: QueryClient, hostId: string, { count, revision }: Event) {
  client.setQueryData<Count>(badgeKey(hostId), { count });
  const before = seen.get(hostId);
  seen.set(hostId, revision);
  if (before !== undefined && before !== revision) refreshCards(client, hostId);
}
// Cards ask again when the feed starts or stops: what they missed, and whether they must poll.
export function feedLive(client: QueryClient, hostId: string, on: boolean) {
  if (live.has(hostId) === on) return;
  if (on) live.add(hostId);
  else live.delete(hostId);
  refreshCards(client, hostId);
}
function refreshCards(client: QueryClient, hostId: string) {
  void client.invalidateQueries({ queryKey: ["mcp-proxy", hostId] });
}

// settled: nothing more will happen to this card. waiting: for the user. moving: a sign-in or connection is under way.
export type Phase = "settled" | "waiting" | "moving";

// What a chat card reads. Cards stay in chats for good, so only one with something under way asks by itself.
export function cardQuery(
  hostId: string,
  scope: string,
  get: (input: { scope: string }) => Promise<ReadData>,
  phase: (data: ReadData) => Phase,
) {
  return {
    queryKey: ["mcp-proxy", hostId, { scope }],
    queryFn: () => get({ scope }),
    refetchInterval: (q: { state: { data?: ReadData } }) => {
      if (!q.state.data) return 30_000;
      const now = phase(q.state.data);
      if (now === "moving") return 2_000;
      return now === "settled" || live.has(hostId) ? (false as const) : fallback;
    },
  };
}

const moving = (row: Row) => row.status === "Signing in" || row.status === "Connecting";
export const findRow = (data: ReadData, scope: string, name: string) =>
  data.rows.find((r) => r.scope === scope && r.server.name === name);

// A sign-in or API key card. An MCP that was removed is settled too.
export function connectPhase(row: Row | undefined): Phase {
  if (!row || row.status === "Connected") return "settled";
  return moving(row) ? "moving" : "waiting";
}
// Once trusted, the card turns into the key or sign-in card, which asks for itself.
export function trustPhase(row: Row | undefined, id: string): Phase {
  if (!row) return "settled";
  if (row.trusted) return moving(row) ? "moving" : "settled";
  return row.id === id ? "waiting" : "settled";
}
export function groupPhase(data: ReadData, group: string, member: string | undefined): Phase {
  return member === group || !data.groups.some((g) => g.name === group) ? "settled" : "waiting";
}
