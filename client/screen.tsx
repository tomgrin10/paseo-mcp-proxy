import {
  useHosts,
  useWorkspaces,
  getPaseoClient,
  useRpc,
  useSettings,
  openExternalUrl,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  type PluginIconProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import { mcpIcon, normalViewIcon, compactViewIcon } from "./icons";
import { GroupsTab, placeIcon, type Place } from "./groups";
import { DefinitionDetails } from "./definition";
import { offersSignIn } from "./sign-in-state";
import { fromAddress, isLink } from "./add-form-state";
import { nextStep, recent, section, stepLabel, stepText, type Section } from "./list-state";
import { defaultView, listColumns, viewSettings, type ListColumn, type View as ViewChoices } from "../shared/view";
import {
  attention,
  change,
  read,
  definition,
  callbackUrl,
  instructionLimit,
  mcpId,
  groupName,
  scopeKind,
  workspaceId,
  workspaceScope,
  type Definition,
  type Row,
} from "../shared/contracts";

export const SCREEN_ID = "mcp-proxy";
// Overview's table became the MCPs list; Groups and Activity stay as they were.
const TABS = [
  { id: "servers", label: "MCPs", icon: "Server" },
  { id: "groups", label: "Groups", icon: "Users" },
  { id: "activity", label: "Activity", icon: "Activity" },
] as const;
type TabId = (typeof TABS)[number]["id"];
export function McpProxySidebarItem({ host, theme, currentScreen, openScreen }: PluginSidebarItemProps) {
  const countRpc = useRpc(attention);
  const { data } = useQuery({
    queryKey: ["mcp-proxy-attention", host.id],
    queryFn: () => countRpc({}),
    refetchInterval: 5000,
  });
  const count = data?.count ?? 0;
  return (
    <SidebarRow
      label="MCP Proxy"
      icon={
        count === 0
          ? { svg: mcpIcon }
          : ({ size, color }: PluginIconProps) => (
              <View style={{ width: size, height: size }}>
                <Icon icon={{ svg: mcpIcon }} size={size} color={color} />
                <View
                  accessibilityLabel={count === 1 ? "1 MCP needs sign-in" : count + " MCPs need sign-in"}
                  style={{
                    position: "absolute",
                    top: -7,
                    right: -7,
                    backgroundColor: theme.colors.statusWarning,
                    borderColor: theme.colors.surface0,
                    borderWidth: 1,
                    minWidth: 15,
                    height: 15,
                    borderRadius: 8,
                    paddingHorizontal: 2,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text style={{ fontWeight: "700", fontSize: 10, lineHeight: 13, color: "#161616" }}>
                    {count > 99 ? "99+" : count}
                  </Text>
                </View>
              </View>
            )
      }
      active={currentScreen?.screenId === SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
    />
  );
}

export function McpProxyScreen({ theme, layout, host, navigation }: PluginScreenProps) {
  const [tab, setTab] = useState<TabId>("servers");
  // Sort, Compact/Normal and the chosen place are kept with the daemon; `pending` shows a choice before it's saved.
  const settings = useSettings(viewSettings);
  const [pending, setPending] = useState<Partial<ViewChoices>>({});
  const view: ViewChoices = { ...defaultView, ...(settings.status === "ready" ? settings.values : {}), ...pending };
  function choose(next: Partial<ViewChoices>) {
    setPending({ ...pending, ...next });
    if (settings.status === "ready") void settings.save({ ...view, ...next }, settings.revision);
  }
  const { sort, compact } = view;
  const scope = view.place;
  const setScope = (place: string) => choose({ place });
  const [open, setOpen] = useState("");
  const [keyFor, setKeyFor] = useState("");
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [placeSearch, setPlaceSearch] = useState("");
  // `at` is where the MCP is saved: its own scope when the list shows every MCP.
  const [edit, setEdit] = useState<{ row?: Row; d: Definition; at: string }>();
  const [args, setArgs] = useState("");
  const [clientId, setClientId] = useState<string>();
  const [clientSecret, setClientSecret] = useState<string | null>("");
  const [port, setPort] = useState("43127");
  const [keyEnv, setKeyEnv] = useState<string>();
  const [secretEnv, setSecretEnv] = useState<string>();
  const [childEnv, setChildEnv] = useState("");
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [browserMenu, setBrowserMenu] = useState("");
  const [callback, setCallback] = useState({ id: "", value: "" });
  // The Add form shows name, address and who gets it; the rest waits under More options.
  const [moreOpen, setMoreOpen] = useState(false);
  const [otherPlaces, setOtherPlaces] = useState(false);
  const workspaces = useWorkspaces({
    hosts: [host.id],
    where: (w) => !w.background && w.hostId === host.id,
    groupBy: (w) => ({ key: w.id + "\n" + w.projectRootPath, title: w.title || w.name }),
  }).map((g) => {
    const [id, projectRootPath] = g.key.split("\n");
    return { id, projectRootPath, name: g.title || id };
  });
  const own = workspaceId(scope) ? workspaces.find((w) => w.id === workspaceId(scope)) : undefined;
  const workspace = own ?? workspaces.find((w) => w.projectRootPath === scope) ?? workspaces[0];
  const [confirm, setConfirm] = useState("");
  const get = useRpc(read),
    update = useRpc(change);
  // Every MCP at once, or what one chosen project or workspace gets (with Hide and Override, as before).
  const everywhere = tab === "groups" || !scope;
  const filter = { scope: everywhere ? "" : scope, overview: everywhere };
  const query = useQuery({
    queryKey: ["mcp-proxy", host.id, filter],
    queryFn: () => get(filter),
    refetchInterval: 3000,
  });
  const browserRoot = (workspaceId(scope) ? own?.projectRootPath : scope) || query.data?.projects[0];
  const canBrowse = !!navigation?.openBrowser && !!(workspace || browserRoot);
  const mutation = useMutation({
    mutationFn: async ({ browser, ...input }: Parameters<typeof update>[0] & { browser?: "default" | "paseo" }) => {
      if (browser !== "paseo") {
        const response = await update(input);
        if (response.url) await openExternalUrl(response.url);
        return;
      }
      if (!navigation?.openBrowser || (!workspace && !browserRoot))
        throw Error("Paseo browser requires a project on this daemon.");
      // Paseo selects the browser network from the owning workspace's host.
      const workspaceId = workspace?.id ?? (await getPaseoClient(host.id).workspaces.open(browserRoot!)).id;
      const { url } = await update(input);
      if (!url) return;
      for (let attempt = 0; ; attempt++) {
        try {
          navigation.openBrowser({ url, workspaceId, serverId: host.id });
          return;
        } catch (error) {
          // The new workspace may take a moment to appear in the desktop session.
          if (
            workspace ||
            attempt >= 15 ||
            !(error instanceof Error) ||
            !error.message.includes("Workspace is unavailable")
          )
            throw error;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    },
    onSuccess: () => {
      reset();
      void query.refetch();
    },
    onError: (e) => setError(e.message),
  });
  function reset() {
    setBrowserMenu("");
    setCallback({ id: "", value: "" });
    setProjectsOpen(false);
    setKeyFor("");
    setOpen("");
    setPlaceSearch("");
    setEdit(undefined);
    setKey("");
    setClientSecret("");
    setClientId(undefined);
    setPort("43127");
    setError("");
    setConfirm("");
    setMoreOpen(false);
    setOtherPlaces(false);
  }
  const data = query.data;
  const peers = useHosts()
    .filter((h) => h.status === "online" && h.serverId !== host.id)
    .map((h) => h.serverId);
  const keys = data?.unnamedKeys ?? {};
  const aliases = useQuery({
    queryKey: ["mcp-proxy-names", host.id, peers, keys],
    enabled: peers.length > 0 && Object.keys(keys).length > 0,
    refetchInterval: 30000,
    queryFn: async () => {
      const lists = await Promise.all(
        peers.map(async (id) => {
          try {
            return (await getPaseoClient(id).projects.list()).projects;
          } catch {
            return [];
          }
        }),
      );
      return sharedNames(keys, lists.flat());
    },
  });
  const rows = data?.rows ?? [];
  const term = search.trim().toLowerCase();
  const matches = rows.filter(
    ({ server }) => !term || [server.displayName, server.name].some((value) => value?.toLowerCase().includes(term)),
  );
  // Workspace over project over global, as agents see it.
  const rank = (s: string) => ({ global: 0, project: 1, workspace: 2 })[scopeKind(s)];
  const overridden = (r: Row) => rows.some((p) => p.server.name === r.server.name && rank(p.scope) > rank(r.scope));
  const hidden = (r: Row) => r.scope !== scope && !!scope && (data?.disabled.includes(r.server.name) || overridden(r));
  // A global MCP limited to groups this place isn't in.
  const elsewhere = (r: Row) =>
    !r.scope && !!scope && !!r.server.groups && !r.server.groups.includes(data?.group ?? "");
  const groupTitles = (ids: readonly string[]) =>
    ids.map((id) => {
      const g = data?.groups?.find((g) => g.name === id);
      return g ? groupName(g) : id;
    });
  const c = theme.colors;
  const pad = layout.compact ? 16 : 28;
  const card = { borderWidth: 1, borderColor: c.border, borderRadius: 12, padding: 16, gap: 12 };
  const line = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 } as const;
  const scopeLabel = (value: string): string => {
    const id = workspaceId(value);
    if (id) {
      const w = workspaces.find((w) => w.id === id);
      return data?.workspaces?.[value]?.name || w?.name || "Workspace";
    }
    return (
      aliases.data?.[value] ||
      data?.projectNames?.[value] ||
      (value ? value.split(/[\\/]/).filter(Boolean).slice(-2).join("/") : "Global")
    );
  };
  // Projects and workspaces of this daemon, for the group picker and the place list.
  const places: Place[] = [
    ...(data?.projects ?? []).map((p) => ({ scope: p, name: scopeLabel(p), detail: "Project" })),
    ...workspaces.map((w) => ({
      scope: workspaceScope(w.id),
      name: w.name,
      detail: "Workspace in " + scopeLabel(w.projectRootPath),
    })),
  ];
  // Where an action on this row runs: the chosen place, or the MCP's own scope when the list shows every MCP.
  const here = (r: Row) => (scope ? scope : r.scope);
  const idle = (r: Row) => hidden(r) || elsewhere(r);
  const placeTitle = (value: string) => (value ? scopeLabel(value) : "All MCPs");
  // Who gets an MCP, in the words the Groups tab uses.
  const whoGets = (r: Row) =>
    r.scope ? [r.scope] : r.server.groups?.length ? r.server.groups.map((g) => "group:" + g) : ["everyone"];
  const whoTitle = (who: string) =>
    who === "everyone" ? "Everyone" : who.startsWith("group:") ? groupTitles([who.slice(6)])[0] : scopeLabel(who);
  const addedBy = (r: Row) =>
    scopeKind(r.scope) === "project"
      ? "Added in " + scopeLabel(r.scope) + "'s MCP file"
      : scopeKind(r.scope) === "workspace"
        ? "An agent added it"
        : "Waiting for you to trust it";
  const tools = (r: Row) => r.tools.length + (r.tools.length === 1 ? " tool" : " tools");
  const statusText = (r: Row) => {
    const step = nextStep(r);
    if (idle(r) || r.disabled) return cardStatus(r);
    if (step) return stepText(step, r, addedBy(r));
    return r.status === "Connected" ? "Connected · " + tools(r) : r.status;
  };
  const cardStatus = (r: Row) =>
    hidden(r)
      ? overridden(r)
        ? "Overridden here"
        : "Hidden here"
      : elsewhere(r)
        ? "Only for " + groupTitles(r.server.groups!).join(", ")
        : r.disabled
          ? "Disabled on this daemon"
          : r.status;
  const sortControls = listColumns.map((column: ListColumn) => {
    const active = sort.column === column;
    return (
      <Pressable
        key={column}
        accessibilityRole="button"
        accessibilityLabel={"Sort by " + column}
        accessibilityState={{ selected: active }}
        accessibilityValue={active ? { text: sort.descending ? "Descending" : "Ascending" } : undefined}
        hitSlop={5}
        style={{ paddingHorizontal: 6, paddingVertical: 9 }}
        onPress={() => choose({ sort: { column, descending: active ? !sort.descending : column === "Tools" } })}
      >
        <Text style={{ color: active ? c.accent : c.foregroundMuted, fontWeight: "600", fontSize: 13 }}>
          {column}
          {active ? (sort.descending ? " ↓" : " ↑") : " ↕"}
        </Text>
      </Pressable>
    );
  });
  // Sorts inside each section; the sections themselves stay in order.
  function compareRows(a: Row, b: Row) {
    const byName = (a.server.displayName ?? a.server.name).localeCompare(
      b.server.displayName ?? b.server.name,
      undefined,
      { sensitivity: "base", numeric: true },
    );
    let order = byName;
    switch (sort.column) {
      case "Who gets it":
        order = whoGets(a).map(whoTitle).join().localeCompare(whoGets(b).map(whoTitle).join());
        break;
      case "Status":
        order = statusText(a).localeCompare(statusText(b));
        break;
      case "Tools":
        order = a.tools.length - b.tools.length;
        break;
    }
    return (sort.descending ? -order : order) || byName;
  }
  const label = (title: string, strong = false) => (
    <Text
      selectable
      style={{
        color: strong ? c.foreground : c.foregroundMuted,
        fontSize: strong ? 16 : 13,
        fontWeight: strong ? "600" : "400",
      }}
    >
      {title}
    </Text>
  );
  const button = (title: string, fn: () => void, active = false, danger = false) => (
    <Pressable
      accessibilityRole="button"
      disabled={mutation.isPending}
      onPress={fn}
      style={{
        alignItems: "center",
        paddingVertical: 9,
        paddingHorizontal: 13,
        borderWidth: 1,
        borderRadius: 8,
        borderColor: active ? c.accent : c.border,
        backgroundColor: active ? c.accent : c.surface0,
      }}
    >
      <Text style={{ color: active ? "white" : danger ? c.statusDanger : c.foreground, fontWeight: "600" }}>
        {title}
      </Text>
    </Pressable>
  );
  const field = (title: string, value: string, onChangeText: (v: string) => void, secret = false) => (
    <View style={{ gap: 6 }}>
      {label(title)}
      <TextInput
        accessibilityLabel={title}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={secret}
        value={value}
        onChangeText={onChangeText}
        style={{ borderRadius: 8, borderWidth: 1, borderColor: c.border, color: c.foreground, padding: 10 }}
      />
    </View>
  );
  function editor(row: Row | undefined, at: string, more = false) {
    reset();
    setMoreOpen(more);
    const d: Definition = row?.server ?? {
      name: "",
      target: "",
      transport: "auto",
      args: [],
      auth: "auto",
      header: "Authorization",
      disabledTools: [],
      disabled: false,
    };
    setKeyEnv(d.keyEnv);
    setSecretEnv(d.oauthClient?.secretEnv);
    setChildEnv(d.env ? JSON.stringify(d.env) : "");
    setClientId(d.oauthClient?.id);
    setPort(String(d.oauthClient?.port ?? 43127));
    setArgs(JSON.stringify(d.args));
    setEdit({ row, d, at });
    setTab("servers");
  }
  const d = edit?.d;
  function patch(values: Partial<Definition>) {
    if (edit) setEdit({ ...edit, d: { ...edit.d, ...values } });
  }
  // Who gets a new MCP: every agent, some groups, or one project or workspace (where it is saved).
  function whoGetsIt() {
    if (!edit || !d) return null;
    const isNew = !edit.row;
    const at = edit.at;
    const pick = (place: string) => setEdit({ ...edit, at: place, d: { ...d, groups: undefined } });
    const shortlist = [
      ...new Set([
        ...(scope ? [scope] : []),
        ...workspaces.slice(0, 2).map((w) => workspaceScope(w.id)),
        ...(at ? [at] : []),
      ]),
    ];
    const chip = (title: string, icon: string, selected: boolean, onPress: () => void) => (
      <Pressable
        key={title}
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ selected }}
        onPress={onPress}
        style={{
          ...line,
          gap: 6,
          paddingVertical: 7,
          paddingHorizontal: 12,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: selected ? c.accent : c.border,
          backgroundColor: selected ? c.accent : "transparent",
        }}
      >
        <Icon name={icon} size={14} color={selected ? c.accentForeground : c.foregroundMuted} />
        <Text style={{ color: selected ? c.accentForeground : c.foreground }}>{title}</Text>
      </Pressable>
    );
    // Editing keeps the MCP where it is; only a global MCP's groups change, as before.
    if (!isNew && at) return null;
    return (
      <View style={{ gap: 6 }}>
        {label("Who gets it")}
        <View style={line}>
          {chip("Every agent", "Globe", !at && !d.groups, () => (at ? pick("") : patch({ groups: undefined })))}
          {(data?.groups ?? []).map((g) =>
            chip(groupName(g), "Users", !at && !!d.groups?.includes(g.name), () => {
              const groups = at ? [] : (d.groups ?? []);
              const next = groups.includes(g.name) ? groups.filter((n) => n !== g.name) : [...groups, g.name];
              setEdit({ ...edit, at: "", d: { ...d, groups: next.length ? next : undefined } });
            }),
          )}
          {isNew &&
            shortlist.map((place) => chip(scopeLabel(place), placeIcon(place), at === place, () => pick(place)))}
          {isNew &&
            !otherPlaces &&
            chip("Another project or workspace…", "Plus", false, () => setOtherPlaces(true))}
        </View>
        {isNew && otherPlaces && (
          <View style={line}>
            {places
              .filter((p) => !shortlist.includes(p.scope))
              .map((p) => chip(p.name, placeIcon(p.scope), at === p.scope, () => pick(p.scope)))}
          </View>
        )}
        {label(
          at
            ? "Only agents in " + scopeLabel(at) + "."
            : d.groups
              ? "Only agents whose workspace or project is in " + groupTitles(d.groups).join(" or ") + "."
              : "Every agent on this daemon, in any project.",
        )}
      </View>
    );
  }
  function save() {
    if (!edit?.d) return;
    const address = fromAddress(edit.d, args);
    const d = { ...edit.d, transport: address.transport, target: address.target, auth: address.auth };
    const args_ = address.args;
    if (!(d.displayName ?? d.name).trim()) return setError("Enter a name.");
    if (!d.name) return setError("Include at least one letter from A to Z or a digit to generate an ID.");
    if (!edit?.row?.id && rows.some((r) => r.scope === edit?.at && r.server.name === d.name))
      return setError("An MCP with ID " + d.name + " already exists here. Choose a different display name.");
    // Every check below is about a field under More options, so it opens to show the one to fix.
    setMoreOpen(true);
    if (
      d.auth === "key" &&
      keyEnv === undefined &&
      !key &&
      (!edit?.row?.id ||
        edit.row.status === "Key required" ||
        edit.row.status === "API key required" ||
        edit.row.status === "Authentication required" ||
        edit.row.status === "Sign in required")
    )
      return setError("Enter an API key.");
    const manual = d.auth === "oauth" && clientId !== undefined;
    if (manual && (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535))
      return setError("Enter a callback port from 1024 to 65535.");
    let env;
    if (d.transport === "stdio" && childEnv.trim()) {
      try {
        env = JSON.parse(childEnv);
      } catch {
        return setError("Enter environment variables as a JSON object.");
      }
    }
    const keyRef = d.auth === "key" ? keyEnv : undefined;
    let parsed;
    try {
      parsed = definition.safeParse({
        ...d,
        keyEnv: keyRef,
        env,
        // Keep fields the editor doesn't show, such as scopes.
        oauthClient: manual ? { ...d.oauthClient, id: clientId, port: Number(port), secretEnv } : undefined,
        args: d.transport === "stdio" ? JSON.parse(args_) : [],
      });
    } catch {
      return setError("Enter arguments as a JSON array of strings.");
    }
    if (!parsed.success) return setError(parsed.error.issues[0].message);
    mutation.mutate({
      scope: edit?.at ?? scope,
      action: "save",
      name: d.name,
      id: edit?.row?.id || undefined,
      server: parsed.data,
      key: d.auth === "key" && keyRef === undefined ? key : undefined,
      clientSecret:
        manual && secretEnv === undefined
          ? clientSecret === null
            ? null
            : clientSecret.trim() || undefined
          : undefined,
    });
  }
  // Which group this project or workspace is in, changed in place.
  function placeGroup() {
    const id = workspaceId(scope);
    const explicit = data?.groups?.find((g) => (id ? g.workspaces.includes(id) : g.projects.includes(scope)));
    const inherited = !explicit && data?.group ? data.groups.find((g) => g.name === data.group) : undefined;
    const choose = (name: string | null) =>
      mutation.mutate({ action: "setGroup", scope, name: name ?? explicit?.name ?? "none", group: name });
    return (
      <View style={{ ...line, gap: 6 }}>
        {label("Group")}
        {[undefined, ...(data?.groups ?? [])].map((g) => {
          const selected = g ? explicit?.name === g.name : !explicit;
          const title = g ? groupName(g) : inherited ? "Same as project · " + groupName(inherited) : "None";
          return (
            <Pressable
              key={g?.name ?? ""}
              accessibilityRole="button"
              accessibilityLabel={"Group: " + title}
              accessibilityState={{ selected }}
              disabled={mutation.isPending || selected}
              onPress={() => choose(g?.name ?? null)}
              style={{
                ...line,
                gap: 5,
                paddingVertical: 5,
                paddingHorizontal: 11,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: selected ? c.accent : c.border,
                backgroundColor: selected ? c.accent : "transparent",
              }}
            >
              {g && <Icon name="Users" size={13} color={selected ? c.accentForeground : c.foregroundMuted} />}
              <Text style={{ fontSize: 13, color: selected ? c.accentForeground : c.foreground }}>{title}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  }
  // The Sign in button with its browser choice, unchanged; shown on the row when signing in is the next step.
  function signInControl(r: Row) {
    const s = r.server;
    const menu = browserMenu === r.id;
    const login = (browser: "default" | "paseo") => {
      setBrowserMenu("");
      // Signs in where the MCP is defined: an inherited MCP signs in at its own scope.
      mutation.mutate({ scope: r.scope, action: "login", id: r.id, name: s.name, browser });
    };
    // Any row whose status needs a sign-in offers it, its own or inherited.
    const signIn = r.trusted && !r.disabled && offersSignIn(r) && (
      <View style={{ zIndex: 5 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sign in"
          accessibilityState={{ expanded: menu }}
          disabled={mutation.isPending}
          onPress={() => setBrowserMenu(menu ? "" : r.id)}
          style={{ ...line, backgroundColor: c.accent, borderRadius: 8, paddingVertical: 10, paddingHorizontal: 14 }}
        >
          <Text style={{ color: c.accentForeground, fontWeight: "600" }}>Sign in</Text>
          <Icon name={menu ? "ChevronUp" : "ChevronDown"} size={15} color={c.accentForeground} />
        </Pressable>
        {menu && (
          <View
            style={{
              position: "absolute",
              top: "100%",
              left: 0,
              marginTop: 5,
              width: 232,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: c.surface0,
              padding: 5,
              elevation: 6,
            }}
          >
            {(["default", "paseo"] as const).map((browser) => {
              const unavailable = browser === "paseo" && !canBrowse;
              return (
                <Pressable
                  key={browser}
                  accessibilityRole="button"
                  accessibilityLabel={browser === "default" ? "Default web browser" : "Paseo web browser"}
                  disabled={unavailable}
                  onPress={() => login(browser)}
                  style={({ pressed }) => ({
                    ...line,
                    padding: 11,
                    borderRadius: 6,
                    backgroundColor: pressed ? c.border : "transparent",
                  })}
                >
                  <Icon name={browser === "default" ? "ExternalLink" : "Globe"} color={c.foregroundMuted} size={16} />
                  <Text style={{ color: unavailable ? c.foregroundMuted : c.foreground }}>
                    {browser === "default" ? "Default web browser" : "Paseo web browser"}
                  </Text>
                </Pressable>
              );
            })}
            {!canBrowse && label("Paseo requires the desktop app and a project on this daemon.")}
          </View>
        )}
      </View>
    );
    return signIn;
  }
  function finishBlock(r: Row) {
    const s = r.server;
    const finish = r.status === "Signing in" && (
      <>
        {label(
          "If the browser cannot reach the daemon, paste the full callback URL from its address bar here within ten minutes.",
        )}
        {/* Unmasked so a wrong paste can be seen: the code is single use and useless without this sign-in's PKCE verifier. */}
        {field("Callback URL", callback.id === r.id ? callback.value : "", (value) => setCallback({ id: r.id, value }))}
        {button("Finish sign-in", () =>
          mutation.mutate({
            scope: r.scope,
            id: r.id,
            name: s.name,
            action: "finishLogin",
            callback: callback.id === r.id ? callback.value : "",
          }),
        )}
      </>
    );
    return finish;
  }
  function rowView(r: Row, first: boolean) {
    const s = r.server;
    const k = r.id + "\n" + r.scope;
    const at = here(r);
    const local = r.scope === at;
    const step = idle(r) ? undefined : nextStep(r);
    const opened = !compact || open === k;
    const title = s.displayName ?? s.name;
    const narrow = layout.compact;
    const action = (
      action: "trust" | "disconnect" | "connect" | "login" | "remove" | "hide" | "restore" | "disable" | "enable",
    ) => mutation.mutate({ scope: at, action, id: r.id, name: s.name });
    const tone =
      idle(r) || r.disabled || r.status === "Disconnected"
        ? c.foregroundMuted
        : step
          ? step === "address" || r.signInFailure
            ? c.statusDanger
            : c.statusWarning
          : r.status === "Connected"
            ? c.statusSuccess
            : c.foregroundMuted;
    const status = (
      <Text selectable style={{ color: tone, fontSize: 13 }} numberOfLines={narrow ? 3 : 2}>
        {statusText(r)}
      </Text>
    );
    const who = (
      <View style={{ ...line, gap: 6 }}>
        {whoGets(r).map((w) => {
          // A project or workspace name shows what agents there get.
          const place = !w.startsWith("group:") && w !== "everyone" && w !== scope;
          return (
            <Pressable
              key={w}
              accessibilityRole="button"
              accessibilityLabel={"Show what " + whoTitle(w) + " gets"}
              disabled={!place}
              onPress={() => {
                reset();
                setScope(w);
              }}
              style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, backgroundColor: c.surface1 }}
            >
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>
                {whoTitle(w)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
    const toggle = () => {
      // Opening another row leaves a key being typed alone.
      if (keyFor === k) setKeyFor("");
      setOpen(open === k ? "" : k);
    };
    const rowButton =
      step === "signIn" ? (
        signInControl(r)
      ) : step ? (
        <View>
          {button(
            stepLabel[step],
            () => {
              if (step === "key") return setKeyFor(keyFor === k ? "" : k);
              if (step === "address") return editor(r, at);
              // Review and Finish sign-in open the row, where the definition or the callback paste is.
              setOpen(k);
            },
            true,
          )}
        </View>
      ) : null;
    const facts: [string, string][] = [
      ["Address", s.transport === "stdio" ? "Runs " + [s.target, ...s.args].join(" ") + " on this computer" : s.target],
      ["Transport", { auto: "Auto", http: "Streamable HTTP", sse: "Legacy SSE", stdio: "Local stdio" }[s.transport]],
      [
        "Signs in",
        { oauth: "With a browser sign-in", key: "With an API key", none: "No sign-in", auto: "Asks when it needs to" }[
          s.auth
        ],
      ],
      ["Tools", tools(r)],
      [
        "Recent",
        recent(data?.activity ?? [], s.name, (part) => part === (r.scope || "Global")).join("\n") || "Nothing yet",
      ],
    ];
    return (
      <View
        key={k}
        style={[{ borderTopWidth: first ? 0 : 1, borderColor: c.border }, browserMenu === r.id && { zIndex: 10 }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={(opened ? "Close " : "Open ") + title}
          accessibilityState={{ expanded: opened }}
          disabled={!compact}
          onPress={toggle}
          style={{ paddingHorizontal: 16, paddingVertical: 12 }}
        >
          {narrow ? (
            <View style={{ ...line, flexWrap: "nowrap" }}>
              <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
                <View style={line}>
                  <Text style={{ color: c.foreground, fontWeight: "600", fontSize: 15 }}>{title}</Text>
                  {who}
                </View>
                {status}
              </View>
              {rowButton}
            </View>
          ) : (
            <View style={{ ...line, flexWrap: "nowrap", gap: 14 }}>
              <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: 15, width: 190 }}>
                {title}
              </Text>
              <View style={{ width: 200 }}>{who}</View>
              <View style={{ flex: 1, minWidth: 0 }}>{status}</View>
              {rowButton}
              {compact && <Icon name={opened ? "ChevronUp" : "ChevronDown"} size={16} color={c.foregroundMuted} />}
            </View>
          )}
        </Pressable>
        {keyFor === k && (
          <View style={{ ...line, flexWrap: "nowrap", paddingHorizontal: 16, paddingBottom: 12 }}>
            <TextInput
              accessibilityLabel={"API key for " + title}
              placeholder={"API key for " + title}
              placeholderTextColor={c.foregroundMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={key}
              onChangeText={setKey}
              style={{
                flex: 1,
                minWidth: 0,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c.border,
                color: c.foreground,
                padding: 9,
              }}
            />
            {button(
              "Save key",
              () =>
                mutation.mutate({
                  scope: r.scope,
                  action: "save",
                  name: s.name,
                  id: r.id,
                  server: { ...s, auth: "key" },
                  key: key.trim(),
                }),
              true,
            )}
          </View>
        )}
        {opened && (
          <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10, marginLeft: narrow ? 0 : 204 }}>
            {r.trusted &&
              facts.map(([name, value]) => (
                <View key={name} style={{ flexDirection: "row", gap: 12 }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 13, width: 76 }}>{name}</Text>
                  <Text selectable style={{ color: c.foreground, fontSize: 13, flex: 1 }}>
                    {value}
                  </Text>
                </View>
              ))}
            {!r.trusted && (
              <>
                <DefinitionDetails d={s} colors={c} />
                {label(
                  scopeKind(r.scope) === "project"
                    ? "Trust lets it use the daemon variables it reads. Check them and the project MCP Proxy .env first."
                    : "Trust lets it use the daemon variables it reads.",
                )}
                <View style={line}>{button("Trust this definition", () => action("trust"), true)}</View>
              </>
            )}
            {local && r.trusted && (
              <View style={{ ...line, justifyContent: "space-between" }}>
                <View style={line}>
                  {r.disabled ? (
                    button("Enable", () => action("enable"), true)
                  ) : r.status === "Disconnected" ? (
                    button("Reconnect", () => action("connect"), true)
                  ) : (
                    <>
                      {step === "finish" && signInControl(r)}
                      {((s.auth === "auto" &&
                        ["API key required", "Authentication required", "Sign in required"].includes(r.status)) ||
                        (s.auth === "key" && r.status === "Key required")) &&
                        button("Enter API key", () => editor({ ...r, server: { ...s, auth: "key" } }, at, true))}
                      {button("Reconnect", () => action("connect"))}
                      {(r.status === "Connected" || r.status.includes("retrying")) &&
                        button("Disconnect", () => action("disconnect"), false, true)}
                    </>
                  )}
                </View>
                <View style={line}>
                  {button("Edit", () => editor(r, at))}
                  {confirm === r.id
                    ? button("Cancel", () => setConfirm(""))
                    : !r.disabled && button("Disable on this daemon", () => action("disable"))}
                  {button(
                    confirm === r.id ? "Confirm removal" : "Remove",
                    () => (confirm === r.id ? action("remove") : setConfirm(r.id)),
                    false,
                    true,
                  )}
                </View>
              </View>
            )}
            {!local && !overridden(r) && (
              <View style={line}>
                {step === "finish" && signInControl(r)}
                {button(hidden(r) ? "Restore" : "Hide for " + scopeKind(scope), () =>
                  action(hidden(r) ? "restore" : "hide"),
                )}
                {button("Override", () => editor({ ...r, id: "", scope }, scope))}
              </View>
            )}
            {(local || !overridden(r)) && finishBlock(r)}
          </View>
        )}
      </View>
    );
  }
  const shown = matches;
  const bySection = (name: Section) => shown.filter((r) => section(r, idle(r)) === name).sort(compareRows);
  const needs = bySection("needs");
  const working = bySection("working");
  const off = bySection("off");
  const fileErrors = data?.errors ?? [];
  const box = (children: ReactNode) => (
    <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 12, backgroundColor: c.surface0 }}>
      {children}
    </View>
  );
  const heading = (title: string, count: number) => (
    <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600", letterSpacing: 0.6, marginTop: 8 }}>
      {title.toUpperCase() + "  ·  " + count}
    </Text>
  );
  const counts = data
    ? [
        working.length + " working",
        needs.length + fileErrors.length ? needs.length + fileErrors.length + " need you" : "",
      ].filter(Boolean)
    : [];
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          paddingHorizontal: pad,
          paddingTop: pad,
          gap: 14,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              backgroundColor: "#2F68EE",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon icon={{ svg: mcpIcon }} size={26} color="#FFFFFF" />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ color: c.foreground, fontSize: layout.compact ? 20 : 24, fontWeight: "700" }}>
                MCP Proxy
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Add MCP"
                disabled={mutation.isPending}
                onPress={() => editor(undefined, scope)}
                style={{
                  ...line,
                  borderRadius: 18,
                  backgroundColor: c.accent,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                }}
              >
                <Icon name="Plus" size={15} color={c.accentForeground} />
                <Text style={{ color: c.accentForeground, fontWeight: "600" }}>Add MCP</Text>
              </Pressable>
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              {counts.length
                ? counts.join("  ·  ")
                : "Connect MCPs once and share their tools across agents and projects."}
            </Text>
          </View>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 4 }}>
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <Pressable
                key={t.id}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={t.label}
                onPress={() => {
                  reset();
                  setTab(t.id);
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 7,
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderBottomWidth: 2,
                  borderBottomColor: active ? theme.colors.accent : "transparent",
                }}
              >
                <Icon name={t.icon} size={15} color={active ? theme.colors.accent : theme.colors.foregroundMuted} />
                <Text
                  style={{
                    color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                    fontSize: 14,
                    fontWeight: "600",
                  }}
                >
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <ScrollView
        key={tab}
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: pad,
          paddingBottom: browserMenu ? 180 : pad * 2,
          maxWidth: 1100,
          width: "100%",
          alignSelf: "center",
        }}
      >
        <View style={{ gap: 14 }}>
          {tab === "servers" && !edit && (
            <View style={{ ...line, justifyContent: "space-between", zIndex: 20 }}>
              <View style={{ zIndex: 20 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={"Choose a project or workspace, " + placeTitle(scope)}
                  accessibilityState={{ expanded: projectsOpen }}
                  disabled={mutation.isPending}
                  onPress={() => setProjectsOpen((open) => !open)}
                  style={{
                    ...line,
                    flexWrap: "nowrap",
                    maxWidth: 260,
                    borderRadius: 18,
                    borderWidth: 1,
                    borderColor: scope ? c.accent : c.border,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                  }}
                >
                  <Icon
                    name={scope ? placeIcon(scope) : "Layers"}
                    size={15}
                    color={scope ? c.accent : c.foregroundMuted}
                  />
                  <Text numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 1, color: c.foreground }}>
                    {placeTitle(scope)}
                  </Text>
                  <Icon name={projectsOpen ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
                </Pressable>
                {projectsOpen && (
                  <View style={{ position: "absolute", top: "100%", left: 0, marginTop: 6, zIndex: 20 }}>
                    <View
                      style={{
                        alignSelf: "flex-start",
                        width: 340,
                        backgroundColor: c.surface0,
                        flexShrink: 1,
                        elevation: 6,
                        shadowColor: "#000",
                        shadowOpacity: 0.22,
                        shadowRadius: 12,
                        shadowOffset: { width: 0, height: 5 },
                        maxWidth: "100%",
                        borderWidth: 1,
                        borderColor: c.border,
                        borderRadius: 12,
                        padding: 4,
                      }}
                    >
                      <View style={{ padding: 6 }}>
                        <TextInput
                          accessibilityLabel="Search projects and workspaces"
                          placeholder="Search projects and workspaces"
                          placeholderTextColor={c.foregroundMuted}
                          autoCapitalize="none"
                          autoCorrect={false}
                          value={placeSearch}
                          onChangeText={setPlaceSearch}
                          style={{
                            height: 34,
                            paddingHorizontal: 10,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: c.border,
                            color: c.foreground,
                            fontSize: 14,
                          }}
                        />
                      </View>
                      <ScrollView style={{ maxHeight: layout.compact ? 220 : 340 }}>
                        {[
                          ...new Set([
                            "",
                            scope,
                            ...(data?.projects ?? []),
                            // Workspaces with their own MCPs or group first; the search reaches every workspace.
                            ...Object.keys(data?.workspaces ?? {}),
                            ...(placeSearch.trim() ? places.map((p) => p.scope) : []),
                          ]),
                        ]
                          .filter((value) => {
                            const term = placeSearch.trim().toLowerCase();
                            return !term || placeTitle(value).toLowerCase().includes(term);
                          })
                          .slice(0, 60)
                          .map((value) => {
                            const selected = value === scope;
                            const g =
                              value &&
                              data?.groups?.find((g) =>
                                workspaceId(value)
                                  ? g.workspaces.includes(workspaceId(value)!)
                                  : g.projects.includes(value),
                              );
                            return (
                              <Pressable
                                key={value || "global"}
                                accessibilityRole="button"
                                accessibilityLabel={placeTitle(value)}
                                accessibilityState={{ selected }}
                                onPress={() => {
                                  setProjectsOpen(false);
                                  if (!selected) {
                                    reset();
                                    setScope(value);
                                    setSearch("");
                                  }
                                }}
                                style={({ pressed }) => ({
                                  ...line,
                                  flexWrap: "nowrap",
                                  paddingHorizontal: 12,
                                  paddingVertical: 11,
                                  borderRadius: 8,
                                  backgroundColor: pressed ? c.border : "transparent",
                                })}
                              >
                                <Icon
                                  name={placeIcon(value)}
                                  color={selected ? c.accent : c.foregroundMuted}
                                  size={16}
                                />
                                <View style={{ flex: 1, minWidth: 0 }}>
                                  <Text
                                    numberOfLines={1}
                                    style={{
                                      color: selected ? c.accent : c.foreground,
                                      fontWeight: selected ? "600" : "400",
                                    }}
                                  >
                                    {placeTitle(value)}
                                  </Text>
                                  {!!value && (
                                    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>
                                      {(workspaceId(value)
                                        ? "Workspace in " +
                                          scopeLabel(
                                            data?.workspaces?.[value]?.project ??
                                              workspaces.find((w) => w.id === workspaceId(value))?.projectRootPath ??
                                              "",
                                          )
                                        : "Project") + (g ? " · " + groupName(g) : "")}
                                    </Text>
                                  )}
                                </View>
                                {selected && <Icon name="Check" color={c.accent} size={16} />}
                              </Pressable>
                            );
                          })}
                        {query.isPending && label("Loading projects…")}
                      </ScrollView>
                    </View>
                  </View>
                )}
              </View>
              <View style={line}>{sortControls}</View>
              <View
                style={{
                  ...line,
                  flexWrap: "nowrap",
                  flexGrow: 1,
                  flexBasis: 210,
                  marginHorizontal: 4,
                  paddingHorizontal: 12,
                  borderRadius: 20,
                  borderWidth: 1,
                  borderColor: c.border,
                }}
              >
                <Icon name="Search" size={16} color={c.foregroundMuted} />
                <TextInput
                  accessibilityLabel="Search MCPs"
                  placeholder="Search MCPs…"
                  placeholderTextColor={c.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={search}
                  onChangeText={setSearch}
                  style={{ flex: 1, minWidth: 0, height: 36, color: c.foreground, fontSize: 14 }}
                />
                {search.length > 0 && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Clear search"
                    hitSlop={8}
                    onPress={() => setSearch("")}
                  >
                    <Icon name="X" size={16} color={c.foregroundMuted} />
                  </Pressable>
                )}
              </View>
              <View
                style={{
                  marginLeft: "auto",
                  flexDirection: "row",
                  padding: 3,
                  borderWidth: 1,
                  borderColor: c.border,
                  borderRadius: 20,
                  backgroundColor: c.surface0,
                }}
              >
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    top: 3,
                    left: 3,
                    width: 40,
                    height: 30,
                    borderRadius: 15,
                    backgroundColor: c.accent,
                    transform: [{ translateX: compact ? 40 : 0 }],
                    ...(Platform.OS === "web" && {
                      transitionProperty: "transform",
                      transitionDuration: "160ms",
                    }),
                  }}
                />
                {(["Normal", "Compact"] as const).map((mode) => {
                  const dense = mode === "Compact";
                  const selected = compact === dense;
                  return (
                    <Pressable
                      key={mode}
                      accessibilityRole="button"
                      accessibilityLabel={mode + " view"}
                      accessibilityState={{ selected }}
                      onPress={() => choose({ compact: dense })}
                      style={{ width: 40, height: 30, alignItems: "center", justifyContent: "center" }}
                    >
                      <Icon
                        icon={{ svg: dense ? compactViewIcon : normalViewIcon }}
                        size={17}
                        color={selected ? c.accentForeground : c.foregroundMuted}
                      />
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
          {[error, query.error?.message].map((e, i) =>
            e ? (
              <Text key={i} style={{ color: c.statusDanger }}>
                {e}
              </Text>
            ) : null,
          )}
          {tab === "servers" && !edit && !!scope && data && (
            <View style={{ ...card, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
              <Icon name={placeIcon(scope)} size={17} color={c.foregroundMuted} />
              <View style={{ flex: 1, minWidth: 200, gap: 8 }}>
                {label("What agents in " + placeTitle(scope) + " get", true)}
                {placeGroup()}
              </View>
              {button("Show all", () => {
                reset();
                setScope("");
              })}
            </View>
          )}
          {tab === "servers" && !edit && !data && label("Loading MCPs…")}
          {tab === "servers" && !edit && data && !rows.length && !fileErrors.length && label("No MCPs configured.")}
          {tab === "servers" && !edit && data && term && !matches.length && label("No matching MCPs.")}
          {tab === "servers" && !edit && data && (needs.length > 0 || fileErrors.length > 0) && (
            <>
              {heading("Needs you", needs.length + fileErrors.length)}
              {box(
                <>
                  {needs.map((r, i) => rowView(r, i === 0))}
                  {fileErrors.map((e, i) => (
                    <View
                      key={e}
                      style={{
                        ...line,
                        flexWrap: "nowrap",
                        gap: 10,
                        paddingHorizontal: 16,
                        paddingVertical: 13,
                        borderTopWidth: needs.length || i ? 1 : 0,
                        borderColor: c.border,
                      }}
                    >
                      <Icon name="FileWarning" size={16} color={c.statusDanger} />
                      <Text selectable style={{ color: c.foreground, fontSize: 13, flex: 1 }}>
                        {e}
                      </Text>
                    </View>
                  ))}
                </>,
              )}
            </>
          )}
          {tab === "servers" && !edit && data && working.length > 0 && (
            <>
              {heading("Working", working.length)}
              {box(working.map((r, i) => rowView(r, i === 0)))}
            </>
          )}
          {tab === "servers" && !edit && data && off.length > 0 && (
            <>
              {heading(scope ? "Not used here" : "Turned off", off.length)}
              {box(off.map((r, i) => rowView(r, i === 0)))}
            </>
          )}
          {tab === "servers" && edit && d && (
            <View style={card}>
              {label(edit.row?.id ? "Edit MCP" : "Add MCP", true)}
              {!edit.row && label('Or ask any agent: "add the calendar MCP for this workspace".')}
              {field("Name", d.displayName ?? d.name, (displayName) =>
                patch({ displayName, name: edit.row ? d.name : mcpId(displayName) }),
              )}
              {label("ID · " + (d.name || "Made from the name"))}
              {field("Address", d.target, (target) => patch({ target }))}
              {label(
                !d.target.trim()
                  ? "A link to the MCP, or a command that runs it on this computer."
                  : d.transport === "stdio" || !isLink(d.target)
                    ? "Runs on this computer: " + d.target.trim()
                    : "Connects to this link.",
              )}
              {whoGetsIt()}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="More options"
                accessibilityState={{ expanded: moreOpen }}
                onPress={() => setMoreOpen(!moreOpen)}
                style={{ ...line, paddingVertical: 4 }}
              >
                <Icon name={moreOpen ? "ChevronDown" : "ChevronRight"} size={15} color={c.foregroundMuted} />
                <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>
                  More options: transport, arguments, sign-in method, agent instructions
                </Text>
              </Pressable>
              {moreOpen && (
                <>
                  {label("Transport")}
                  <View style={line}>
                    {(["auto", "http", "sse", "stdio"] as const).map((transport) => (
                      <View key={transport}>
                        {button(
                          { auto: "Auto", http: "Streamable HTTP", sse: "Legacy SSE", stdio: "Local stdio" }[transport],
                          () => {
                            if (transport === d.transport) return;
                            if (transport !== "stdio" && d.transport !== "stdio") return patch({ transport });
                            setKeyEnv(undefined);
                            setSecretEnv(undefined);
                            setChildEnv("");
                            setKey("");
                            setClientSecret("");
                            setClientId(undefined);
                            setPort("43127");
                            patch({ transport, target: "", auth: transport === "stdio" ? "none" : "auto" });
                          },
                          d.transport === transport,
                        )}
                      </View>
                    ))}
                  </View>
                  {d.transport === "auto" && label("Try Streamable HTTP first, then legacy SSE at the same URL.")}
                  {d.transport === "stdio" && field("Arguments · JSON array", args, setArgs)}
                  {d.transport === "stdio" && field("Child environment · optional JSON object", childEnv, setChildEnv)}
                  {label(
                    d.transport === "stdio"
                      ? 'Use ${NAME} in commands, arguments or environment values. Example: {"TOKEN":"${MCP_TOKEN}"}'
                      : "Use ${NAME} in URLs or OAuth client IDs. Keep credentials out of URLs.",
                  )}
                  {label("Variables resolve on the daemon, then in the project and global MCP Proxy .env files.")}
                  <View style={{ gap: 6 }}>
                    <View style={{ ...line, justifyContent: "space-between" }}>
                      {label("Agent instructions · optional")}
                      {label((d.instructions?.length ?? 0) + " / " + instructionLimit)}
                    </View>
                    <TextInput
                      accessibilityLabel="Agent instructions"
                      multiline
                      maxLength={instructionLimit}
                      placeholder="Explain when agents should use this MCP."
                      placeholderTextColor={c.foregroundMuted}
                      value={d.instructions ?? ""}
                      onChangeText={(value) => patch({ instructions: value || undefined })}
                      style={{
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: c.border,
                        color: c.foreground,
                        padding: 10,
                        minHeight: 84,
                        textAlignVertical: "top",
                      }}
                    />
                    {label("Shared with agents when a session opens. Keep secrets out of this field.")}
                  </View>
                  {label("Authentication")}
                  <View style={line}>
                    {d.transport !== "stdio" && button("Auto", () => patch({ auth: "auto" }), d.auth === "auto")}
                    {button("None", () => patch({ auth: "none" }), d.auth === "none")}
                    {button("API key", () => patch({ auth: "key" }), d.auth === "key")}
                    {d.transport !== "stdio" &&
                      button("Browser OAuth", () => patch({ auth: "oauth" }), d.auth === "oauth")}
                  </View>
                  {d.auth === "auto" &&
                    label("Try without credentials first. If required, sign in or enter an API key after saving.")}
                  {d.auth === "key" && (
                    <>
                      {field(
                        d.transport === "stdio" ? "Child variable name" : "Header · Authorization uses Bearer",
                        d.header,
                        (header) => patch({ header }),
                      )}
                      <View style={line}>
                        {button("Stored key", () => setKeyEnv(undefined), keyEnv === undefined)}
                        {button(
                          "Environment variable",
                          () => {
                            setKey("");
                            setKeyEnv(keyEnv ?? "");
                          },
                          keyEnv !== undefined,
                        )}
                      </View>
                      {keyEnv !== undefined
                        ? field("API key variable name", keyEnv, setKeyEnv)
                        : field("API key · leave blank to keep an existing key for this endpoint", key, setKey, true)}
                    </>
                  )}
                  {d.auth === "oauth" && (
                    <>
                      <View style={line}>
                        {button(
                          "Automatic registration",
                          () => {
                            setClientId(undefined);
                            setClientSecret("");
                          },
                          clientId === undefined,
                        )}
                        {button("Manual client", () => setClientId(clientId ?? ""), clientId !== undefined)}
                      </View>
                      {clientId !== undefined && (
                        <>
                          {field("Client ID", clientId, setClientId)}
                          <View style={line}>
                            {button("Stored secret", () => setSecretEnv(undefined), secretEnv === undefined)}
                            {button(
                              "Environment variable",
                              () => {
                                setClientSecret("");
                                setSecretEnv(secretEnv ?? "");
                              },
                              secretEnv !== undefined,
                            )}
                          </View>
                          {secretEnv !== undefined
                            ? field("Client secret variable name", secretEnv, setSecretEnv)
                            : field(
                                "Client secret · optional, stored only on this daemon",
                                clientSecret ?? "",
                                setClientSecret,
                                true,
                              )}
                          {secretEnv === undefined &&
                            edit.row?.id &&
                            edit.row.scope === edit.at &&
                            edit.row.server.oauthClient && (
                              <View style={line}>
                                {label(
                                  clientSecret === null
                                    ? "Saved secret will be cleared on save."
                                    : "Leave blank to keep the secret for the same client and endpoint.",
                                )}
                                {button(clientSecret === null ? "Undo" : "Clear saved secret", () =>
                                  setClientSecret(clientSecret === null ? "" : null),
                                )}
                              </View>
                            )}
                          {!data?.callback && field("Callback port", port, setPort)}
                          {label("Register this redirect URL with your provider")}
                          {label(d.oauthClient?.redirectUri ?? data?.callback ?? callbackUrl(Number(port)), true)}
                        </>
                      )}
                      {label("Save, then choose a browser from Sign in.")}
                    </>
                  )}
                </>
              )}
              {!!edit.at && label("Saving trusts this definition. Keep secrets out of the URL and arguments.")}
              <View
                style={{
                  ...line,
                  justifyContent: "flex-end",
                  marginTop: 6,
                  paddingTop: 16,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  disabled={mutation.isPending}
                  onPress={reset}
                  style={{ paddingVertical: 11, paddingHorizontal: 14 }}
                >
                  <Text style={{ color: c.foregroundMuted, fontWeight: "600" }}>Cancel</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={mutation.isPending}
                  onPress={save}
                  style={{
                    ...line,
                    justifyContent: "center",
                    paddingVertical: 11,
                    paddingHorizontal: 20,
                    borderRadius: 8,
                    backgroundColor: c.accent,
                    opacity: mutation.isPending ? 0.6 : 1,
                  }}
                >
                  <Icon name="Check" size={16} color="white" />
                  <Text style={{ color: "white", fontWeight: "700" }}>{edit.at ? "Save and trust" : "Save"}</Text>
                </Pressable>
              </View>
            </View>
          )}
          {tab === "groups" && (
            <GroupsTab
              theme={theme}
              data={data}
              places={places}
              label={scopeLabel}
              busy={mutation.isPending}
              act={(input) => mutation.mutate(input)}
              open={(value) => {
                reset();
                setScope(value);
                setSearch("");
                setTab("servers");
              }}
            />
          )}
          {tab === "activity" &&
            (data?.activity.length
              ? data.activity.map((a, i) => (
                  <View key={i} style={card}>
                    {label(
                      a
                        .split(" · ")
                        .map((part, j) => (j === 1 && part !== "Global" ? scopeLabel(part) : part))
                        .join(" · "),
                    )}
                  </View>
                ))
              : label("No recent activity."))}
        </View>
      </ScrollView>
    </View>
  );
}

export function sharedNames(
  keys: Record<string, string>,
  projects: readonly { projectKey?: string; projectCustomName?: string | null }[],
) {
  const result: Record<string, string> = {};
  for (const [path, key] of Object.entries(keys)) {
    const names = new Set(
      projects
        .filter((p) => p.projectKey === key)
        .map((p) => p.projectCustomName)
        .filter((n): n is string => !!n),
    );
    if (names.size === 1) result[path] = [...names][0];
  }
  return result;
}
