// `api`: the API client (DOC-30). An API is a profile with a link to its OpenAPI document (a
// Swagger UI page or the spec), its environments and their credentials; the server keeps one copy
// of the spec everyone who sees the API reads, keeps each person's own requests and settings, and
// sends every request. The rail has a group of its own, APIs, with the send arrow (OQ 41).
// Tabs: the API's page (`api.overview`) and a request (`api.request`, a saved one or a new one
// filled from its endpoint).
import { Icon } from "@/components/ui/icon";
import { i18n } from "@/i18n/i18n";
import { Send } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ToolModule } from "../types";
import { ChangesTab } from "./ChangesTab";
import { ConnectionForm } from "./ConnectionForm";
import { FolderTab } from "./FolderTab";
import { HistoryTab } from "./HistoryTab";
import { OverviewTab } from "./OverviewTab";
import { profile, unencrypted } from "./profile";
import { RequestTab } from "./RequestTab";
import { apiTreeData, connOf, noticeOf, release } from "./state";
import { apiTree, lineageOf, node } from "./tree";

const k = (key: (t: typeof i18n.t) => string) => key(i18n.t);
const requestTitle = (params: Record<string, unknown>) => (typeof params["name"] === "string" ? params["name"] : k((t) => t(($) => $.request.untitled, { ns: "api" })));

export const apiTool: ToolModule = {
  id: "api",
  get label() {
    return i18n.t(($) => $.tool.label, { ns: "api" });
  },
  icon: Send,
  category: "APIs",
  order: 90,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "api" });
  },
  profile,
  ConnectionForm,
  formShowsTest: true,
  async deleteNote(client, record) {
    // Only the API's editors may count (OQ 51); anyone else sees the rule without a number.
    const t = i18n.t;
    try {
      const { people } = await client.api.people({ profileId: record.id });
      return t(($) => $.deleteNote, { ns: "api", count: people });
    } catch {
      return t(($) => $.deleteRule, { ns: "api" });
    }
  },
  sidebarTree: ({ profile: p, connId }) => apiTree(p, connId),
  sidebarData: apiTreeData,
  nodeOfTab: ({ kind, params }, p) => {
    if (kind === "api.overview" || kind === "api.history" || kind === "api.changes") return [node.spec(p.id)];
    const connId = connOf(p.id);
    return (kind === "api.request" || kind === "api.folder") && connId ? lineageOf(p, connId, params) : [];
  },
  tabKinds: {
    "api.overview": { title: () => k((t) => t(($) => $.tree.overview, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.tree.overview, { ns: "api" })), Component: OverviewTab },
    "api.request": { title: requestTitle, renderTitle: requestTitle, Component: RequestTab },
    "api.folder": { title: requestTitle, renderTitle: requestTitle, Component: FolderTab },
    "api.changes": { title: () => k((t) => t(($) => $.changes.tab, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.changes.tab, { ns: "api" })), Component: ChangesTab },
    "api.history": { title: () => k((t) => t(($) => $.history.tab, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.history.tab, { ns: "api" })), Component: HistoryTab },
  },
  actions: [],
  profileBadges(record) {
    const notice = noticeOf(record.id);
    return [
      ...(notice ? [{ label: String(notice.breaking), tone: "warning" as const, hint: i18n.t(($) => $.toast.hint, { ns: "api", count: notice.breaking, version: notice.version }) }] : []),
      ...(unencrypted(record) ? [{ label: i18n.t(($) => $.badge.unencrypted, { ns: "api" }), tone: "warning" as const, hint: i18n.t(($) => $.form.unencryptedLine, { ns: "api" }) }] : []),
    ];
  },
  connect: (client, record) => client.api.connect({ profileId: record.id }),
  async disconnect(client, connId) {
    release(connId);
    await client.api.disconnect({ connId });
  },
};
