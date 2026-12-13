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
import { CleanupTab } from "./CleanupTab";
import { ConnectionForm } from "./ConnectionForm";
import { DocsTab } from "./DocsTab";
import { DriftTab } from "./DriftTab";
import { FolderTab } from "./FolderTab";
import { HistoryTab } from "./HistoryTab";
import { OverviewTab } from "./OverviewTab";
import { profile, unencrypted } from "./profile";
import { RequestTab } from "./RequestTab";
import { apiHrefs, apiRoutes } from "./routes";
import { SampleTab } from "./SampleTab";
import { SamplesTab } from "./SamplesTab";
import { apiTreeData, connOf, noticeOf, release } from "./state";
import { apiTree, lineageOf, node, samplesLineage } from "./tree";

const k = (key: (t: typeof i18n.t) => string) => key(i18n.t);
// A request opened from a link has its endpoint's key and no name yet.
const requestTitle = (params: Record<string, unknown>) =>
  typeof params["name"] === "string" ? params["name"] : typeof params["endpoint"] === "string" ? params["endpoint"] : k((t) => t(($) => $.request.untitled, { ns: "api" }));
const samplesTitle = (params: Record<string, unknown>) =>
  typeof params["name"] === "string" ? k((t) => t(($) => $.sample.tabTitle, { ns: "api", name: params["name"] as string })) : k((t) => t(($) => $.sample.title, { ns: "api" }));
const sampleTitle = (params: Record<string, unknown>) => (typeof params["name"] === "string" ? params["name"] : k((t) => t(($) => $.sample.title, { ns: "api" })));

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
  routes: apiRoutes,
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
    if (kind === "api.overview" || kind === "api.history" || kind === "api.changes" || kind === "api.drift" || kind === "api.docs" || kind === "api.cleanup") return [node.spec(p.id)];
    const connId = connOf(p.id);
    if (kind === "api.samples" && connId) return samplesLineage(p, connId, params);
    return (kind === "api.request" || kind === "api.folder") && connId ? lineageOf(p, connId, params) : [];
  },
  tabKinds: {
    "api.overview": { title: () => k((t) => t(($) => $.tree.overview, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.tree.overview, { ns: "api" })), Component: OverviewTab, href: apiHrefs["api.overview"]! },
    "api.request": { title: requestTitle, renderTitle: requestTitle, Component: RequestTab, href: apiHrefs["api.request"]! },
    "api.samples": { title: samplesTitle, renderTitle: samplesTitle, Component: SamplesTab, href: apiHrefs["api.samples"]! },
    "api.sample": { title: sampleTitle, renderTitle: sampleTitle, Component: SampleTab, href: apiHrefs["api.sample"]! },
    "api.folder": { title: requestTitle, renderTitle: requestTitle, Component: FolderTab },
    "api.changes": { title: () => k((t) => t(($) => $.changes.tab, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.changes.tab, { ns: "api" })), Component: ChangesTab, href: apiHrefs["api.changes"]! },
    "api.docs": { title: () => k((t) => t(($) => $.docs.tab, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.docs.tab, { ns: "api" })), Component: DocsTab, href: apiHrefs["api.docs"]! },
    "api.drift": { title: () => k((t) => t(($) => $.drift.tab, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.drift.tab, { ns: "api" })), Component: DriftTab, href: apiHrefs["api.drift"]! },
    "api.cleanup": { title: () => k((t) => t(($) => $.cleanup.tab, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.cleanup.tab, { ns: "api" })), Component: CleanupTab, href: apiHrefs["api.cleanup"]! },
    "api.history": { title: () => k((t) => t(($) => $.history.tab, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.history.tab, { ns: "api" })), Component: HistoryTab, href: apiHrefs["api.history"]! },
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
