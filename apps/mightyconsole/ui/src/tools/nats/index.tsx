// `nats`: NATS on the messaging core (Mightyconsole spec §6, TSK-85): the profile and its form,
// the Server screen, Subscribe (core NATS live tail), Publish (publish and request, with the send
// history), and JetStream: the streams (list, Info, Messages, Consumers, the stream form, purge and
// delete) and their consumers (state, position bar, create, delete), and Key-Value (buckets, keys,
// a key's entry and history with revisions compared, put through the Composer, watch), Object
// Store (buckets, objects, upload in parts with progress, download, delete), Services
// (discovered with $SRV.INFO, STATS and PING), the Monitor (DOC-28) and Schemas (the messaging core's schemas and
// mappings of the profile, mappings tested on the last messages JetStream keeps). Each tab kind
// has a URL under /nats/<profile name>/ (routes.ts).
import { Icon } from "@/components/ui/icon";
import { ArrowDownload, ArrowUp, Braces, Code, Database, Flash, Folder, NumberSymbol, PlugConnected, Server, TableSimple } from "@/lib/icons";
import { mappingsOf, schemasOf } from "@/messaging/schemas/model";
import { NatsMark } from "../marks";
import type { ResourceNode, ToolModule } from "../types";
import { ConnectionForm } from "./ConnectionForm";
import { ConsumerTab, consumerTitle } from "./ConsumerTab";
import { KvBucketsTab } from "./KvBuckets";
import { KvTab, kvTitle } from "./KvTab";
import { MonitorTab, monitorTitle } from "./monitor/MonitorTab";
import { ObjectBucketsTab } from "./ObjectBuckets";
import { ObjectTab, objectTitle } from "./ObjectTab";
import { PublishTab } from "./PublishTab";
import { ServerTab } from "./ServerTab";
import { SchemasTab } from "./SchemasTab";
import { ServicesTab } from "./ServicesTab";
import { StreamTab, streamTitle } from "./StreamTab";
import { StreamsTab } from "./StreamsTab";
import { SubscribeTab, subscribeTitle } from "./SubscribeTab";
import { bookmarksOf, profile } from "./profile";
import { natsHrefs, natsRoutes } from "./routes";
import { TREE_CONSUMER_STREAMS, natsTreeData, treeDataOf } from "./tree-data";
import { i18n } from "@/i18n/i18n";

const count = (n: number) => <span className="text-caption-1 text-fg-muted">{n}</span>;

/** The Streams group: each stream with its consumers (the first streams), or why there are none. */
function streamsNode(profileId: string, connId: string): ResourceNode {
  const tree = treeDataOf(connId);
  const streams = tree.streams ?? [];
  return {
    id: `${profileId}/streams`,
    label: i18n.t(($) => $.term.streamsTitle, { ns: "nats" }),
    icon: <Icon icon={Database} />,
    expanded: true,
    ...(tree.streams ? { meta: count(streams.length) } : {}),
    open: { kind: "nats.streams", params: {}, title: i18n.t(($) => $.term.streamsTitle, { ns: "nats" }) },
    children: tree.error
      ? [{ id: `${profileId}/streams/error`, label: tree.error, icon: <Icon icon={Database} /> }]
      : streams.map((s, i) => {
          const consumers = tree.consumers[s.name] ?? [];
          return {
            id: `${profileId}/streams/${s.name}`,
            label: s.name,
            icon: <Icon icon={Database} />,
            ...(s.consumers > 0 ? { meta: count(s.consumers) } : {}),
            open: { kind: "nats.stream", params: { stream: s.name }, title: s.name },
            ...(i < TREE_CONSUMER_STREAMS && consumers.length > 0
              ? {
                  children: consumers.map((c) => ({
                    id: `${profileId}/streams/${s.name}/${c}`,
                    label: c,
                    icon: <Icon icon={ArrowDownload} />,
                    open: { kind: "nats.consumer", params: { stream: s.name, consumer: c }, title: c },
                  })),
                }
              : {}),
          };
        }),
  };
}

/** The Key-Value group: each bucket. */
function kvNode(profileId: string, connId: string): ResourceNode {
  const tree = treeDataOf(connId);
  const buckets = tree.buckets ?? [];
  return {
    id: `${profileId}/kv`,
    label: i18n.t(($) => $.term.keyValue, { ns: "nats" }),
    icon: <Icon icon={Braces} />,
    expanded: true,
    ...(tree.buckets ? { meta: count(buckets.length) } : {}),
    open: { kind: "nats.kvs", params: {}, title: i18n.t(($) => $.term.keyValue, { ns: "nats" }) },
    children: tree.error
      ? []
      : buckets.map((b) => ({ id: `${profileId}/kv/${b}`, label: b, icon: <Icon icon={Braces} />, open: { kind: "nats.kv", params: { bucket: b }, title: b } })),
  };
}

/** The Object Store group: each bucket. */
function objectsNode(profileId: string, connId: string): ResourceNode {
  const tree = treeDataOf(connId);
  const stores = tree.objectStores ?? [];
  return {
    id: `${profileId}/objects`,
    label: i18n.t(($) => $.term.objectStore, { ns: "nats" }),
    icon: <Icon icon={Folder} />,
    expanded: true,
    ...(tree.objectStores ? { meta: count(stores.length) } : {}),
    open: { kind: "nats.objects", params: {}, title: i18n.t(($) => $.term.objectStore, { ns: "nats" }) },
    children: tree.error
      ? []
      : stores.map((b) => ({ id: `${profileId}/objects/${b}`, label: b, icon: <Icon icon={Folder} />, open: { kind: "nats.object", params: { bucket: b }, title: b } })),
  };
}

/** "Publish" or "Request": the Publish tab in its two modes. */
const publishTitle = (params: Record<string, unknown>) => (params["mode"] === "request" ? i18n.t(($) => $.publish.request, { ns: "nats" }) : i18n.t(($) => $.publish.title, { ns: "nats" }));

export const natsTool: ToolModule = {
  id: "nats",
  label: "NATS",
  icon: Flash,
  mark: NatsMark,
  category: "Messaging",
  order: 10,
  get description() {
    return i18n.t(($) => $.tool.description, { ns: "nats" });
  },
  profile,
  ConnectionForm,
  // §6.2: Server · Subjects (bookmarks, "Subscribe to…") · Streams (each with its consumers) ·
  // Key-Value (buckets) · Object Store (buckets) · Services · Schemas · Publish.
  sidebarTree({ profile: p, connId }): readonly ResourceNode[] {
    const bookmarks = bookmarksOf(p.extras);
    return [
      { id: `${p.id}/monitor`, label: monitorTitle(), icon: <Icon icon={TableSimple} />, open: { kind: "nats.monitor", params: {}, title: monitorTitle() } },
      { id: `${p.id}/server`, label: i18n.t(($) => $.server.title, { ns: "nats" }), icon: <Icon icon={Server} />, open: { kind: "nats.server", params: {}, title: i18n.t(($) => $.server.title, { ns: "nats" }) } },
      {
        id: `${p.id}/subjects`,
        label: i18n.t(($) => $.term.subjectsTitle, { ns: "nats" }),
        icon: <Icon icon={NumberSymbol} />,
        expanded: true,
        ...(bookmarks.length > 0 ? { meta: <span className="text-caption-1 text-fg-muted">{bookmarks.length}</span> } : {}),
        children: [
          { id: `${p.id}/subjects/new`, label: i18n.t(($) => $.tree.subscribeTo, { ns: "nats" }), icon: <Icon icon={Flash} />, open: { kind: "nats.subscribe", params: { subjects: [] }, title: i18n.t(($) => $.subscribe.title, { ns: "nats" }) } },
          ...bookmarks.map((s) => ({
            id: `${p.id}/subjects/${s}`,
            label: s,
            icon: <Icon icon={NumberSymbol} />,
            open: { kind: "nats.subscribe", params: { subjects: [s] }, title: subscribeTitle({ subjects: [s] }) },
          })),
        ],
      },
      streamsNode(p.id, connId),
      kvNode(p.id, connId),
      objectsNode(p.id, connId),
      { id: `${p.id}/services`, label: i18n.t(($) => $.term.servicesTitle, { ns: "nats" }), icon: <Icon icon={PlugConnected} />, open: { kind: "nats.services", params: {}, title: i18n.t(($) => $.term.servicesTitle, { ns: "nats" }) } },
      {
        id: `${p.id}/schemas`,
        label: i18n.t(($) => $.term.schemas, { ns: "nats" }),
        icon: <Icon icon={Code} />,
        meta: <span className="text-caption-1 text-fg-muted">{schemasOf(p).length + mappingsOf(p).length > 0 ? `${schemasOf(p).length} · ${mappingsOf(p).length}` : ""}</span>,
        open: { kind: "nats.schemas", params: {}, title: i18n.t(($) => $.term.schemas, { ns: "nats" }) },
      },
      { id: `${p.id}/publish`, label: i18n.t(($) => $.publish.title, { ns: "nats" }), icon: <Icon icon={ArrowUp} />, open: { kind: "nats.publish", params: {}, title: i18n.t(($) => $.publish.title, { ns: "nats" }) } },
    ];
  },
  sidebarData: natsTreeData,
  routes: natsRoutes,
  // The tree that follows the tab (DOC-21 §3.2.1): streams, consumers and buckets under their
  // groups (named while the lists load); a subscription to one bookmarked subject is its node.
  nodeOfTab: ({ kind, params }, p) => {
    const at = (...parts: string[]) => parts.map((_, i) => `${p.id}/${parts.slice(0, i + 1).join("/")}`);
    const name = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
    switch (kind) {
      case "nats.monitor":
        return at("monitor");
      case "nats.server":
        return at("server");
      case "nats.subscribe": {
        const subjects = Array.isArray(params["subjects"]) ? (params["subjects"] as unknown[]).filter((s): s is string => typeof s === "string") : [];
        if (subjects.length === 0) return [`${p.id}/subjects`, `${p.id}/subjects/new`];
        return subjects.length === 1 && bookmarksOf(p.extras).includes(subjects[0]!) ? [`${p.id}/subjects`, `${p.id}/subjects/${subjects[0]}`] : [`${p.id}/subjects`];
      }
      case "nats.publish":
        return at("publish");
      case "nats.streams":
        return at("streams");
      case "nats.stream":
        return at("streams", name("stream"));
      case "nats.consumer":
        return at("streams", name("stream"), name("consumer"));
      case "nats.kvs":
        return at("kv");
      case "nats.kv":
        return at("kv", name("bucket"));
      case "nats.objects":
        return at("objects");
      case "nats.object":
        return at("objects", name("bucket"));
      case "nats.services":
        return at("services");
      case "nats.schemas":
        return at("schemas");
      default:
        return [];
    }
  },
  tabKinds: {
    "nats.monitor": { title: monitorTitle, renderTitle: monitorTitle, Component: MonitorTab, href: natsHrefs["nats.monitor"]! },
    "nats.server": { title: () => i18n.t(($) => $.server.title, { ns: "nats" }), renderTitle: () => i18n.t(($) => $.server.title, { ns: "nats" }), Component: ServerTab, href: natsHrefs["nats.server"]! },
    "nats.subscribe": { title: subscribeTitle, renderTitle: subscribeTitle, Component: SubscribeTab, href: natsHrefs["nats.subscribe"]! },
    "nats.publish": { title: publishTitle, renderTitle: publishTitle, Component: PublishTab, href: natsHrefs["nats.publish"]! },
    "nats.streams": { title: () => i18n.t(($) => $.term.streamsTitle, { ns: "nats" }), renderTitle: () => i18n.t(($) => $.term.streamsTitle, { ns: "nats" }), Component: StreamsTab, href: natsHrefs["nats.streams"]! },
    "nats.stream": { title: streamTitle, Component: StreamTab, href: natsHrefs["nats.stream"]! },
    "nats.consumer": { title: consumerTitle, Component: ConsumerTab, href: natsHrefs["nats.consumer"]! },
    "nats.kvs": { title: () => i18n.t(($) => $.term.keyValue, { ns: "nats" }), renderTitle: () => i18n.t(($) => $.term.keyValue, { ns: "nats" }), Component: KvBucketsTab, href: natsHrefs["nats.kvs"]! },
    "nats.kv": { title: kvTitle, Component: KvTab, href: natsHrefs["nats.kv"]! },
    "nats.objects": { title: () => i18n.t(($) => $.term.objectStore, { ns: "nats" }), renderTitle: () => i18n.t(($) => $.term.objectStore, { ns: "nats" }), Component: ObjectBucketsTab, href: natsHrefs["nats.objects"]! },
    "nats.object": { title: objectTitle, Component: ObjectTab, href: natsHrefs["nats.object"]! },
    "nats.services": { title: () => i18n.t(($) => $.term.servicesTitle, { ns: "nats" }), renderTitle: () => i18n.t(($) => $.term.servicesTitle, { ns: "nats" }), Component: ServicesTab, href: natsHrefs["nats.services"]! },
    "nats.schemas": { title: () => i18n.t(($) => $.term.schemas, { ns: "nats" }), renderTitle: () => i18n.t(($) => $.term.schemas, { ns: "nats" }), Component: SchemasTab, href: natsHrefs["nats.schemas"]! },
  },
  actions: [
    {
      id: "subscribe",
      get label() {
        return i18n.t(($) => $.action.palette.subscribe, { ns: "nats" });
      },
      keywords: ["nats", "tail", "live", "wildcard"],
      run({ openTab }) {
        openTab({ kind: "nats.subscribe", params: { subjects: [] }, title: i18n.t(($) => $.subscribe.title, { ns: "nats" }) });
      },
    },
    {
      id: "streams",
      get label() {
        return i18n.t(($) => $.action.palette.streams, { ns: "nats" });
      },
      keywords: ["nats", "jetstream", "stream", "consumer"],
      run({ openTab }) {
        openTab({ kind: "nats.streams", params: {}, title: i18n.t(($) => $.term.streamsTitle, { ns: "nats" }) });
      },
    },
    {
      id: "create-stream",
      get label() {
        return i18n.t(($) => $.action.palette.createStream, { ns: "nats" });
      },
      keywords: ["nats", "jetstream", "new stream"],
      run({ openTab }) {
        openTab({ kind: "nats.streams", params: { create: true }, title: i18n.t(($) => $.term.streamsTitle, { ns: "nats" }) });
      },
    },
    {
      id: "kv",
      get label() {
        return i18n.t(($) => $.action.palette.kv, { ns: "nats" });
      },
      keywords: ["nats", "key-value", "kv", "bucket"],
      run({ openTab }) {
        openTab({ kind: "nats.kvs", params: {}, title: i18n.t(($) => $.term.keyValue, { ns: "nats" }) });
      },
    },
    {
      id: "create-kv",
      get label() {
        return i18n.t(($) => $.action.palette.createKv, { ns: "nats" });
      },
      keywords: ["nats", "key-value", "kv", "new bucket"],
      run({ openTab }) {
        openTab({ kind: "nats.kvs", params: { create: true }, title: i18n.t(($) => $.term.keyValue, { ns: "nats" }) });
      },
    },
    {
      id: "objects",
      get label() {
        return i18n.t(($) => $.action.palette.objects, { ns: "nats" });
      },
      keywords: ["nats", "object store", "files", "bucket", "upload"],
      run({ openTab }) {
        openTab({ kind: "nats.objects", params: {}, title: i18n.t(($) => $.term.objectStore, { ns: "nats" }) });
      },
    },
    {
      id: "create-object-store",
      get label() {
        return i18n.t(($) => $.action.palette.createObjectStore, { ns: "nats" });
      },
      keywords: ["nats", "object store", "new bucket"],
      run({ openTab }) {
        openTab({ kind: "nats.objects", params: { create: true }, title: i18n.t(($) => $.term.objectStore, { ns: "nats" }) });
      },
    },
    {
      id: "services",
      get label() {
        return i18n.t(($) => $.action.palette.services, { ns: "nats" });
      },
      keywords: ["nats", "micro", "service", "$SRV", "ping", "stats"],
      run({ openTab }) {
        openTab({ kind: "nats.services", params: {}, title: i18n.t(($) => $.term.servicesTitle, { ns: "nats" }) });
      },
    },
    {
      id: "schemas",
      get label() {
        return i18n.t(($) => $.action.palette.schemas, { ns: "nats" });
      },
      keywords: ["nats", "decode", "codec", "protobuf", "avro", "json schema", "cbor", "mapping"],
      run({ openTab }) {
        openTab({ kind: "nats.schemas", params: {}, title: i18n.t(($) => $.term.schemas, { ns: "nats" }) });
      },
    },
    {
      id: "add-schema",
      get label() {
        return i18n.t(($) => $.action.palette.addSchema, { ns: "nats" });
      },
      keywords: ["nats", "protobuf", "proto", "avro", "json schema", "descriptor"],
      run({ openTab }) {
        openTab({ kind: "nats.schemas", params: { create: "schema" }, title: i18n.t(($) => $.term.schemas, { ns: "nats" }) });
      },
    },
    {
      id: "add-registry",
      get label() {
        return i18n.t(($) => $.action.palette.addRegistry, { ns: "nats" });
      },
      keywords: ["nats", "schema registry", "confluent", "apicurio", "redpanda", "wire format"],
      run({ openTab }) {
        openTab({ kind: "nats.schemas", params: { create: "registry" }, title: i18n.t(($) => $.term.schemas, { ns: "nats" }) });
      },
    },
    {
      id: "publish",
      get label() {
        return i18n.t(($) => $.action.palette.publish, { ns: "nats" });
      },
      keywords: ["nats", "send", "request", "reply"],
      run({ openTab }) {
        openTab({ kind: "nats.publish", params: {}, title: i18n.t(($) => $.publish.title, { ns: "nats" }) });
      },
    },
    {
      id: "monitor",
      get label() {
        return i18n.t(($) => $.action.palette.monitor, { ns: "nats" });
      },
      keywords: ["nats", "jetstream", "health", "lag", "pending", "dead letters"],
      run({ openTab }) {
        openTab({ kind: "nats.monitor", params: {}, title: monitorTitle() });
      },
    },
  ],
  async connect(client, record) {
    const out = await client.nats.connect({ profileId: record.id });
    return { connId: out.connId };
  },
  async disconnect(client, connId) {
    await client.nats.disconnect({ connId });
  },
};
