import { needsKey, type Row } from "../shared/contracts";
import { offersSignIn } from "./sign-in-state";

// The one thing an MCP waits on from you, shown as the button on its row. Every other action stays in the opened row.
export type Step = "review" | "key" | "finish" | "signIn" | "address";
// Where a row sits in the list: what needs you, what works, and what isn't in use here.
export type Section = "needs" | "working" | "off";

export function nextStep(r: Pick<Row, "status" | "server" | "trusted" | "disabled">): Step | undefined {
  if (r.disabled) return undefined;
  // Trusting shows the definition first, as it always did; the button opens it rather than trusting blind.
  if (!r.trusted) return "review";
  if (needsKey(r) || (r.server.auth === "key" && !r.server.keyEnv && r.status === "Key required")) return "key";
  if (r.status === "Signing in") return "finish";
  if (offersSignIn(r)) return "signIn";
  if (/retrying|failed|unreachable|error/i.test(r.status) && r.status !== "Disconnected") return "address";
  return undefined;
}

// `idle` is true for a row this place doesn't use: hidden, overridden, or only for groups it isn't in.
export function section(r: Pick<Row, "status" | "server" | "trusted" | "disabled">, idle = false): Section {
  if (idle || r.disabled || r.status === "Disconnected") return "off";
  return nextStep(r) ? "needs" : "working";
}

export const stepLabel: Record<Step, string> = {
  review: "Review and trust",
  key: "Enter key",
  finish: "Continue sign-in",
  signIn: "Sign in",
  address: "Edit address",
};

// The line under an MCP's name when it waits on you.
export function stepText(step: Step, r: Pick<Row, "status" | "signInFailure">, addedBy: string) {
  switch (step) {
    case "review":
      return addedBy;
    case "key":
      return "Needs an API key";
    case "finish":
      return "Waiting for you to finish signing in";
    case "signIn":
      return r.signInFailure ? "Sign-in failed: " + r.signInFailure : "Needs you to sign in";
    case "address":
      return "Can't reach its address" + (/retrying/i.test(r.status) ? " · retrying" : "");
  }
}

// "2026-12-20T14:37:00Z · Global · calendar · Signed in" -> the last three lines about this MCP, newest first.
export function recent(activity: readonly string[], name: string, scope: (part: string) => boolean = () => true) {
  return activity
    .map((line) => line.split(" · "))
    .filter((p) => p[2] === name && scope(p[1]))
    .slice(0, 3)
    .map(([at, , , ...what]) => {
      const t = new Date(at);
      return (isNaN(t.getTime()) ? "" : t.toTimeString().slice(0, 5) + "  ") + what.join(" · ");
    });
}
