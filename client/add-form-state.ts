import type { Definition } from "../shared/contracts";

// A link the proxy connects to: a URL, a host and port, or a ${VARIABLE} that holds one.
export function isLink(address: string) {
  const a = address.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(a) || /^\$\{/.test(a) || /^[\w.-]+:\d+(\/|$)/.test(a);
}

// The Address field holds a link or a command that runs on this computer. A command becomes a Local stdio MCP: its
// first word is the program and the rest its arguments, unless More options already lists the arguments.
export function fromAddress(d: Pick<Definition, "transport" | "target" | "auth">, args: string) {
  const address = d.target.trim();
  const noArgs = !args.trim() || args.trim() === "[]";
  const split = () => {
    const [program, ...rest] = address.split(/\s+/);
    return { target: program, args: noArgs ? JSON.stringify(rest) : args };
  };
  if (!address) return { transport: d.transport, target: address, auth: d.auth, args };
  if (d.transport !== "stdio" && !isLink(address))
    // A command can't sign in with a browser; an API key goes to it as a variable.
    return { transport: "stdio" as const, auth: d.auth === "key" ? ("key" as const) : ("none" as const), ...split() };
  if (d.transport === "stdio" && noArgs && /\s/.test(address))
    return { transport: d.transport, auth: d.auth, ...split() };
  return { transport: d.transport, target: address, auth: d.auth, args };
}
