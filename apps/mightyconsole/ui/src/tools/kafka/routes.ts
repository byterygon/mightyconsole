// Kafka's places in the URL (DOC-21 §3.7), under /kafka/<profile name>/:
//
//   cluster                          the cluster and its brokers
//   topics                           the topics
//   topics/<topic>/<view>            a topic at a view: partitions, messages, configs
//   schemas                          local schemas, mappings and the Schema Registry
//   produce                          the Composer (its topic stays in the tab, as NATS publish's subject)
//   groups                           the consumer groups
//   groups/<group>/offsets           a group: its members, offsets and lag
//   registry                         the Schema Registry: its subjects and global level
//   registry/<subject>/schema        a subject: its versions, schema and level
//
// Every place ends with a view word, so a topic like `orders.created` never ends a URL and never
// looks like a file name. No payload goes into a URL.
import type { AnyRoute } from "@tanstack/react-router";
import { type SiblingContext, type SiblingList, levelRoute, path, placeRoute, str } from "@/app/router";
import { viewOf } from "@/app/tab-view";
import { i18n } from "@/i18n/i18n";
import type { PlaceHref } from "../types";
import { TOPIC_VIEWS } from "./TopicTab";

/** The topic segment's siblings: the profile's topics, internal ones left out. */
export async function topicSiblings({ profile, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.routes.notConnected, { ns: "kafka" }));
  const list = await client.kafka.topics.list({ connId, includeInternal: false });
  return {
    heading: i18n.t(($) => $.routes.topicsOf, { ns: "kafka", profile: profile.name }),
    items: [...list].sort((a, b) => a.name.localeCompare(b.name)).map((x) => ({ label: x.name, params: { topic: x.name } })),
    all: { label: i18n.t(($) => $.routes.allTopics, { ns: "kafka" }), place: { kind: "kafka.topics", params: {} } },
  };
}

/** The subject segment's siblings: the registry's subjects. */
export async function subjectSiblings({ profile, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.routes.notConnected, { ns: "kafka" }));
  const list = await client.kafka.registry.subjects({ connId });
  return {
    heading: i18n.t(($) => $.routes.subjectsOf, { ns: "kafka", profile: profile.name }),
    items: list.map((s) => ({ label: s.subject, params: { subject: s.subject } })),
    all: { label: i18n.t(($) => $.routes.allSubjects, { ns: "kafka" }), place: { kind: "kafka.registry", params: {} } },
  };
}

/** The group segment's siblings: the profile's consumer groups. */
export async function groupSiblings({ profile, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.routes.notConnected, { ns: "kafka" }));
  const list = await client.kafka.groups.list({ connId, topic: null });
  return {
    heading: i18n.t(($) => $.routes.groupsOf, { ns: "kafka", profile: profile.name }),
    items: list.groups.map((g) => ({ label: g.groupId, params: { group: g.groupId } })),
    all: { label: i18n.t(($) => $.routes.allGroups, { ns: "kafka" }), place: { kind: "kafka.groups", params: {} } },
  };
}

export const kafkaHrefs: Record<string, (params: Record<string, unknown>) => PlaceHref | null> = {
  "kafka.cluster": () => ({ path: "cluster" }),
  "kafka.topics": () => ({ path: "topics" }),
  "kafka.schemas": () => ({ path: "schemas" }),
  "kafka.produce": () => ({ path: "produce" }),
  "kafka.groups": () => ({ path: "groups" }),
  "kafka.registry": () => ({ path: "registry" }),
  "kafka.subject": (p) => (str(p["subject"]) ? { path: path("registry", str(p["subject"]), "schema") } : null),
  "kafka.group": (p) => (str(p["groupId"]) ? { path: path("groups", str(p["groupId"]), "offsets") } : null),
  "kafka.topic": (p) => (str(p["topic"]) ? { path: path("topics", str(p["topic"]), viewOf(p, TOPIC_VIEWS, "partitions")) } : null),
};

const viewLabel = (view: (typeof TOPIC_VIEWS)[number]) => {
  switch (view) {
    case "partitions":
      return i18n.t(($) => $.topics.partitions, { ns: "kafka" });
    case "messages":
      return i18n.t(($) => $.topic.messages, { ns: "kafka" });
    case "configs":
      return i18n.t(($) => $.topic.configs, { ns: "kafka" });
    case "consumers":
      return i18n.t(($) => $.topic.consumers, { ns: "kafka" });
  }
};

export function kafkaRoutes(parent: AnyRoute): AnyRoute[] {
  const topic = (p: Record<string, string>) => p["topic"] ?? "";
  return [
    placeRoute(parent, "registry", () => i18n.t(($) => $.registry.title, { ns: "kafka" }), () => ({ kind: "kafka.registry", params: {} }), {
      children: (registry) => [levelRoute(registry, "$subject", (p) => p["subject"] ?? "", (level) => [placeRoute(level, "schema", () => i18n.t(($) => $.registry.schema, { ns: "kafka" }), (p) => ({ kind: "kafka.subject", params: { subject: p["subject"] ?? "" } }))], subjectSiblings)],
    }),
    placeRoute(parent, "groups", () => i18n.t(($) => $.groups.title, { ns: "kafka" }), () => ({ kind: "kafka.groups", params: {} }), {
      children: (groups) => [levelRoute(groups, "$group", (p) => p["group"] ?? "", (level) => [placeRoute(level, "offsets", () => i18n.t(($) => $.group.offsets, { ns: "kafka" }), (p) => ({ kind: "kafka.group", params: { groupId: p["group"] ?? "" } }))], groupSiblings)],
    }),
    placeRoute(parent, "produce", () => i18n.t(($) => $.produce.title, { ns: "kafka" }), () => ({ kind: "kafka.produce", params: {} })),
    placeRoute(parent, "schemas", () => i18n.t(($) => $.schemas.title, { ns: "kafka" }), () => ({ kind: "kafka.schemas", params: {} })),
    placeRoute(parent, "cluster", () => i18n.t(($) => $.cluster.title, { ns: "kafka" }), () => ({ kind: "kafka.cluster", params: {} })),
    placeRoute(parent, "topics", () => i18n.t(($) => $.topics.title, { ns: "kafka" }), () => ({ kind: "kafka.topics", params: {} }), {
      children: (topics) => [levelRoute(topics, "$topic", topic, (level) => TOPIC_VIEWS.map((view) => placeRoute(level, view, () => viewLabel(view), (p) => ({ kind: "kafka.topic", params: { topic: topic(p), view } }))), topicSiblings)],
    }),
  ];
}
