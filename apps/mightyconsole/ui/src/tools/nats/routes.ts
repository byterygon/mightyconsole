// NATS's places in the URL (DOC-21 §3.7, TSK-85), under /nats/<profile name>/:
//
//   monitor                                       the Monitor (DOC-28)
//   server                                        the Server screen
//   subscribe?subjects=<a b>&queue=<group>        Subscribe (subjects joined by spaces, which a subject never holds)
//   publish, request                              Publish, in its two modes (the form stays in the tab)
//   streams                                       the streams
//   streams/<stream>/<view>                       a stream at a view: info, counters, schedules, messages, consumers, config
//   streams/<stream>/consumers/<consumer>/overview
//                                                 a consumer (dead-letters: its Dead letters, DOC-28 §3.7)
//   kv                                            the KV buckets
//   kv/<bucket>/<view>                            a bucket at a view: keys, watch
//   objects                                       the object stores
//   objects/<bucket>/<view>                       an object store at a view: objects, watch
//   services, schemas                             Services and Schemas
//
// Every place ends with a view word, so a subject or a stream like `orders.created` never ends a URL
// and never looks like a file name. No payload, header or form value goes into a URL.
import type { AnyRoute } from "@tanstack/react-router";
import { type SiblingContext, type SiblingList, SEARCH_MAX, levelRoute, path, placeRoute, shortSearch, str, stringSearch } from "@/app/router";
import { viewOf } from "@/app/tab-view";
import type { PlaceHref } from "../types";
import { KV_VIEWS } from "./KvTab";
import { OBJECT_VIEWS } from "./ObjectTab";
import { STREAM_VIEWS } from "./StreamTab";
import { isBackingStream } from "./tree-data";
import { i18n } from "@/i18n/i18n";

/** The stream segment's siblings: the profile's streams (KV and object store backing streams left out). */
export async function streamSiblings({ profile, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.routes.notConnected, { ns: "nats" }));
  const list = await client.nats.js.streams.list({ connId, subject: null });
  return {
    heading: i18n.t(($) => $.routes.streamsOf, { ns: "nats", profile: profile.name }),
    items: list.filter((s) => !isBackingStream(s)).map((s) => ({ label: s.name, params: { stream: s.name } })),
    all: { label: i18n.t(($) => $.routes.allStreams, { ns: "nats" }), place: { kind: "nats.streams", params: {} } },
  };
}

/** The consumer segment's siblings: the stream's consumers. */
export async function consumerSiblings({ params, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.routes.notConnected, { ns: "nats" }));
  const stream = params["stream"] ?? "";
  const list = await client.nats.js.consumers.list({ connId, stream });
  return {
    heading: i18n.t(($) => $.routes.consumersOf, { ns: "nats", stream }),
    items: list.map((c) => ({ label: c.name, params: { consumer: c.name } })),
    all: { label: i18n.t(($) => $.routes.allConsumers, { ns: "nats" }), place: { kind: "nats.stream", params: { stream, view: "consumers" } } },
  };
}

/** A KV bucket segment's siblings: the profile's buckets. */
export async function kvSiblings({ profile, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.routes.notConnected, { ns: "nats" }));
  const list = await client.nats.kv.buckets.list({ connId });
  return {
    heading: i18n.t(($) => $.routes.kvBucketsOf, { ns: "nats", profile: profile.name }),
    items: list.map((b) => ({ label: b.bucket, params: { bucket: b.bucket } })),
    all: { label: i18n.t(($) => $.routes.allBuckets, { ns: "nats" }), place: { kind: "nats.kvs", params: {} } },
  };
}

/** An object store segment's siblings: the profile's object stores. */
export async function objectStoreSiblings({ profile, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw new Error(i18n.t(($) => $.routes.notConnected, { ns: "nats" }));
  const list = await client.nats.obj.buckets.list({ connId });
  return {
    heading: i18n.t(($) => $.routes.objectStoresOf, { ns: "nats", profile: profile.name }),
    items: list.map((b) => ({ label: b.bucket, params: { bucket: b.bucket } })),
    all: { label: i18n.t(($) => $.routes.allObjectStores, { ns: "nats" }), place: { kind: "nats.objects", params: {} } },
  };
}

/** Subscribe's subjects as one search value, or nothing when they would not fit. */
function subjectsSearch(value: unknown): string | undefined {
  const subjects = Array.isArray(value) ? value.filter((s): s is string => typeof s === "string" && s !== "") : [];
  const joined = subjects.join(" ");
  return joined.length <= SEARCH_MAX ? shortSearch(joined) : undefined;
}

/** Each tab kind's URL. */
export const natsHrefs: Record<string, (params: Record<string, unknown>) => PlaceHref | null> = {
  "nats.monitor": () => ({ path: "monitor" }),
  "nats.server": () => ({ path: "server" }),
  "nats.subscribe": (p) => {
    const subjects = subjectsSearch(p["subjects"]);
    const queue = shortSearch(p["queueGroup"]);
    const search = { ...(subjects ? { subjects } : {}), ...(subjects && queue ? { queue } : {}) };
    return { path: "subscribe", ...(Object.keys(search).length > 0 ? { search } : {}) };
  },
  "nats.publish": (p) => ({ path: p["mode"] === "request" ? "request" : "publish" }),
  "nats.streams": () => ({ path: "streams" }),
  "nats.stream": (p) => {
    const stream = str(p["stream"]);
    if (!stream) return null;
    // Tabs saved before the routes kept the view as `section`.
    const view = viewOf(p, STREAM_VIEWS, viewOf({ view: p["section"] }, STREAM_VIEWS, "info"));
    return { path: path("streams", stream, view) };
  },
  "nats.consumer": (p) => (str(p["stream"]) && str(p["consumer"]) ? { path: path("streams", str(p["stream"]), "consumers", str(p["consumer"]), p["view"] === "deadLetters" ? "dead-letters" : "overview") } : null),
  "nats.kvs": () => ({ path: "kv" }),
  "nats.kv": (p) => {
    const bucket = str(p["bucket"]);
    if (!bucket) return null;
    return { path: path("kv", bucket, viewOf(p, KV_VIEWS, viewOf({ view: p["section"] }, KV_VIEWS, "keys"))) };
  },
  "nats.objects": () => ({ path: "objects" }),
  "nats.object": (p) => (str(p["bucket"]) ? { path: path("objects", str(p["bucket"]), viewOf(p, OBJECT_VIEWS, "objects")) } : null),
  "nats.services": () => ({ path: "services" }),
  "nats.schemas": () => ({ path: "schemas" }),
};

function streamViewLabel(view: (typeof STREAM_VIEWS)[number]): string {
  switch (view) {
    case "info":
      return i18n.t(($) => $.term.info, { ns: "nats" });
    case "counters":
      return i18n.t(($) => $.counters.tab, { ns: "nats" });
    case "schedules":
      return i18n.t(($) => $.schedules.title, { ns: "nats" });
    case "messages":
      return i18n.t(($) => $.term.messagesTitle, { ns: "nats" });
    case "consumers":
      return i18n.t(($) => $.term.consumersTitle, { ns: "nats" });
    case "config":
      return i18n.t(($) => $.field.configuration, { ns: "nats" });
  }
}
const kvViewLabel = (view: (typeof KV_VIEWS)[number]) => (view === "keys" ? i18n.t(($) => $.term.keysTitle, { ns: "nats" }) : i18n.t(($) => $.term.watchTitle, { ns: "nats" }));

const objectViewLabel = (view: (typeof OBJECT_VIEWS)[number]) => (view === "objects" ? i18n.t(($) => $.term.objectsTitle, { ns: "nats" }) : i18n.t(($) => $.term.watchTitle, { ns: "nats" }));

/** The routes giving those places back. */
export function natsRoutes(parent: AnyRoute): AnyRoute[] {
  const stream = (p: Record<string, string>) => p["stream"] ?? "";
  const bucket = (p: Record<string, string>) => p["bucket"] ?? "";
  return [
    placeRoute(parent, "monitor", () => i18n.t(($) => $.monitor.title, { ns: "nats" }), () => ({ kind: "nats.monitor", params: {} })),
    placeRoute(parent, "server", () => i18n.t(($) => $.server.title, { ns: "nats" }), () => ({ kind: "nats.server", params: {} })),
    placeRoute(
      parent,
      "subscribe",
      () => i18n.t(($) => $.subscribe.title, { ns: "nats" }),
      (_p, search) => {
        const subjects = str(search["subjects"]).split(" ").filter((s) => s !== "");
        const queue = subjects.length > 0 ? str(search["queue"]) : "";
        return { kind: "nats.subscribe", params: { subjects, ...(queue ? { queueGroup: queue } : {}) } };
      },
      { validateSearch: stringSearch("subjects", "queue") },
    ),
    placeRoute(parent, "publish", () => i18n.t(($) => $.publish.title, { ns: "nats" }), () => ({ kind: "nats.publish", params: {} })),
    placeRoute(parent, "request", () => i18n.t(($) => $.publish.request, { ns: "nats" }), () => ({ kind: "nats.publish", params: { mode: "request" } })),
    placeRoute(parent, "streams", () => i18n.t(($) => $.term.streamsTitle, { ns: "nats" }), () => ({ kind: "nats.streams", params: {} }), {
      children: (streams) => [
        levelRoute(
          streams,
          "$stream",
          stream,
          (level) =>
            STREAM_VIEWS.map((view) =>
              placeRoute(level, view, () => streamViewLabel(view), (p) => ({ kind: "nats.stream", params: { stream: stream(p), view } }), {
                ...(view === "consumers"
                  ? {
                      children: (consumers: AnyRoute) => [
                        levelRoute(
                          consumers,
                          "$consumer",
                          (p) => p["consumer"] ?? "",
                          (consumer) => [
                            placeRoute(consumer, "overview", () => i18n.t(($) => $.routes.overview, { ns: "nats" }), (p) => ({ kind: "nats.consumer", params: { stream: stream(p), consumer: p["consumer"] ?? "" } })),
                            placeRoute(consumer, "dead-letters", () => i18n.t(($) => $.deadLetters.title, { ns: "nats" }), (p) => ({ kind: "nats.consumer", params: { stream: stream(p), consumer: p["consumer"] ?? "", view: "deadLetters" } })),
                          ],
                          consumerSiblings,
                        ),
                      ],
                    }
                  : {}),
              }),
            ),
          streamSiblings,
        ),
      ],
    }),
    placeRoute(parent, "kv", () => i18n.t(($) => $.term.keyValue, { ns: "nats" }), () => ({ kind: "nats.kvs", params: {} }), {
      children: (kv) => [
        levelRoute(kv, "$bucket", bucket, (level) => KV_VIEWS.map((view) => placeRoute(level, view, () => kvViewLabel(view), (p) => ({ kind: "nats.kv", params: { bucket: bucket(p), view } }))), kvSiblings),
      ],
    }),
    placeRoute(parent, "objects", () => i18n.t(($) => $.term.objectStore, { ns: "nats" }), () => ({ kind: "nats.objects", params: {} }), {
      children: (objects) => [levelRoute(objects, "$bucket", bucket, (level) => OBJECT_VIEWS.map((view) => placeRoute(level, view, () => objectViewLabel(view), (p) => ({ kind: "nats.object", params: { bucket: bucket(p), view } }))), objectStoreSiblings)],
    }),
    placeRoute(parent, "services", () => i18n.t(($) => $.term.servicesTitle, { ns: "nats" }), () => ({ kind: "nats.services", params: {} })),
    placeRoute(parent, "schemas", () => i18n.t(($) => $.term.schemas, { ns: "nats" }), () => ({ kind: "nats.schemas", params: {} })),
  ];
}
