// `api`: the API client (DOC-30). An API is a profile with a link to its OpenAPI document (a
// Swagger UI page or the spec), its environments and their credentials; the server keeps one copy
// of the spec everyone who sees the API reads, keeps each person's own requests and settings, and
// sends every request. The rail has a group of its own, APIs, with the send arrow (OQ 41).
// Tabs: the API's page (`api.overview` and a kind for each of its parts) and a request (`api.request`, a saved one or a new one
// filled from its endpoint).
import { Icon } from "@/components/ui/icon";
import { i18n } from "@/i18n/i18n";
import { Send } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ToolModule } from "../types";
import { ApiPage } from "./ApiPage";
import { apiArrange } from "./arrange";
import { ConnectionForm } from "./ConnectionForm";
import { FolderTab } from "./FolderTab";
import { GraphqlSchemaTab } from "./GraphqlSchemaTab";
import { partTitle } from "./page-parts";
import { profile, unencrypted } from "./profile";
import { RequestTab } from "./RequestTab";
import { apiHrefs, apiRoutes } from "./routes";
import { RunTab } from "./RunTab";
import { titleOfRun } from "./runs";
import { SampleTab } from "./SampleTab";
import { apiTreeData, connOf, noticeOf, release, searchItems } from "./state";
import { apiTree, lineageOf, newItems, node, samplesLineage } from "./tree";

/** The parts of the API's page: one component, so the page stays as it is when its tab changes. */
const PARTS = ["api.overview", "api.docs", "api.changes", "api.cleanup", "api.drift", "api.history", "api.runs", "api.scripts", "api.trash"];
const k = (key: (t: typeof i18n.t) => string) => key(i18n.t);
// A request opened from a link has its endpoint's key and no name yet.
const requestTitle = (params: Record<string, unknown>) =>
  typeof params["name"] === "string" ? params["name"] : typeof params["endpoint"] === "string" ? params["endpoint"] : k((t) => t(($) => $.request.untitled, { ns: "api" }));
const graphqlTitle = () => k((t) => t(($) => $.graphql.page, { ns: "api" }));
const runTitle = (params: Record<string, unknown>) => titleOfRun(String(params["name"] ?? ""), params["contract"] === true);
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
  newMenu: {
    get connection() {
      return i18n.t(($) => $.tool.newApi, { ns: "api" });
    },
    items: ({ profile: p, connId }) => newItems(p, connId),
  },
  sidebarTree: ({ profile: p, connId }) => apiTree(p, connId),
  arrange: apiArrange,
  search: {
    get hint() {
      return i18n.t(($) => $.tree.searchHint, { ns: "api" });
    },
    run: searchItems,
  },
  sidebarData: apiTreeData,
  nodeOfTab: ({ kind, params }, p) => {
    if (kind === "api.run" || PARTS.includes(kind)) return [node.spec(p.id)];
    if (kind === "api.graphql") return [node.graphql(p.id)];
    const connId = connOf(p.id);
    if (kind === "api.samples" && connId) return samplesLineage(p, connId, params);
    return (kind === "api.request" || kind === "api.folder") && connId ? lineageOf(p, connId, params) : [];
  },
  tabKinds: {
    "api.request": { title: requestTitle, renderTitle: requestTitle, Component: RequestTab, href: apiHrefs["api.request"]! },
    "api.samples": { title: samplesTitle, renderTitle: samplesTitle, Component: ApiPage, href: apiHrefs["api.samples"]! },
    "api.sample": { title: sampleTitle, renderTitle: sampleTitle, Component: SampleTab, href: apiHrefs["api.sample"]! },
    "api.graphql": { title: graphqlTitle, renderTitle: graphqlTitle, Component: GraphqlSchemaTab, href: apiHrefs["api.graphql"]! },
    "api.folder": { title: requestTitle, renderTitle: requestTitle, Component: FolderTab },
    "api.run": { title: runTitle, renderTitle: runTitle, Component: RunTab },
    ...Object.fromEntries(PARTS.map((kind) => [kind, { title: () => partTitle(kind) ?? "", renderTitle: () => partTitle(kind) ?? "", Component: ApiPage, href: apiHrefs[kind]! }])),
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
