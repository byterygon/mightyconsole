// `db`: Databases (DOC-33), DBee as a Mightyconsole tool, PostgreSQL first. A connection is a
// profile with its line in the connection tree; the server keeps its password and decides what a
// statement may do. The rail has a group of its own, Databases, between Messaging and
// Infrastructure (OQ 14), with Fluent's database icon. Under an open connection, the schema tree
// (tree.tsx); the tabs are a query tab (QueryTab.tsx), opened from a table (Enter) or the
// palette, the ER diagram (DiagramTab.tsx), from the menu of a schema or a table, and the
// comparison of two schemas (CompareTab.tsx), from the menu of a schema, the map of a table with
// shapes (MapTab.tsx), from its menu, and the performance view (PerfTab.tsx), from the tree's
// second row.
import { i18n } from "@/i18n/i18n";
import { Database } from "@/lib/icons";
import type { ToolModule } from "../types";
import { comparePlace, compareTitle } from "./compare-place";
import { CompareTab } from "./CompareTab";
import { ConnectionForm } from "./ConnectionForm";
import { diagramPlace, diagramTitle } from "./diagram-place";
import { DiagramTab } from "./DiagramTab";
import { mapSources } from "./MapSourceForm";
import { tableMapTitle } from "./map-place";
import { isMapSource } from "./map-source";
import { MapTab } from "./MapTab";
import { perfPlace, perfTitle } from "./perf";
import { PerfTab } from "./PerfTab";
import { profile, unencrypted } from "./profile";
import { QueryTab, queryTitle } from "./QueryTab";
import { connectOf, connected, dbTreeData, nextQuery, released, serverOf, treeOf } from "./state";
import { dbTree, lineageOf, node } from "./tree";

/** The schema an action of the palette starts from. */
const mainSchema = (connId: string): string => {
  const schemas = treeOf(connId).schemas ?? [];
  return schemas.length === 0 || schemas.includes("public") ? "public" : schemas[0]!;
};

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
  sources: mapSources,
  sidebarTree: ({ profile: p, connId }) => dbTree(p, connId),
  sidebarData: dbTreeData,
  nodeOfTab: ({ kind, params }, p) => (kind === "db.perf" ? [node.performance(p.id)] : lineageOf(p, params)),
  tabKinds: {
    "db.query": { title: queryTitle, renderTitle: queryTitle, Component: QueryTab },
    "db.diagram": { title: diagramTitle, renderTitle: diagramTitle, Component: DiagramTab },
    "db.compare": { title: compareTitle, renderTitle: compareTitle, Component: CompareTab },
    "db.map": { title: tableMapTitle, renderTitle: tableMapTitle, Component: MapTab },
    "db.perf": { title: perfTitle, renderTitle: perfTitle, Component: PerfTab },
  },
  actions: [
    {
      id: "new-query",
      get label() {
        return i18n.t(($) => $.action.newQuery, { ns: "db" });
      },
      keywords: ["sql", "query", "postgresql", "select"],
      run({ openTab }) {
        const n = nextQuery();
        openTab({ kind: "db.query", params: { n }, title: queryTitle({ n }) });
      },
    },
    {
      id: "show-diagram",
      get label() {
        return i18n.t(($) => $.action.showDiagram, { ns: "db" });
      },
      keywords: ["er", "relations", "foreign key", "schema"],
      run({ openTab, connId }) {
        openTab(diagramPlace({ schema: mainSchema(connId) }));
      },
    },
    {
      id: "compare-schemas",
      get label() {
        return i18n.t(($) => $.action.compareSchemas, { ns: "db" });
      },
      keywords: ["diff", "snapshot", "ddl", "schema"],
      run({ openTab, connId, profile: p }) {
        const schema = mainSchema(connId);
        openTab(comparePlace({ schema, to: { kind: "live", profileId: p.id, schema } }));
      },
    },
    {
      id: "show-performance",
      get label() {
        return i18n.t(($) => $.action.showPerformance, { ns: "db" });
      },
      keywords: ["sessions", "locks", "activity", "slow", "pg_stat_statements", "vacuum", "replication"],
      run({ openTab }) {
        openTab(perfPlace());
      },
    },
  ],
  profileBadges(record) {
    return unencrypted(record.fields) ? [{ label: i18n.t(($) => $.badge.unencrypted, { ns: "db" }), tone: "warning", hint: i18n.t(($) => (isMapSource(record.fields) ? $.mapSource.unencrypted : $.form.unencryptedLine), { ns: "db" }) }] : [];
  },
  statusText(record, connId) {
    const out = connectOf(connId);
    const db = typeof record.fields["database"] === "string" ? record.fields["database"] : "";
    const user = typeof record.fields["user"] === "string" ? record.fields["user"] : "";
    const parts = [serverOf(connId) ?? "", db, user, ...(out?.readOnly ? [i18n.t(($) => $.readOnly.status, { ns: "db" })] : [])].filter((x) => x !== "");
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
