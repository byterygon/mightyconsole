// `api`: the API client (DOC-30). An API is a profile with a link to its OpenAPI document (a
// Swagger UI page or the spec), its environments and their credentials; the server keeps one copy
// of the spec everyone who sees the API reads, keeps each person's own requests and settings, and
// sends every request. The rail has a group of its own, APIs, with the send arrow (OQ 41).
// Tabs: the API's page (`api.overview`).
import { Icon } from "@/components/ui/icon";
import { i18n } from "@/i18n/i18n";
import { Info, Send } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ToolModule } from "../types";
import { ConnectionForm } from "./ConnectionForm";
import { OverviewTab } from "./OverviewTab";
import { profile, unencrypted } from "./profile";
import { apiTreeData, release, stateOf } from "./state";

const k = (key: (t: typeof i18n.t) => string) => key(i18n.t);
const overviewNode = (p: ProfileRecord) => `${p.id}/overview`;

/** The spec row's words: "Spec v7 · 4 min ago", or why there is none. */
function specMeta(connId: string): string {
  const { versions, loading } = stateOf(connId);
  if (!versions) return loading ? k((t) => t(($) => $.spec.loading, { ns: "api" })) : "";
  const current = versions.versions.find((v) => v.version === versions.current);
  if (!current) return k((t) => t(($) => $.spec.none, { ns: "api" }));
  return k((t) => t(($) => $.spec.version, { ns: "api", version: current.version }));
}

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
  sidebarTree: ({ profile: p, connId }) => [
    {
      id: overviewNode(p),
      label: k((t) => t(($) => $.tree.overview, { ns: "api" })),
      icon: <Icon icon={Info} />,
      meta: specMeta(connId),
      open: { kind: "api.overview", params: {}, title: k((t) => t(($) => $.tree.overview, { ns: "api" })) },
    },
  ],
  sidebarData: apiTreeData,
  nodeOfTab: ({ kind }, p) => (kind === "api.overview" ? [overviewNode(p)] : []),
  tabKinds: {
    "api.overview": { title: () => k((t) => t(($) => $.tree.overview, { ns: "api" })), renderTitle: () => k((t) => t(($) => $.tree.overview, { ns: "api" })), Component: OverviewTab },
  },
  actions: [],
  profileBadges: (record) => (unencrypted(record) ? [{ label: i18n.t(($) => $.badge.unencrypted, { ns: "api" }), tone: "warning", hint: i18n.t(($) => $.form.unencryptedLine, { ns: "api" }) }] : []),
  connect: (client, record) => client.api.connect({ profileId: record.id }),
  async disconnect(client, connId) {
    release(connId);
    await client.api.disconnect({ connId });
  },
};
