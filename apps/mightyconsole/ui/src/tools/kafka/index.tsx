// `kafka`: Kafka on the messaging core (DOC-21 §7, TSK-86). This batch: the profile and its form,
// the Cluster screen (brokers, their configs and API versions), the topics (list, create) and a
// topic's Partitions and Configs, with delete. Consume, produce, consumer groups and the Schema
// Registry come in the next batches. Each tab kind has a URL under /kafka/<profile name>/
// (routes.ts). No Apache mark: the ASF trademark policy needs written approval, so the module
// uses Fluent's Stream (DOC-21 Open question 45 (e)). Batch 2 adds a topic's Messages and the
// Schemas tab (local schemas, mappings by topic, the profile's Schema Registry).
import { Icon } from "@/components/ui/icon";
import { i18n } from "@/i18n/i18n";
import { ArrowUp, BookOpen, Code, Folder, Person, Server, Stream } from "@/lib/icons";
import { registryOf } from "@/messaging/schemas/registry";
import { mappingsOf, schemasOf } from "@/messaging/schemas/model";
import type { ResourceNode, ToolModule } from "../types";
import { ClusterTab } from "./ClusterTab";
import { ConnectionForm } from "./ConnectionForm";
import { profile } from "./profile";
import { RegistryTab, registryTitle } from "./RegistryTab";
import { SubjectTab, subjectTitle } from "./SubjectTab";
import { GroupTab, groupTitle } from "./GroupTab";
import { GroupsTab, groupsTitle } from "./GroupsTab";
import { ProduceTab, produceTitle } from "./ProduceTab";
import { SchemasTab, schemasTitle } from "./SchemasTab";
import { kafkaHrefs, kafkaRoutes } from "./routes";
import { TopicTab, topicTitle } from "./TopicTab";
import { TopicsTab, topicPlace } from "./TopicsTab";
import { connected, isInternal, kafkaTreeData, released, treeDataOf } from "./tree-data";

const count = (n: number) => <span className="text-caption-1 text-fg-muted">{n}</span>;
const clusterTitle = () => i18n.t(($) => $.cluster.title, { ns: "kafka" });
const topicsTitle = () => i18n.t(($) => $.topics.title, { ns: "kafka" });

function topicNode(profileId: string, name: string): ResourceNode {
  return { id: `${profileId}/topics/${name}`, label: name, icon: <Icon icon={Stream} />, open: topicPlace(name) };
}

/** The Topics group: each topic, the internal ones under a collapsed "Internal" node. */
function topicsNode(profileId: string, connId: string): ResourceNode {
  const tree = treeDataOf(connId);
  const all = tree.topics ?? [];
  const own = all.filter((x) => !x.internal);
  const internal = all.filter((x) => x.internal);
  return {
    id: `${profileId}/topics`,
    label: topicsTitle(),
    icon: <Icon icon={Folder} />,
    expanded: true,
    ...(tree.topics ? { meta: count(own.length) } : {}),
    open: { kind: "kafka.topics", params: {}, title: topicsTitle() },
    children: tree.error
      ? [{ id: `${profileId}/topics/error`, label: tree.error, icon: <Icon icon={Folder} /> }]
      : [
          ...own.map((x) => topicNode(profileId, x.name)),
          ...(internal.length > 0
            ? [{ id: `${profileId}/internal`, label: i18n.t(($) => $.tree.internal, { ns: "kafka" }), icon: <Icon icon={Folder} />, meta: count(internal.length), children: internal.map((x) => topicNode(profileId, x.name)) }]
            : []),
        ],
  };
}

export const kafkaTool: ToolModule = {
  id: "kafka",
  label: "Kafka",
  icon: Stream,
  category: "Messaging",
  order: 20,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "kafka" });
  },
  profile,
  ConnectionForm,
  // §7.2: Brokers · Topics (internal ones under "Internal"). Consumer groups and the Schema
  // Registry join with their batches.
  sidebarTree({ profile: p, connId }): readonly ResourceNode[] {
    const brokers = treeDataOf(connId).cluster?.brokers.length;
    return [
      { id: `${p.id}/brokers`, label: i18n.t(($) => $.tree.brokers, { ns: "kafka" }), icon: <Icon icon={Server} />, ...(brokers !== undefined ? { meta: count(brokers) } : {}), open: { kind: "kafka.cluster", params: {}, title: clusterTitle() } },
      topicsNode(p.id, connId),
      { id: `${p.id}/groups`, label: groupsTitle(), icon: <Icon icon={Person} />, open: { kind: "kafka.groups", params: {}, title: groupsTitle() } },
      // §7.2: absent when the profile has no registry.
      ...(registryOf(p) ? [{ id: `${p.id}/registry`, label: registryTitle(), icon: <Icon icon={BookOpen} />, open: { kind: "kafka.registry", params: {}, title: registryTitle() } }] : []),
      {
        id: `${p.id}/schemas`,
        label: schemasTitle(),
        icon: <Icon icon={Code} />,
        meta: <span className="text-caption-1 text-fg-muted">{schemasOf(p).length + mappingsOf(p).length > 0 ? `${schemasOf(p).length} · ${mappingsOf(p).length}` : ""}</span>,
        open: { kind: "kafka.schemas", params: {}, title: schemasTitle() },
      },
      { id: `${p.id}/produce`, label: produceTitle(), icon: <Icon icon={ArrowUp} />, open: { kind: "kafka.produce", params: {}, title: produceTitle() } },
    ];
  },
  sidebarData: kafkaTreeData,
  routes: kafkaRoutes,
  // The tree that follows the tab (DOC-21 §3.2.1): a topic under Topics, or under Internal when the
  // tree has it there; named while the list loads.
  nodeOfTab: ({ kind, params }, p) => {
    switch (kind) {
      case "kafka.cluster":
        return [`${p.id}/brokers`];
      case "kafka.topics":
        return [`${p.id}/topics`];
      case "kafka.schemas":
        return [`${p.id}/schemas`];
      case "kafka.produce":
        return [`${p.id}/produce`];
      case "kafka.registry":
      case "kafka.subject":
        return [`${p.id}/registry`];
      case "kafka.groups":
      case "kafka.group":
        return [`${p.id}/groups`];
      case "kafka.topic": {
        const name = topicTitle(params);
        return isInternal(p.id, name) ? [`${p.id}/topics`, `${p.id}/internal`, `${p.id}/topics/${name}`] : [`${p.id}/topics`, `${p.id}/topics/${name}`];
      }
      default:
        return [];
    }
  },
  tabKinds: {
    "kafka.cluster": { title: clusterTitle, renderTitle: clusterTitle, Component: ClusterTab, href: kafkaHrefs["kafka.cluster"]! },
    "kafka.topics": { title: topicsTitle, renderTitle: topicsTitle, Component: TopicsTab, href: kafkaHrefs["kafka.topics"]! },
    "kafka.topic": { title: topicTitle, Component: TopicTab, href: kafkaHrefs["kafka.topic"]! },
    "kafka.registry": { title: registryTitle, renderTitle: registryTitle, Component: RegistryTab, href: kafkaHrefs["kafka.registry"]! },
    "kafka.subject": { title: subjectTitle, Component: SubjectTab, href: kafkaHrefs["kafka.subject"]! },
    "kafka.groups": { title: groupsTitle, renderTitle: groupsTitle, Component: GroupsTab, href: kafkaHrefs["kafka.groups"]! },
    "kafka.group": { title: groupTitle, Component: GroupTab, href: kafkaHrefs["kafka.group"]! },
    "kafka.produce": { title: produceTitle, renderTitle: produceTitle, Component: ProduceTab, href: kafkaHrefs["kafka.produce"]! },
    "kafka.schemas": { title: schemasTitle, renderTitle: schemasTitle, Component: SchemasTab, href: kafkaHrefs["kafka.schemas"]! },
  },
  actions: [
    {
      id: "cluster",
      get label() {
        return i18n.t(($) => $.action.palette.cluster, { ns: "kafka" });
      },
      keywords: ["kafka", "brokers", "controller", "configs"],
      run({ openTab }) {
        openTab({ kind: "kafka.cluster", params: {}, title: clusterTitle() });
      },
    },
    {
      id: "topics",
      get label() {
        return i18n.t(($) => $.action.palette.topics, { ns: "kafka" });
      },
      keywords: ["kafka", "topic", "partitions"],
      run({ openTab }) {
        openTab({ kind: "kafka.topics", params: {}, title: topicsTitle() });
      },
    },
    {
      id: "create-topic",
      get label() {
        return i18n.t(($) => $.action.palette.createTopic, { ns: "kafka" });
      },
      keywords: ["kafka", "new topic"],
      run({ openTab }) {
        openTab({ kind: "kafka.topics", params: { create: true }, title: topicsTitle() });
      },
    },
    {
      id: "registry-subjects",
      get label() {
        return i18n.t(($) => $.action.palette.registrySubjects, { ns: "kafka" });
      },
      keywords: ["kafka", "schema registry", "subjects", "compatibility", "register"],
      run({ openTab }) {
        openTab({ kind: "kafka.registry", params: {}, title: registryTitle() });
      },
    },
    {
      id: "groups",
      get label() {
        return i18n.t(($) => $.action.palette.groups, { ns: "kafka" });
      },
      keywords: ["kafka", "consumer groups", "lag", "offsets", "reset"],
      run({ openTab }) {
        openTab({ kind: "kafka.groups", params: {}, title: groupsTitle() });
      },
    },
    {
      id: "produce",
      get label() {
        return i18n.t(($) => $.action.palette.produce, { ns: "kafka" });
      },
      keywords: ["kafka", "produce", "send", "write", "record", "tombstone"],
      run({ openTab }) {
        openTab({ kind: "kafka.produce", params: {}, title: produceTitle() });
      },
    },
    {
      id: "schemas",
      get label() {
        return i18n.t(($) => $.action.palette.schemas, { ns: "kafka" });
      },
      keywords: ["kafka", "schema", "mapping", "codec", "decode", "avro", "protobuf"],
      run({ openTab }) {
        openTab({ kind: "kafka.schemas", params: {}, title: schemasTitle() });
      },
    },
    {
      id: "registry",
      get label() {
        return i18n.t(($) => $.action.palette.registry, { ns: "kafka" });
      },
      keywords: ["kafka", "schema registry", "confluent"],
      run({ openTab }) {
        openTab({ kind: "kafka.schemas", params: { create: "registry" }, title: schemasTitle() });
      },
    },
  ],
  async connect(client, record) {
    const out = await client.kafka.connect({ profileId: record.id });
    connected(record.id, out);
    return { connId: out.connId };
  },
  async disconnect(client, connId) {
    released(connId);
    await client.kafka.disconnect({ connId });
  },
};
