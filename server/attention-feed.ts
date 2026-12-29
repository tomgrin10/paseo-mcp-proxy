import type { PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type { z } from "zod";
import type { attentionFeed } from "../shared/contracts";

type Event = z.output<typeof attentionFeed.event>;

// Tells every open app window what changed, so none has to keep asking. A new window hears the current state at once.
export class AttentionFeed {
  private windows = new Set<(event: Event) => void>();
  private last?: Event;
  open({ push, signal }: Pick<PluginSubscriptionContext<Event>, "push" | "signal">) {
    if (signal.aborted) return;
    // A push that fails means the window is gone; `signal` says so too.
    const send = (event: Event) => void push(event).catch(() => {});
    this.windows.add(send);
    signal.addEventListener("abort", () => this.windows.delete(send), { once: true });
    if (this.last) send(this.last);
  }
  publish(event: Event) {
    if (this.last?.count === event.count && this.last.revision === event.revision) return;
    this.last = event;
    for (const send of this.windows) send(event);
  }
}
