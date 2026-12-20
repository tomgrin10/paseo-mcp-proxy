import { beforeEach, expect, it, vi } from "vitest";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { McpProxyScreen, sharedNames } from "./screen";
import { GroupsTab } from "./groups";

const state: unknown[] = [];
let cursor = 0;
const mutate = vi.fn();
const external = vi.hoisted(() => vi.fn());
const extra = vi.hoisted(() => [] as unknown[]);
const update = vi.fn();
const openBrowser = vi.fn();
const openWorkspace = vi.fn().mockResolvedValue({ id: "lab-workspace" });
const clients = vi.fn((_id: string) => ({ workspaces: { open: openWorkspace } }));
let run: (input: unknown) => Promise<void>;
// The page's saved view choices, as the daemon would keep them.
let saved: Record<string, unknown> = {};
const saveView = vi.fn(async (values: Record<string, unknown>) => {
  saved = values;
  return true;
});
beforeEach(() => {
  saved = {};
  saveView.mockClear();
});

vi.mock("react", () => ({
  useState(initial: unknown) {
    const i = cursor++;
    if (i >= state.length) state.push(initial);
    return [
      state[i],
      (next: unknown) => {
        state[i] = next;
      },
    ];
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  TextInput: "TextInput",
}));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: external,
  getPaseoClient: (id: string) => clients(id),
  // Honors the host filter, and answers grouped queries with one group per workspace.
  useWorkspaces: (q?: { hosts?: string[]; groupBy?: unknown }) => {
    if (q?.hosts && !q.hosts.includes("desktop")) return [];
    return q?.groupBy
      ? [{ key: "ws\n/lab/project", title: "Lab", items: [{ id: "ws", hostId: "desktop" }] }]
      : [{ id: "ws", hostId: "desktop" }];
  },
  useHosts: () => [],
  useRpc: () => update,
  useSettings: () => ({ status: "ready", values: saved, revision: "r", save: saveView }),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon", ScrollView: "ScrollView" }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: {
      projects: ["/lab/project"],
      rows: [
        {
          id: "demo",
          scope: "",
          trusted: true,
          status: "Connected",
          tools: [{}, {}],
          server: { name: "demo", transport: "auto", target: "https://demo.test", auth: "auto" },
        },
        {
          id: "z",
          scope: "/lab/project",
          trusted: true,
          status: "Sign in required",
          tools: Array(10).fill({}),
          server: { name: "z", displayName: "Alpha", transport: "auto", target: "https://alpha.test", auth: "auto" },
        },
        ...extra,
      ],
      disabled: [],
      errors: [],
      activity: [],
      groups: [
        { name: "work", displayName: "Work", projects: ["/lab/project"], workspaces: [] },
        { name: "personal", displayName: "Personal", projects: [], workspaces: [] },
      ],
      workspaces: {},
    },
  }),
  useMutation: ({ mutationFn }: { mutationFn: typeof run }) => {
    run = mutationFn;
    return { mutate };
  },
}));

function render() {
  cursor = 0;
  const screen = McpProxyScreen({ theme: { colors: {} }, layout: {}, host: { id: "local" } } as PluginScreenProps);
  type Node = {
    type: string;
    props: {
      accessibilityLabel?: string;
      accessibilityState?: { selected: boolean };
      children?: Node[] | string;
      onPress?: () => void;
      onChangeText?: (s: string) => void;
      value?: string;
      secureTextEntry?: boolean;
    };
  };
  const nodes: Node[] = [];
  function visit(node: Node | Node[] | string | undefined) {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object") {
      nodes.push(node);
      visit(node.props.children);
    }
  }
  visit(screen as unknown as Node);
  return nodes;
}
function press(title: string) {
  const nodes = render();
  // An exact label wins over a parent row whose children merely mention it.
  const button =
    nodes.find((n) => n.props.onPress && n.props.accessibilityLabel === title) ??
    nodes.find(
      (n) =>
        n.props.onPress &&
        (n.props.accessibilityLabel === title || JSON.stringify(n.props.children).includes('"' + title + '"')),
    );
  expect(button, title).toBeDefined();
  button!.props.onPress!();
}
const texts = () =>
  render()
    .filter((n) => n.type === "Text")
    .map((n) => n.props.children);
it("puts what needs you first, and sorts inside each section by name, who gets it, status and tools", () => {
  extra.push({
    id: "b",
    scope: "",
    trusted: true,
    status: "Connected",
    tools: Array(5).fill({}),
    server: { name: "beta", displayName: "Beta", transport: "auto", target: "https://beta.test", auth: "none" },
  });
  try {
    state.length = 0;
    const order = () => texts().filter((t) => ["Alpha", "demo", "Beta"].includes(String(t)));
    expect(order()).toEqual(["Alpha", "Beta", "demo"]);
    expect(texts()).toContain("Needs you to sign in");
    press("Sort by Tools");
    expect(order()).toEqual(["Alpha", "Beta", "demo"]);
    press("Sort by Tools");
    expect(order()).toEqual(["Alpha", "demo", "Beta"]);
    // The choice is kept with the daemon, so a fresh page shows the same order.
    expect(saveView).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: { column: "Tools", descending: false } }),
      "r",
    );
    state.length = 0;
    expect(order()).toEqual(["Alpha", "demo", "Beta"]);
    press("Sort by Name");
    press("Sort by Name");
    expect(order()).toEqual(["Alpha", "demo", "Beta"]);
    press("Sort by Who gets it");
    press("Sort by Status");
    expect(order()[0]).toBe("Alpha");
  } finally {
    extra.length = 0;
  }
});
it("shows what one project gets from its name on a row, keeps that choice, and searches by ID", () => {
  state.length = 0;
  press("Show what lab/project gets");
  expect(saved.place).toBe("/lab/project");
  expect(texts()).toContain("What agents in lab/project get");
  state.length = 0;
  expect(texts()).toContain("What agents in lab/project get");
  const search = () => render().find((n) => n.props.accessibilityLabel === "Search MCPs")!;
  search().props.onChangeText!(" Z ");
  expect(texts()).toContain("Alpha");
  expect(texts()).not.toContain("demo");
  search().props.onChangeText!("missing");
  expect(texts()).toContain("No matching MCPs.");
  press("Clear search");
  expect(texts()).toEqual(expect.arrayContaining(["Alpha", "demo"]));
  press("Show all");
  expect(saved.place).toBe("");
});
it("keeps rows closed in Compact, opens every row in Normal, and keeps the choice", () => {
  state.length = 0;
  const selectedView = () =>
    render().find((n) => n.props.accessibilityLabel?.endsWith(" view") && n.props.accessibilityState?.selected)?.props
      .accessibilityLabel;
  expect(selectedView()).toBe("Compact view");
  expect(texts()).not.toContain("https://demo.test");
  press("Open demo");
  expect(texts()).toEqual(expect.arrayContaining(["https://demo.test", "Reconnect", "Edit", "Remove"]));
  state.length = 0;
  press("Normal view");
  expect(saved.compact).toBe(false);
  expect(texts()).toEqual(expect.arrayContaining(["https://demo.test", "https://alpha.test"]));
});
it("opens an empty Add MCP form and validates only when saving", () => {
  state.length = 0;
  press("Add MCP");
  const fields = render().filter((n) => n.type === "TextInput");
  // Name and address up front; the rest waits under More options.
  expect(fields.map((n) => n.props.accessibilityLabel)).toEqual(["Name", "Address"]);
  expect(fields.map((n) => n.props.value)).toEqual(["", ""]);
  press("Save");
  expect(mutate).not.toHaveBeenCalled();
  fields[0].props.onChangeText!("Annie for Anyshift-Infrastructure (Dev)");
  render().filter((n) => n.type === "TextInput")[1].props.onChangeText!("https://example.org/mcp");
  press("More options");
  render().find((n) => n.props.accessibilityLabel === "Agent instructions")!.props.onChangeText!(
    "Use for development only.",
  );
  press("Save");
  expect(mutate).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "annie-for-anyshift-infrastructure-dev",
      action: "save",
      server: expect.objectContaining({
        instructions: "Use for development only.",
        displayName: "Annie for Anyshift-Infrastructure (Dev)",
        transport: "auto",
        auth: "auto",
      }),
    }),
  );
});

it("shares only unambiguous custom names across matching Git projects", () => {
  const keys = { "/lab/workspace": "remote:org/workspace" };
  const peer = { projectKey: "remote:org/workspace", projectCustomName: "Anyshift" };
  expect(sharedNames(keys, [peer, { projectKey: "remote:other/workspace", projectCustomName: "Other" }])).toEqual({
    "/lab/workspace": "Anyshift",
  });
  expect(sharedNames(keys, [peer, { ...peer, projectCustomName: "Different" }])).toEqual({});
  expect(sharedNames({}, [peer])).toEqual({});
});

it("opens the chosen browser without sending the preference to the daemon", async () => {
  cursor = 0;
  McpProxyScreen({
    theme: { colors: {} },
    layout: {},
    host: { id: "lab" },
    navigation: { openBrowser },
  } as unknown as PluginScreenProps);
  const url = "https://example.org/auth";
  update.mockResolvedValue({ url });
  openBrowser.mockImplementationOnce(() => {
    throw Error("Workspace is unavailable on the requested host.");
  });
  await run({ action: "login", browser: "paseo" });
  expect(clients).toHaveBeenCalledWith("lab");
  expect(openWorkspace).toHaveBeenCalledWith("/lab/project");
  expect(update).toHaveBeenCalledTimes(1);
  expect(openBrowser).toHaveBeenCalledWith({ url, workspaceId: "lab-workspace", serverId: "lab" });
  expect(external).not.toHaveBeenCalled();
  await run({ action: "login", browser: "default" });
  expect(external).toHaveBeenCalledWith(url);
  expect(update).toHaveBeenCalledWith({ action: "login" });
});

it("keeps the OAuth secret out of the server definition", () => {
  state.length = 0;
  press("MCPs");
  press("Add MCP");
  press("More options");
  press("Browser OAuth");
  press("Manual client");
  const input = (label: string, value: string) =>
    render().find((n) => n.type === "TextInput" && n.props.accessibilityLabel?.startsWith(label))!.props.onChangeText!(
      value,
    );
  input("Name", "Example");
  input("Address", "https://example.org/mcp");
  input("Client ID", "test-id");
  input("Client secret", "test-secret");
  press("Save");
  const payload = mutate.mock.lastCall![0];
  expect(payload.clientSecret).toBe("test-secret");
  expect(payload.server.oauthClient).toEqual({ id: "test-id", port: 43127 });
  expect(JSON.stringify(payload.server)).not.toContain("test-secret");
});
it("saves variable references instead of typed credentials", () => {
  state.length = 0;
  press("MCPs");
  press("Add MCP");
  press("More options");
  const input = (name: string, value: string) =>
    render().find((n) => n.type === "TextInput" && n.props.accessibilityLabel?.startsWith(name))!.props.onChangeText!(
      value,
    );
  input("Name", "Service");
  input("Address", "${SERVICE_URL}");
  press("API key");
  input("API key", "discard-me");
  press("Environment variable");
  input("API key variable name", "SERVICE_KEY");
  press("Save");
  expect(mutate.mock.lastCall![0].server.keyEnv).toBe("SERVICE_KEY");
  expect(mutate.mock.lastCall![0].key).toBeUndefined();
  press("Browser OAuth");
  press("Manual client");
  input("Client ID", "${CLIENT_ID}");
  press("Environment variable");
  input("Client secret variable name", "SERVICE_SECRET");
  press("Save");
  const payload = mutate.mock.lastCall![0];
  expect(payload.server.oauthClient).toEqual({ id: "${CLIENT_ID}", port: 43127, secretEnv: "SERVICE_SECRET" });
  expect(payload.clientSecret).toBeUndefined();
  expect(payload.server.keyEnv).toBeUndefined();
});

it("disconnects a connected MCP from its opened row", () => {
  state.length = 0;
  press("Open demo");
  press("Disconnect");
  expect(mutate).toHaveBeenLastCalledWith({ scope: "", name: "demo", action: "disconnect", id: "demo" });
});

it("shows the pasted callback address so a wrong paste can be seen", () => {
  extra.push({
    id: "docs",
    scope: "",
    trusted: true,
    status: "Signing in",
    tools: [],
    server: { name: "example-docs", transport: "auto", target: "https://acme.example/mcp", auth: "oauth" },
  });
  try {
    state.length = 0;
    press("Continue sign-in");
    const field = () => render().find((n) => n.props.accessibilityLabel === "Callback URL")!;
    expect(field().props.secureTextEntry).toBeFalsy();
    field().props.onChangeText!("127.0.0.1:43210/callback?code=c&state=s");
    expect(field().props.value).toBe("127.0.0.1:43210/callback?code=c&state=s");
    mutate.mockClear();
    press("Finish sign-in");
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "finishLogin",
        id: "docs",
        callback: "127.0.0.1:43210/callback?code=c&state=s",
      }),
    );
  } finally {
    extra.length = 0;
  }
});

it("offers Sign in on an inherited MCP that needs one, and signs in where it is defined", () => {
  extra.push({
    id: "docs",
    scope: "",
    trusted: true,
    status: "Sign in required",
    tools: [],
    server: {
      name: "example-docs",
      displayName: "Docs",
      transport: "auto",
      target: "https://acme.example/mcp",
      auth: "oauth",
    },
  });
  try {
    state.length = 0;
    // The project view lists the global Docs as inherited.
    press("Show what lab/project gets");
    render().find((n) => n.props.accessibilityLabel === "Search MCPs")!.props.onChangeText!("Docs");
    press("Open Docs");
    expect(
      render()
        .filter((n) => n.type === "Text")
        .map((n) => n.props.children),
    ).toContain("Hide for project");
    press("Sign in");
    mutate.mockClear();
    press("Default web browser");
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ action: "login", scope: "", id: "docs", name: "example-docs" }),
    );
  } finally {
    extra.length = 0;
  }
});

it("limits a global MCP to groups from the editor, or gives it to every agent", () => {
  state.length = 0;
  mutate.mockClear();
  press("MCPs");
  press("Add MCP");
  const input = (name: string, value: string) =>
    render().find((n) => n.type === "TextInput" && n.props.accessibilityLabel?.startsWith(name))!.props.onChangeText!(
      value,
    );
  input("Name", "Tickets");
  input("Address", "https://example.org/mcp");
  press("Work");
  press("Save");
  expect(mutate.mock.lastCall![0]).toMatchObject({ scope: "", server: { name: "tickets", groups: ["work"] } });
  press("Every agent");
  press("Save");
  expect(mutate.mock.lastCall![0].server.groups).toBeUndefined();
});

it("moves the selected project between groups from its MCPs", () => {
  state.length = 0;
  mutate.mockClear();
  press("Show what lab/project gets");
  const selected = () =>
    render().find((n) => n.props.accessibilityLabel?.startsWith("Group: ") && n.props.accessibilityState?.selected)
      ?.props.accessibilityLabel;
  expect(selected()).toBe("Group: Work");
  press("Group: Personal");
  expect(mutate).toHaveBeenLastCalledWith({
    action: "setGroup",
    scope: "/lab/project",
    name: "personal",
    group: "personal",
  });
  press("Group: None");
  expect(mutate).toHaveBeenLastCalledWith({ action: "setGroup", scope: "/lab/project", name: "work", group: null });
});

it("shows each group's places and MCPs, and adds or takes out places", () => {
  state.length = 0;
  cursor = 0;
  const act = vi.fn();
  const open = vi.fn();
  const data = {
    groups: [{ name: "work", displayName: "Work", projects: ["/lab/project"], workspaces: ["ws-1"] }],
    rows: [
      { id: "t", scope: "", server: { name: "tickets", displayName: "Tickets", groups: ["work"] } },
      { id: "b", scope: "", server: { name: "browser" } },
    ],
  };
  const places = [
    { scope: "/lab/project", name: "Lab", detail: "Project" },
    { scope: "workspace:ws-1", name: "Site", detail: "Workspace in Lab" },
    { scope: "workspace:ws-2", name: "Notes", detail: "Workspace in Lab" },
  ];
  type Node = { type: string; props: { accessibilityLabel?: string; children?: unknown; onPress?: () => void } };
  const nodes = () => {
    cursor = 0;
    const out: Node[] = [];
    const visit = (n: unknown) => {
      if (Array.isArray(n)) n.forEach(visit);
      else if (n && typeof n === "object" && "props" in n) {
        out.push(n as Node);
        visit((n as Node).props.children);
      }
    };
    visit(
      GroupsTab({
        theme: { colors: {} } as never,
        data: data as never,
        places,
        label: (scope) => places.find((p) => p.scope === scope)?.name ?? scope,
        busy: false,
        act,
        open,
      }),
    );
    return out;
  };
  const tap = (label: string) => nodes().find((n) => n.props.accessibilityLabel === label)!.props.onPress!();
  const texts = () => nodes().flatMap((n) => (typeof n.props.children === "string" ? [n.props.children] : []));
  expect(texts()).toEqual(expect.arrayContaining(["Lab", "Site", "Tickets", "And every global MCP: browser."]));
  tap("Take Site out of the group");
  expect(act).toHaveBeenLastCalledWith({ action: "setGroup", scope: "workspace:ws-1", name: "work", group: null });
  tap("Open Lab MCPs");
  expect(open).toHaveBeenCalledWith("/lab/project");
  tap("Add a project or workspace to Work");
  tap("Put Notes in Work");
  expect(act).toHaveBeenLastCalledWith({ action: "setGroup", scope: "workspace:ws-2", name: "work", group: "work" });
});

it("draws the transport choice once in Add MCP, apart from who gets it", () => {
  state.length = 0;
  press("MCPs");
  press("Add MCP");
  press("More options");
  const texts = render()
    .filter((n) => n.type === "Text")
    .map((n) => n.props.children);
  expect(texts.filter((t) => t === "Streamable HTTP")).toHaveLength(1);
  expect(texts.filter((t) => t === "Try Streamable HTTP first, then legacy SSE at the same URL.")).toHaveLength(1);
  // The group choices hold only their own button.
  press("Work");
  expect(
    render()
      .filter((n) => n.type === "Text")
      .map((n) => n.props.children),
  ).toContain("Only agents whose workspace or project is in Work.");
});

// Tom's rule for this redesign: move, don't remove. Every action and view the old page offered is still reachable.
it("still offers every action and tab the page had before the redesign", () => {
  extra.push(
    {
      id: "u",
      scope: "/lab/project",
      trusted: false,
      status: "Untrusted",
      tools: [],
      server: { name: "cli", displayName: "CLI", transport: "stdio", target: "acme", args: [], auth: "none" },
    },
    {
      id: "off",
      scope: "",
      trusted: true,
      disabled: true,
      status: "Disabled",
      tools: [],
      server: { name: "old", displayName: "Old", transport: "auto", target: "https://old.test", auth: "none" },
    },
    {
      id: "k",
      scope: "",
      trusted: true,
      status: "API key required",
      tools: [],
      server: { name: "vault", displayName: "Vault", transport: "auto", target: "https://vault.test", auth: "auto" },
    },
  );
  try {
    state.length = 0;
    press("Normal view");
    const all = texts();
    for (const t of ["MCPs", "Groups", "Activity", "Add MCP", "Trust this definition", "Enable", "Reconnect"])
      expect(all, t).toContain(t);
    for (const t of ["Disconnect", "Edit", "Disable on this daemon", "Remove", "Enter API key", "Sign in"])
      expect(all, t).toContain(t);
    const labels = render().map((n) => n.props.accessibilityLabel);
    for (const t of ["Search MCPs", "Sort by Name", "Sort by Tools", "Compact view", "Normal view"])
      expect(labels, t).toContain(t);
    expect(labels.some((l) => l?.startsWith("Choose a project or workspace"))).toBe(true);
    press("Show what lab/project gets");
    expect(texts()).toEqual(expect.arrayContaining(["Hide for project", "Override"]));
  } finally {
    extra.length = 0;
  }
});

it("adds a command typed in Address as a Local stdio MCP for the chosen project", () => {
  state.length = 0;
  mutate.mockClear();
  press("Add MCP");
  const input = (name: string, value: string) =>
    render().find((n) => n.type === "TextInput" && n.props.accessibilityLabel === name)!.props.onChangeText!(value);
  input("Name", "Acme CLI");
  input("Address", "acme-mcp --readonly");
  expect(texts()).toContain("Runs on this computer: acme-mcp --readonly");
  press("Another project or workspace…");
  press("lab/project");
  expect(texts()).toContain("Only agents in lab/project.");
  press("Save and trust");
  expect(mutate.mock.lastCall![0]).toMatchObject({
    scope: "/lab/project",
    action: "save",
    server: { name: "acme-cli", transport: "stdio", target: "acme-mcp", args: ["--readonly"], auth: "none" },
  });
});

it("keeps every Add MCP field the old form had, under More options", () => {
  state.length = 0;
  press("Add MCP");
  press("More options");
  const all = texts();
  for (const t of ["Transport", "Auto", "Streamable HTTP", "Legacy SSE", "Local stdio", "Authentication", "None"])
    expect(all, t).toContain(t);
  for (const t of ["API key", "Browser OAuth", "Agent instructions · optional", "Cancel", "Save"])
    expect(all, t).toContain(t);
  press("Local stdio");
  expect(render().map((n) => n.props.accessibilityLabel)).toEqual(
    expect.arrayContaining(["Arguments · JSON array", "Child environment · optional JSON object"]),
  );
});
