import type { PluginClientContext } from "@getpaseo/plugin/client";
import { McpProxyScreen, McpProxySidebarItem, SCREEN_ID } from "./client/screen";
import { mcpIcon } from "./client/icons";
import { SignInCard } from "./client/sign-in-card";
import { GroupCard, KeyCard, TrustCard } from "./client/request-cards";
import { groupCard, keyCard, signInCard, trustCard } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  const screen = client.addScreen({ id: SCREEN_ID, title: "MCP Proxy", Component: McpProxyScreen });
  const sidebar = client.addSidebarHeaderItem({ id: "mcp-proxy", title: "MCP Proxy", Component: McpProxySidebarItem });
  const command = client.addCommandCenterItem({
    id: "open-mcp-proxy",
    title: "Open MCP Proxy",
    icon: { svg: mcpIcon },
    keywords: ["mcp", "proxy", "server", "tools", "oauth"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: SCREEN_ID });
    },
  });
  // Older apps have no timeline renderers; agents still get the link in the tool result.
  const card = client.addTimelineRenderer?.({ ...signInCard, Component: SignInCard });
  const trust = client.addTimelineRenderer?.({ ...trustCard, Component: TrustCard });
  const joinGroup = client.addTimelineRenderer?.({ ...groupCard, Component: GroupCard });
  const askKey = client.addTimelineRenderer?.({ ...keyCard, Component: KeyCard });
  return () => {
    askKey?.();
    joinGroup?.();
    trust?.();
    card?.();
    command();
    sidebar();
    screen();
  };
}
