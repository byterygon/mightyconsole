// `db`: Databases (DOC-33), DBee as a Mightyconsole tool, PostgreSQL first. A connection is a
// profile with its line in the connection tree; the server keeps its password and decides what a
// statement may do. The rail has a group of its own, Databases, between Messaging and
// Infrastructure (OQ 14), with Fluent's database icon. Under an open connection, the schema tree
// (tree.tsx); the tab is a query tab (QueryTab.tsx), opened from a table (Enter) or the palette.
import { i18n } from "@/i18n/i18n";
import { Database } from "@/lib/icons";
import type { ToolModule } from "../types";
import { ConnectionForm } from "./ConnectionForm";
import { profile, unencrypted } from "./profile";
import { QueryTab, queryTitle } from "./QueryTab";
import { connectOf, connected, dbTreeData, released } from "./state";
import { dbTree, lineageOf } from "./tree";

/** The next "Query n" of this page. */
let queries = 0;

export const dbTool: ToolModule = {
  id: "db",
  get label() {
    return i18n.t(($) => $.tool.label, { ns: "db" });
  },
  icon: Database,
  category: "Databases",
  order: 30,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "db" });
  },
  profile,
  ConnectionForm,
  sidebarTree: ({ profile: p, connId }) => dbTree(p, connId),
  sidebarData: dbTreeData,
  nodeOfTab: ({ params }, p) => lineageOf(p, params),
  tabKinds: {
    "db.query": { title: queryTitle, renderTitle: queryTitle, Component: QueryTab },
  },
  actions: [
    {
      id: "new-query",
      get label() {
        return i18n.t(($) => $.action.newQuery, { ns: "db" });
      },
      keywords: ["sql", "query", "postgresql", "select"],
      run({ openTab }) {
        queries += 1;
        openTab({ kind: "db.query", params: { n: queries }, title: queryTitle({ n: queries }) });
      },
    },
  ],
  profileBadges(record) {
    return unencrypted(record.fields) ? [{ label: i18n.t(($) => $.badge.unencrypted, { ns: "db" }), tone: "warning", hint: i18n.t(($) => $.form.unencryptedLine, { ns: "db" }) }] : [];
  },
  statusText(record, connId) {
    const out = connectOf(connId);
    const db = typeof record.fields["database"] === "string" ? record.fields["database"] : "";
    const user = typeof record.fields["user"] === "string" ? record.fields["user"] : "";
    const parts = [db, user, ...(out?.readOnly ? [i18n.t(($) => $.readOnly.status, { ns: "db" })] : [])].filter((x) => x !== "");
    return parts.length > 0 ? parts.join(" · ") : null;
  },
  async connect(client, record) {
    const out = await client.db.connect({ profileId: record.id });
    connected(record.id, out);
    return { connId: out.connId };
  },
  async disconnect(client, connId) {
    released(connId);
    await client.db.disconnect({ connId });
  },
};
