// `k8s`: Kubernetes (Mightyconsole spec §8, TSK-82). A profile is one kubeconfig; the tree shows
// its contexts (Open question 71), each with the built-in kinds by group and the custom resources
// its discovery found. Tabs: a kind's live list (`k8s.list`), one object (`k8s.object`) and the
// Apply editor (`k8s.apply`, from a list's Apply YAML… or the palette), and Top (`k8s.top`, from
// the tree's Top under a context or the palette), and the namespace map (`k8s.map`, from the tree's
// Map, a Service's or Ingress's Show on the map, or the palette). The
// browser talks only to mightyconsole-server, which holds the kubeconfig and calls the cluster.
import { Icon } from "@/components/ui/icon";
import { i18n } from "@/i18n/i18n";
import { Braces, ColumnTriple, Cube, Flash, Folder, Server } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { KubernetesMark } from "../marks";
import type { ResourceNode, ToolModule } from "../types";
import { ApplyTab } from "./ApplyTab";
import { ConnectionForm } from "./ConnectionForm";
import { connectDefault, contextsOf, defaultContextOf, discoveredOf, k8sTreeData, release } from "./contexts";
import { kindOf, ListTab } from "./ListTab";
import { MapTab } from "./MapTab";
import { type Kind, TREE_GROUPS, customKinds, kindKey } from "./model";
import { ObjectTab } from "./ObjectTab";
import { TopTab } from "./TopTab";
import { groupName, profile } from "./profile";

const text = (v: unknown) => (typeof v === "string" ? v : "");
const k = (key: (t: typeof i18n.t) => string) => key(i18n.t);

/** The tree's node ids: `<profile>/ctx:<context>`, then `/<group>`, then `/<group>/<resource>`. */
export const contextNode = (p: ProfileRecord, context: string) => `${p.id}/ctx:${context}`;
const groupNode = (p: ProfileRecord, context: string, group: string) => `${contextNode(p, context)}/${group}`;
const kindNode = (p: ProfileRecord, context: string, group: string, kind: Kind) => `${groupNode(p, context, group)}/${kindKey(kind)}`;
const topNode = (p: ProfileRecord, context: string) => `${contextNode(p, context)}/top`;
const topTitle = (context: string) => k((t) => t(($) => $.top.tabTitle, { ns: "k8s", context }));
const mapNode = (p: ProfileRecord, context: string) => `${contextNode(p, context)}/map`;
const mapTitle = (namespace: string, context: string) => k((t) => t(($) => $.map.tabTitle, { ns: "k8s", namespace, context }));

/** The tree group a kind sits in: a built-in group's id, or `crd:<api group>`. */
export function groupOf(kind: Pick<Kind, "group" | "resource">): string {
  const built = TREE_GROUPS.find((g) => g.kinds.some((x) => kindKey(x) === kindKey(kind)));
  return built ? built.id : `crd:${kind.group}`;
}


function kindLeaf(p: ProfileRecord, context: string, group: string, kind: Kind): ResourceNode {
  return {
    id: kindNode(p, context, group, kind),
    label: kind.kind,
    icon: <Icon icon={Cube} />,
    open: { kind: "k8s.list", params: { context, ...kind }, title: `${kind.kind} · ${context}` },
  };
}

function contextTree(p: ProfileRecord, connId: string, context: string, isDefault: boolean): ResourceNode {
  const builtIn = TREE_GROUPS.map((g) => ({
    id: groupNode(p, context, g.id),
    label: groupName(g.id),
    icon: <Icon icon={Folder} />,
    expanded: g.id === "workloads",
    children: g.kinds.map((kind) => kindLeaf(p, context, g.id, kind)),
  }));
  const custom = customKinds(discoveredOf(connId, context));
  const crds: ResourceNode[] =
    custom.size === 0
      ? []
      : [
          {
            id: groupNode(p, context, "crds"),
            label: k((t) => t(($) => $.group.custom, { ns: "k8s" })),
            icon: <Icon icon={Braces} />,
            children: [...custom].map(([group, kinds]) => ({
              id: groupNode(p, context, `crd:${group}`),
              label: group,
              icon: <Icon icon={Folder} />,
              children: kinds.map((kind) => kindLeaf(p, context, `crd:${group}`, kind)),
            })),
          },
        ];
  return {
    id: contextNode(p, context),
    label: context,
    icon: <Icon icon={Server} />,
    expanded: isDefault,
    ...(isDefault ? { meta: k((t) => t(($) => $.tree.default, { ns: "k8s" })) } : {}),
    children: [
      { id: topNode(p, context), label: k((t) => t(($) => $.top.title, { ns: "k8s" })), icon: <Icon icon={Flash} />, open: { kind: "k8s.top", params: { context }, title: topTitle(context) } },
      // The namespace is the one last chosen in this context, else the profile's (the tab resolves it).
      { id: mapNode(p, context), label: k((t) => t(($) => $.map.treeLabel, { ns: "k8s" })), icon: <Icon icon={ColumnTriple} />, open: { kind: "k8s.map", params: { context }, title: k((t) => t(($) => $.map.treeLabel, { ns: "k8s" })) } },
      ...builtIn,
      ...crds,
    ],
  };
}

export const k8sTool: ToolModule = {
  id: "k8s",
  label: "Kubernetes",
  icon: Cube,
  mark: KubernetesMark,
  category: "Infrastructure",
  order: 45,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "k8s" });
  },
  profile,
  ConnectionForm,
  sidebarTree: ({ profile: p, connId }) => {
    const own = defaultContextOf(connId)?.context;
    const names = contextsOf(connId) ?? (own ? [own] : []);
    return names.map((context) => contextTree(p, connId, context, context === own));
  },
  sidebarData: k8sTreeData,
  // The tree that follows the tab (DOC-21 §3.2.1): a list or an object under its kind's node.
  nodeOfTab: ({ kind, params }, p) => {
    if (kind === "k8s.apply") return [contextNode(p, text(params["context"]))];
    if (kind === "k8s.top") return [contextNode(p, text(params["context"])), topNode(p, text(params["context"]))];
    if (kind === "k8s.map") return [contextNode(p, text(params["context"])), mapNode(p, text(params["context"]))];
    if (kind !== "k8s.list" && kind !== "k8s.object") return [];
    const context = text(params["context"]);
    const resource = kindOf(params);
    const group = groupOf(resource);
    return [contextNode(p, context), ...(group.startsWith("crd:") ? [groupNode(p, context, "crds")] : []), groupNode(p, context, group), kindNode(p, context, group, resource)];
  },
  tabKinds: {
    "k8s.list": { title: (params) => `${text(params["kind"]) || text(params["resource"])} · ${text(params["context"])}`, Component: ListTab },
    "k8s.object": { title: (params) => text(params["name"]), Component: ObjectTab },
    "k8s.apply": { title: (params) => k((t) => t(($) => $.apply.tabTitle, { ns: "k8s", context: text(params["context"]) })), Component: ApplyTab },
    "k8s.top": { title: (params) => topTitle(text(params["context"])), Component: TopTab },
    "k8s.map": { title: (params) => (text(params["namespace"]) ? mapTitle(text(params["namespace"]), text(params["context"])) : k((t) => t(($) => $.map.treeLabel, { ns: "k8s" }))), Component: MapTab },
  },
  actions: [
    {
      id: "k8s.apply",
      get label() {
        return k((t) => t(($) => $.apply.paletteLabel, { ns: "k8s" }));
      },
      keywords: ["kubectl apply", "yaml", "manifest"],
      run: ({ connId, openTab }) => {
        const context = defaultContextOf(connId)?.context ?? "";
        openTab({ kind: "k8s.apply", params: { context }, title: k((t) => t(($) => $.apply.tabTitle, { ns: "k8s", context })) });
      },
    },
    {
      id: "k8s.top",
      get label() {
        return k((t) => t(($) => $.top.paletteLabel, { ns: "k8s" }));
      },
      keywords: ["kubectl top", "cpu", "memory", "metrics"],
      run: ({ connId, openTab }) => {
        const context = defaultContextOf(connId)?.context ?? "";
        openTab({ kind: "k8s.top", params: { context }, title: topTitle(context) });
      },
    },
    {
      id: "k8s.map",
      get label() {
        return k((t) => t(($) => $.map.paletteLabel, { ns: "k8s" }));
      },
      keywords: ["map", "graph", "topology", "ingress", "service"],
      run: ({ connId, openTab }) => {
        const own = defaultContextOf(connId);
        const context = own?.context ?? "";
        openTab({ kind: "k8s.map", params: { context, ...(own?.namespace ? { namespace: own.namespace } : {}) }, title: own?.namespace ? mapTitle(own.namespace, context) : k((t) => t(($) => $.map.treeLabel, { ns: "k8s" })) });
      },
    },
  ],
  connect: (client, record) => connectDefault(client, record),
  disconnect: (client, connId) => release(client, connId),
};
