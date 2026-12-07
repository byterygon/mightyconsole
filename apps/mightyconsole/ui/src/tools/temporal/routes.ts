// Temporal's places in the URL (DOC-21 §3.7), under /temporal/<profile name>/:
//
//   namespaces                                     the cluster's namespaces
//   <namespace>/workflows?q=<query>                a namespace's workflows (a query up to 200 characters)
//   <namespace>/activities?q=<query>               a namespace's standalone activities
//   <namespace>/activities/<activity id>/overview?run=<run id>
//                                                  a standalone activity
//   <namespace>/workflows/<workflow id>/<view>?run=<run id>
//                                                  a workflow at a section: timeline, history, relations, input,
//                                                  pending, queries, stack
//   <namespace>/schedules                          schedules
//   <namespace>/schedules/<schedule id>/overview   a schedule
//   <namespace>/task-queues                        task queues
//   <namespace>/task-queues/<name>/overview        a task queue
//   <namespace>/workers                            workers
import type { AnyRoute } from "@tanstack/react-router";
import { type SiblingContext, type SiblingList, levelRoute, path, placeRoute, shortSearch, str, stringSearch } from "@/app/router";
import { viewOf } from "@/app/tab-view";
import type { PlaceHref } from "../types";
import { i18n } from "@/i18n/i18n";
import { statusLabel } from "./format";
import { namespaceOf } from "./profile";
import { orderNamespaces } from "./tree-data";
import { WORKFLOW_VIEWS } from "./WorkflowTab";

const notConnected = () => new Error(i18n.t(($) => $.siblings.connectFirst, { ns: "temporal" }));
/** How many recent workflows a workflow segment lists beside it. */
export const RECENT_WORKFLOWS = 20;

/** The namespace segment's siblings: the cluster's namespaces (DOC-21 §3.7). */
export async function namespaceSiblings({ profile, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw notConnected();
  const list = await client.temporal.namespaces.list({ connId });
  return {
    heading: i18n.t(($) => $.siblings.namespacesOf, { ns: "temporal", profile: profile.name }),
    items: orderNamespaces(list.map((n) => n.name), namespaceOf(profile)).map((name) => ({ label: name, params: { namespace: name } })),
    all: { label: i18n.t(($) => $.siblings.allNamespaces, { ns: "temporal" }), place: { kind: "temporal.namespaces", params: {} } },
  };
}

/** The workflow segment's siblings: the namespace's most recent workflows; the run is dropped. */
export async function workflowSiblings({ params, client, connId }: SiblingContext): Promise<SiblingList> {
  if (!connId) throw notConnected();
  const namespace = params["namespace"] ?? "default";
  const out = await client.temporal.workflows.list({ connId, namespace, query: null, pageSize: RECENT_WORKFLOWS, nextPageToken: null });
  const seen = new Set<string>();
  const items = out.executions.filter((w) => !seen.has(w.workflowId) && seen.add(w.workflowId));
  return {
    heading: i18n.t(($) => $.siblings.recentIn, { ns: "temporal", namespace }),
    items: items.map((w) => ({ label: w.workflowId, description: statusLabel(w.status), params: { workflowId: w.workflowId }, search: { run: undefined } })),
    all: { label: i18n.t(($) => $.siblings.allWorkflows, { ns: "temporal" }), place: { kind: "temporal.workflows", params: { namespace, query: "" } } },
  };
}

const nsOf = (params: Record<string, unknown>) => str(params["namespace"]) || "default";

/** Each tab kind's URL. */
export const temporalHrefs: Record<string, (params: Record<string, unknown>) => PlaceHref | null> = {
  "temporal.namespaces": () => ({ path: "namespaces" }),
  "temporal.workers": (p) => ({ path: path(nsOf(p), "workers") }),
  "temporal.workflows": (p) => {
    const q = shortSearch(p["query"]);
    return { path: path(nsOf(p), "workflows"), ...(q ? { search: { q } } : {}) };
  },
  "temporal.workflow": (p) => {
    const workflowId = str(p["workflowId"]);
    if (!workflowId) return null;
    const run = str(p["runId"]);
    return { path: path(nsOf(p), "workflows", workflowId, viewOf(p, WORKFLOW_VIEWS, "timeline")), ...(run ? { search: { run } } : {}) };
  },
  "temporal.activities": (p) => {
    const q = shortSearch(p["query"]);
    return { path: path(nsOf(p), "activities"), ...(q ? { search: { q } } : {}) };
  },
  "temporal.activity": (p) => {
    const activityId = str(p["activityId"]);
    if (!activityId) return null;
    const run = str(p["runId"]);
    return { path: path(nsOf(p), "activities", activityId, "overview"), ...(run ? { search: { run } } : {}) };
  },
  "temporal.schedules": (p) => ({ path: path(nsOf(p), "schedules") }),
  "temporal.schedule": (p) => (str(p["scheduleId"]) ? { path: path(nsOf(p), "schedules", str(p["scheduleId"]), "overview") } : null),
  "temporal.taskQueue": (p) => (str(p["name"]) ? { path: path(nsOf(p), "task-queues", str(p["name"]), "overview") } : { path: path(nsOf(p), "task-queues") }),
};

const VIEW_LABELS: Record<(typeof WORKFLOW_VIEWS)[number], () => string> = {
  timeline: () => i18n.t(($) => $.view.timeline, { ns: "temporal" }),
  history: () => i18n.t(($) => $.view.history, { ns: "temporal" }),
  relations: () => i18n.t(($) => $.view.relations, { ns: "temporal" }),
  input: () => i18n.t(($) => $.view.input, { ns: "temporal" }),
  pending: () => i18n.t(($) => $.view.pending, { ns: "temporal" }),
  queries: () => i18n.t(($) => $.view.queries, { ns: "temporal" }),
  stack: () => i18n.t(($) => $.view.stack, { ns: "temporal" }),
};
const overview = () => i18n.t(($) => $.nav.overview, { ns: "temporal" });

/** The routes giving those places back. */
export function temporalRoutes(parent: AnyRoute): AnyRoute[] {
  const ns = (p: Record<string, string>) => p["namespace"] ?? "default";
  return [
    placeRoute(parent, "namespaces", () => i18n.t(($) => $.nav.namespaces, { ns: "temporal" }), () => ({ kind: "temporal.namespaces", params: {} })),
    levelRoute(parent, "$namespace", ns, (namespace) => [
      placeRoute(namespace, "workers", () => i18n.t(($) => $.nav.workers, { ns: "temporal" }), (p) => ({ kind: "temporal.workers", params: { namespace: ns(p) } })),
      placeRoute(namespace, "workflows", () => i18n.t(($) => $.nav.workflows, { ns: "temporal" }), (p, search) => ({ kind: "temporal.workflows", params: { namespace: ns(p), query: str(search["q"]) } }), {
        validateSearch: stringSearch("q"),
        children: (workflows) => [
          levelRoute(
            workflows,
            "$workflowId",
            (p) => p["workflowId"] ?? "",
            (workflow) =>
              WORKFLOW_VIEWS.map((view) =>
                placeRoute(
                  workflow,
                  view,
                  VIEW_LABELS[view],
                  (p, search) => ({ kind: "temporal.workflow", params: { namespace: ns(p), workflowId: p["workflowId"] ?? "", ...(search["run"] ? { runId: str(search["run"]) } : {}), view } }),
                  { validateSearch: stringSearch("run") },
                ),
              ),
            workflowSiblings,
          ),
        ],
      }),
      placeRoute(namespace, "activities", () => i18n.t(($) => $.nav.activities, { ns: "temporal" }), (p, search) => ({ kind: "temporal.activities", params: { namespace: ns(p), query: str(search["q"]) } }), {
        validateSearch: stringSearch("q"),
        children: (activities) => [
          levelRoute(activities, "$activityId", (p) => p["activityId"] ?? "", (activity) => [
            placeRoute(
              activity,
              "overview",
              overview,
              (p, search) => ({ kind: "temporal.activity", params: { namespace: ns(p), activityId: p["activityId"] ?? "", ...(search["run"] ? { runId: str(search["run"]) } : {}) } }),
              { validateSearch: stringSearch("run") },
            ),
          ]),
        ],
      }),
      placeRoute(namespace, "schedules", () => i18n.t(($) => $.nav.schedules, { ns: "temporal" }), (p) => ({ kind: "temporal.schedules", params: { namespace: ns(p) } }), {
        children: (schedules) => [
          levelRoute(schedules, "$scheduleId", (p) => p["scheduleId"] ?? "", (schedule) => [
            placeRoute(schedule, "overview", overview, (p) => ({ kind: "temporal.schedule", params: { namespace: ns(p), scheduleId: p["scheduleId"] ?? "" } })),
          ]),
        ],
      }),
      placeRoute(namespace, "task-queues", () => i18n.t(($) => $.nav.taskQueues, { ns: "temporal" }), (p) => ({ kind: "temporal.taskQueue", params: { namespace: ns(p), name: "" } }), {
        children: (queues) => [
          levelRoute(queues, "$name", (p) => p["name"] ?? "", (queue) => [
            placeRoute(queue, "overview", overview, (p) => ({ kind: "temporal.taskQueue", params: { namespace: ns(p), name: p["name"] ?? "" } })),
          ]),
        ],
      }),
    ], namespaceSiblings),
  ];
}
