// The API tool's places in the URL (DOC-21 §3.7, DOC-30 §3.17.5), under /api/<profile name>/:
//
//   overview                         the API's page
//   changes                          the change log
//   history                          my sends
//   graphql                          the GraphQL schema and what changed in it
//   docs                             the spec read like Swagger UI
//   drift                            where responses differed from the spec
//   cleanup                          my requests to clean up
//   scripts                          the API's own scripts and rules
//   runs                             my runs
//   trash                            what I deleted, for 30 days
//   samples                          every sample of the API
//   endpoints/<key>/request          an endpoint's request (the key is `GET /users/{}`, encoded)
//   endpoints/<key>/samples          an endpoint's samples
//   samples/<id>/sample              one sample, read-only
//
// A link opens for anyone who may read the API. My own requests have no link of their own yet
// (DOC-30 OQ 37 needs a server procedure that reads another person's request), and nothing a
// person typed goes into a URL.
import type { AnyRoute } from "@tanstack/react-router";
import { levelRoute, path, placeRoute, str } from "@/app/router";
import { i18n } from "@/i18n/i18n";
import type { PlaceHref } from "../types";

const t = i18n.t;

export const apiHrefs: Record<string, (params: Record<string, unknown>) => PlaceHref | null> = {
  "api.overview": () => ({ path: "overview" }),
  "api.history": () => ({ path: "history" }),
  "api.changes": () => ({ path: "changes" }),
  "api.graphql": () => ({ path: "graphql" }),
  "api.docs": () => ({ path: "docs" }),
  "api.drift": () => ({ path: "drift" }),
  "api.cleanup": () => ({ path: "cleanup" }),
  "api.scripts": () => ({ path: "scripts" }),
  "api.runs": () => ({ path: "runs" }),
  "api.trash": () => ({ path: "trash" }),
  // A request that is mine has no link; an endpoint's request does.
  "api.request": (p) => (str(p["endpoint"]) && !str(p["request"]) && !str(p["history"]) ? { path: path("endpoints", str(p["endpoint"]), "request") } : null),
  "api.samples": (p) => (str(p["endpoint"]) ? { path: path("endpoints", str(p["endpoint"]), "samples") } : { path: "samples" }),
  "api.sample": (p) => (str(p["sample"]) ? { path: path("samples", str(p["sample"]), "sample") } : null),
};

/** An endpoint key in words: `GET /users/{}`. */
const keyOf = (p: Record<string, string>) => p["endpoint"] ?? "";

export function apiRoutes(parent: AnyRoute): AnyRoute[] {
  return [
    placeRoute(parent, "overview", () => t(($) => $.tree.overview, { ns: "api" }), () => ({ kind: "api.overview", params: {} })),
    placeRoute(parent, "changes", () => t(($) => $.changes.tab, { ns: "api" }), () => ({ kind: "api.changes", params: {} })),
    placeRoute(parent, "history", () => t(($) => $.history.tab, { ns: "api" }), () => ({ kind: "api.history", params: {} })),
    levelRoute(parent, "endpoints", () => t(($) => $.routes.endpoints, { ns: "api" }), (endpoints) => [
      levelRoute(endpoints, "$endpoint", keyOf, (level) => [
        placeRoute(level, "request", () => t(($) => $.routes.request, { ns: "api" }), (p) => ({ kind: "api.request", params: { endpoint: keyOf(p) } })),
        placeRoute(level, "samples", () => t(($) => $.sample.title, { ns: "api" }), (p) => ({ kind: "api.samples", params: { endpoint: keyOf(p) } })),
      ]),
    ]),
    placeRoute(parent, "graphql", () => t(($) => $.graphql.page, { ns: "api" }), () => ({ kind: "api.graphql", params: {} })),
    placeRoute(parent, "docs", () => t(($) => $.docs.tab, { ns: "api" }), () => ({ kind: "api.docs", params: {} })),
    placeRoute(parent, "drift", () => t(($) => $.drift.tab, { ns: "api" }), () => ({ kind: "api.drift", params: {} })),
    placeRoute(parent, "cleanup", () => t(($) => $.cleanup.tab, { ns: "api" }), () => ({ kind: "api.cleanup", params: {} })),
    placeRoute(parent, "scripts", () => t(($) => $.scripts.title, { ns: "api" }), () => ({ kind: "api.scripts", params: {} })),
    placeRoute(parent, "runs", () => t(($) => $.run.tab, { ns: "api" }), () => ({ kind: "api.runs", params: {} })),
    placeRoute(parent, "trash", () => t(($) => $.trash.tab, { ns: "api" }), () => ({ kind: "api.trash", params: {} })),
    placeRoute(parent, "samples", () => t(($) => $.sample.title, { ns: "api" }), () => ({ kind: "api.samples", params: {} }), {
      children: (samples) => [levelRoute(samples, "$sample", (p) => p["sample"] ?? "", (level) => [placeRoute(level, "sample", () => t(($) => $.routes.sample, { ns: "api" }), (p) => ({ kind: "api.sample", params: { sample: p["sample"] ?? "" } }))])],
    }),
  ];
}
