// Kafka's places in the URL (DOC-21 §3.7), under /kafka/<profile name>/:
//
//   cluster                          the cluster and its brokers
//   topics                           the topics
//   topics/<topic>/<view>            a topic at a view: partitions, messages, configs
//   schemas                          local schemas, mappings and the Schema Registry
//   produce                          the Composer (its topic stays in the tab, as NATS publish's subject)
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

export const kafkaHrefs: Record<string, (params: Record<string, unknown>) => PlaceHref | null> = {
  "kafka.cluster": () => ({ path: "cluster" }),
  "kafka.topics": () => ({ path: "topics" }),
  "kafka.schemas": () => ({ path: "schemas" }),
  "kafka.produce": () => ({ path: "produce" }),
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
  }
};

export function kafkaRoutes(parent: AnyRoute): AnyRoute[] {
  const topic = (p: Record<string, string>) => p["topic"] ?? "";
  return [
    placeRoute(parent, "produce", () => i18n.t(($) => $.produce.title, { ns: "kafka" }), () => ({ kind: "kafka.produce", params: {} })),
    placeRoute(parent, "schemas", () => i18n.t(($) => $.schemas.title, { ns: "kafka" }), () => ({ kind: "kafka.schemas", params: {} })),
    placeRoute(parent, "cluster", () => i18n.t(($) => $.cluster.title, { ns: "kafka" }), () => ({ kind: "kafka.cluster", params: {} })),
    placeRoute(parent, "topics", () => i18n.t(($) => $.topics.title, { ns: "kafka" }), () => ({ kind: "kafka.topics", params: {} }), {
      children: (topics) => [levelRoute(topics, "$topic", topic, (level) => TOPIC_VIEWS.map((view) => placeRoute(level, view, () => viewLabel(view), (p) => ({ kind: "kafka.topic", params: { topic: topic(p), view } }))), topicSiblings)],
    }),
  ];
}
