// Routing (DOC-21 §3.7, TSK-101) on a memory history: each routed tab kind's URL gives its place
// back through the real route tree; a tab's own back and forward history (50 steps, migration of
// version 1 tabs); the URL follows the active tab; a URL that arrives opens or focuses its tab, a
// missing profile is named; Alt+Left and Alt+Right, the history's Back and Forward and the mouse's
// buttons move the active tab; a step of a closed tab reopens it; the history survives a reload.
import { type RouterHistory, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, describe, expect, test } from "vitest";
import { App } from "@/app/App";
import { ServicesContext } from "@/app/client";
import { buildRouteTree, createAppRouter, placeHref, readRouterConfig, targetOf, webSocketUrl } from "@/app/router";
import { StoreProvider, TABS_VERSION, loadPersisted } from "@/app/store";
import { TAB_HISTORY_LIMIT, goTab, initialHistory, migrateTab, pushPlace, replacePlace } from "@/app/tab-history";
import type { ProfileRecord } from "@/profiles/record";
import { echoTool } from "@/tools/echo";
import { TOOLS } from "@/tools/registry";
import type { TabPlace, TabProps, TabRecord, ToolModule } from "@/tools/types";
import { placeRoute } from "@/app/router";
import { createFakeServices } from "./support/fake-services";
import { act, byRole, byText, cleanup, click, key, render, settle, waitFor } from "./support/render";

afterEach(() => cleanup());

// --- URLs ----------------------------------------------------------------------------------------

function parse(router: ReturnType<typeof createAppRouter>, href: string) {
  const [pathname = "/", search = ""] = href.split("?");
  return router.parseLocation({ href, pathname, search: search ? `?${search}` : "", hash: "", state: { __TSR_index: 0 } });
}

describe("URLs (DOC-21 §3.7)", () => {
  const router = createAppRouter(TOOLS, () => null, createMemoryHistory({ initialEntries: ["/"] }), { mode: "memory", basePath: "" });
  const profile = { name: "prod.eu/1" };
  const tool = (id: string) => TOOLS.find((t) => t.id === id)!;
  const cases: { tool: string; place: Omit<TabPlace, "title">; href: string; back?: Record<string, unknown> }[] = [
    { tool: "echo", place: { kind: "echo.ping", params: {} }, href: "/echo/prod.eu%2F1/ping" },
    { tool: "echo", place: { kind: "echo.ticks", params: {} }, href: "/echo/prod.eu%2F1/ticks" },
    { tool: "echo", place: { kind: "echo.messages", params: {} }, href: "/echo/prod.eu%2F1/messages" },
    { tool: "echo", place: { kind: "echo.compose", params: {} }, href: "/echo/prod.eu%2F1/compose" },
    { tool: "temporal", place: { kind: "temporal.namespaces", params: {} }, href: "/temporal/prod.eu%2F1/namespaces" },
    { tool: "temporal", place: { kind: "temporal.workflows", params: { namespace: "orders", query: "" } }, href: "/temporal/prod.eu%2F1/orders/workflows" },
    {
      tool: "temporal",
      place: { kind: "temporal.workflows", params: { namespace: "orders", query: "ExecutionStatus = 'Running'" } },
      href: "/temporal/prod.eu%2F1/orders/workflows?q=ExecutionStatus+%3D+%27Running%27",
    },
    // A namespace called like a static segment still reaches its own routes.
    { tool: "temporal", place: { kind: "temporal.workers", params: { namespace: "namespaces" } }, href: "/temporal/prod.eu%2F1/namespaces/workers" },
    {
      tool: "temporal",
      place: { kind: "temporal.workflow", params: { namespace: "orders", workflowId: "order:48213/a.b", runId: "7f0c", view: "history" } },
      href: "/temporal/prod.eu%2F1/orders/workflows/order%3A48213%2Fa.b/history?run=7f0c",
    },
    // A workflow opened from a list has no view yet: its URL shows the first section.
    {
      tool: "temporal",
      place: { kind: "temporal.workflow", params: { namespace: "orders", workflowId: "w1" } },
      href: "/temporal/prod.eu%2F1/orders/workflows/w1/timeline",
      back: { namespace: "orders", workflowId: "w1", view: "timeline" },
    },
    { tool: "temporal", place: { kind: "temporal.activities", params: { namespace: "orders", query: "" } }, href: "/temporal/prod.eu%2F1/orders/activities" },
    {
      tool: "temporal",
      place: { kind: "temporal.activity", params: { namespace: "orders", activityId: "reindex:a/1", runId: "01a1" } },
      href: "/temporal/prod.eu%2F1/orders/activities/reindex%3Aa%2F1/overview?run=01a1",
    },
    { tool: "temporal", place: { kind: "temporal.schedules", params: { namespace: "orders" } }, href: "/temporal/prod.eu%2F1/orders/schedules" },
    { tool: "temporal", place: { kind: "temporal.schedule", params: { namespace: "orders", scheduleId: "nightly" } }, href: "/temporal/prod.eu%2F1/orders/schedules/nightly/overview" },
    { tool: "temporal", place: { kind: "temporal.taskQueue", params: { namespace: "orders", name: "" } }, href: "/temporal/prod.eu%2F1/orders/task-queues" },
    { tool: "temporal", place: { kind: "temporal.taskQueue", params: { namespace: "orders", name: "fulfilment" } }, href: "/temporal/prod.eu%2F1/orders/task-queues/fulfilment/overview" },
    { tool: "langgraph", place: { kind: "langgraph.assistants", params: {} }, href: "/langgraph/prod.eu%2F1/assistants" },
    {
      tool: "langgraph",
      place: { kind: "langgraph.assistant", params: { assistantId: "a-1", name: "agent" } },
      href: "/langgraph/prod.eu%2F1/assistants/a-1/graph",
      back: { assistantId: "a-1", view: "graph" },
    },
    { tool: "langgraph", place: { kind: "langgraph.thread", params: { threadId: "3f2a9c1e", view: "state" } }, href: "/langgraph/prod.eu%2F1/threads/3f2a9c1e/state" },
    { tool: "langgraph", place: { kind: "langgraph.threads", params: {} }, href: "/langgraph/prod.eu%2F1/threads" },
    { tool: "langgraph", place: { kind: "langgraph.store", params: {} }, href: "/langgraph/prod.eu%2F1/store" },
    { tool: "kafka", place: { kind: "kafka.cluster", params: {} }, href: "/kafka/prod.eu%2F1/cluster" },
    { tool: "kafka", place: { kind: "kafka.topics", params: {} }, href: "/kafka/prod.eu%2F1/topics" },
    { tool: "kafka", place: { kind: "kafka.topic", params: { topic: "orders.created", view: "partitions" } }, href: "/kafka/prod.eu%2F1/topics/orders.created/partitions" },
    { tool: "kafka", place: { kind: "kafka.topic", params: { topic: "a/b c", view: "configs" } }, href: "/kafka/prod.eu%2F1/topics/a%2Fb%20c/configs" },
    { tool: "kafka", place: { kind: "kafka.topic", params: { topic: "orders.created", view: "messages" } }, href: "/kafka/prod.eu%2F1/topics/orders.created/messages" },
    { tool: "kafka", place: { kind: "kafka.schemas", params: {} }, href: "/kafka/prod.eu%2F1/schemas" },
    { tool: "kafka", place: { kind: "kafka.produce", params: {} }, href: "/kafka/prod.eu%2F1/produce" },
    { tool: "kafka", place: { kind: "kafka.groups", params: {} }, href: "/kafka/prod.eu%2F1/groups" },
    { tool: "kafka", place: { kind: "kafka.registry", params: {} }, href: "/kafka/prod.eu%2F1/registry" },
    { tool: "kafka", place: { kind: "kafka.subject", params: { subject: "lab/common/money.proto" } }, href: "/kafka/prod.eu%2F1/registry/lab%2Fcommon%2Fmoney.proto/schema" },
    { tool: "kafka", place: { kind: "kafka.group", params: { groupId: "billing/eu.v2" } }, href: "/kafka/prod.eu%2F1/groups/billing%2Feu.v2/offsets" },
    { tool: "kafka", place: { kind: "kafka.topic", params: { topic: "orders", view: "consumers" } }, href: "/kafka/prod.eu%2F1/topics/orders/consumers" },
    { tool: "docker", place: { kind: "docker.host", params: {} }, href: "/docker/prod.eu%2F1/host" },
    { tool: "docker", place: { kind: "docker.host", params: { view: "disk-usage" } }, href: "/docker/prod.eu%2F1/host/disk-usage" },
    { tool: "docker", place: { kind: "docker.host", params: { view: "events" } }, href: "/docker/prod.eu%2F1/host/events" },
    { tool: "docker", place: { kind: "docker.containers", params: {} }, href: "/docker/prod.eu%2F1/containers" },
    { tool: "docker", place: { kind: "docker.container", params: { id: "shop-web-1", view: "logs" } }, href: "/docker/prod.eu%2F1/containers/shop-web-1/logs" },
    { tool: "docker", place: { kind: "docker.container", params: { id: "web.v2_a-b", view: "inspect" } }, href: "/docker/prod.eu%2F1/containers/web.v2_a-b/inspect" },
    { tool: "nats", place: { kind: "nats.monitor", params: {} }, href: "/nats/prod.eu%2F1/monitor" },
    { tool: "nats", place: { kind: "nats.consumer", params: { stream: "ORDERS", consumer: "fraud-check", view: "deadLetters" } }, href: "/nats/prod.eu%2F1/streams/ORDERS/consumers/fraud-check/dead-letters" },
    { tool: "nats", place: { kind: "nats.server", params: {} }, href: "/nats/prod.eu%2F1/server" },
    { tool: "nats", place: { kind: "nats.subscribe", params: { subjects: [] } }, href: "/nats/prod.eu%2F1/subscribe" },
    {
      tool: "nats",
      place: { kind: "nats.subscribe", params: { subjects: ["orders.>", "payments.*.created"], queueGroup: "billing" } },
      href: "/nats/prod.eu%2F1/subscribe?subjects=orders.%3E+payments.*.created&queue=billing",
    },
    { tool: "nats", place: { kind: "nats.publish", params: {} }, href: "/nats/prod.eu%2F1/publish" },
    { tool: "nats", place: { kind: "nats.publish", params: { mode: "request" } }, href: "/nats/prod.eu%2F1/request" },
    { tool: "nats", place: { kind: "nats.streams", params: {} }, href: "/nats/prod.eu%2F1/streams" },
    // A stream opened from the tree has no view yet: its URL shows Info.
    { tool: "nats", place: { kind: "nats.stream", params: { stream: "ORDERS" } }, href: "/nats/prod.eu%2F1/streams/ORDERS/info", back: { stream: "ORDERS", view: "info" } },
    { tool: "nats", place: { kind: "nats.stream", params: { stream: "ORDERS", view: "messages" } }, href: "/nats/prod.eu%2F1/streams/ORDERS/messages" },
    // A tab saved before the routes kept its view as `section`.
    { tool: "nats", place: { kind: "nats.stream", params: { stream: "ORDERS", section: "consumers" } }, href: "/nats/prod.eu%2F1/streams/ORDERS/consumers", back: { stream: "ORDERS", view: "consumers" } },
    // A stream called like a view word still reaches its own routes.
    { tool: "nats", place: { kind: "nats.stream", params: { stream: "info", view: "info" } }, href: "/nats/prod.eu%2F1/streams/info/info" },
    { tool: "nats", place: { kind: "nats.consumer", params: { stream: "ORDERS", consumer: "billing.v2" } }, href: "/nats/prod.eu%2F1/streams/ORDERS/consumers/billing.v2/overview" },
    { tool: "nats", place: { kind: "nats.kvs", params: {} }, href: "/nats/prod.eu%2F1/kv" },
    { tool: "nats", place: { kind: "nats.kv", params: { bucket: "config" } }, href: "/nats/prod.eu%2F1/kv/config/keys", back: { bucket: "config", view: "keys" } },
    { tool: "nats", place: { kind: "nats.kv", params: { bucket: "config", view: "watch" } }, href: "/nats/prod.eu%2F1/kv/config/watch" },
    { tool: "nats", place: { kind: "nats.objects", params: {} }, href: "/nats/prod.eu%2F1/objects" },
    { tool: "nats", place: { kind: "nats.object", params: { bucket: "media.files" } }, href: "/nats/prod.eu%2F1/objects/media.files/objects", back: { bucket: "media.files", view: "objects" } },
    { tool: "nats", place: { kind: "nats.object", params: { bucket: "media.files", view: "watch" } }, href: "/nats/prod.eu%2F1/objects/media.files/watch" },
    { tool: "nats", place: { kind: "nats.stream", params: { stream: "ORDERS", view: "config" } }, href: "/nats/prod.eu%2F1/streams/ORDERS/config" },
    { tool: "nats", place: { kind: "nats.services", params: {} }, href: "/nats/prod.eu%2F1/services" },
    { tool: "nats", place: { kind: "nats.schemas", params: {} }, href: "/nats/prod.eu%2F1/schemas" },
    { tool: "docker", place: { kind: "docker.container", params: { id: "shop-web-1", view: "terminal" } }, href: "/docker/prod.eu%2F1/containers/shop-web-1/terminal" },
    { tool: "docker", place: { kind: "docker.images", params: {} }, href: "/docker/prod.eu%2F1/images" },
    { tool: "docker", place: { kind: "docker.volumes", params: {} }, href: "/docker/prod.eu%2F1/volumes" },
    { tool: "docker", place: { kind: "docker.networks", params: {} }, href: "/docker/prod.eu%2F1/networks" },
    { tool: "docker", place: { kind: "docker.image", params: { id: "registry.lan:5000/tools/jq:1.7" } }, href: "/docker/prod.eu%2F1/images/registry.lan%3A5000%2Ftools%2Fjq%3A1.7" },
    { tool: "docker", place: { kind: "docker.image", params: { id: "busybox@sha256:a7db" } }, href: "/docker/prod.eu%2F1/images/busybox%40sha256%3Aa7db" },
    { tool: "docker", place: { kind: "docker.image", params: { id: "sha256:d400" } }, href: "/docker/prod.eu%2F1/images/sha256%3Ad400" },
    { tool: "docker", place: { kind: "docker.volume", params: { id: "shop_pgdata" } }, href: "/docker/prod.eu%2F1/volumes/shop_pgdata" },
    { tool: "docker", place: { kind: "docker.network", params: { id: "shop default/a" } }, href: "/docker/prod.eu%2F1/networks/shop%20default%2Fa" },
    { tool: "docker", place: { kind: "docker.project", params: { project: "shop", view: "logs" } }, href: "/docker/prod.eu%2F1/projects/shop/logs" },
    { tool: "docker", place: { kind: "docker.project", params: { project: "shop", view: "containers" } }, href: "/docker/prod.eu%2F1/projects/shop/containers" },
    { tool: "docker", place: { kind: "docker.project", params: { project: "shop", view: "stats" } }, href: "/docker/prod.eu%2F1/projects/shop/stats" },
    { tool: "docker", place: { kind: "docker.stats", params: {} }, href: "/docker/prod.eu%2F1/stats" },
    { tool: "api", place: { kind: "api.overview", params: {} }, href: "/api/prod.eu%2F1/overview" },
    { tool: "api", place: { kind: "api.history", params: {} }, href: "/api/prod.eu%2F1/history" },
    { tool: "api", place: { kind: "api.changes", params: {} }, href: "/api/prod.eu%2F1/changes" },
    { tool: "api", place: { kind: "api.request", params: { endpoint: "GET /users/{}" } }, href: "/api/prod.eu%2F1/endpoints/GET%20%2Fusers%2F%7B%7D/request" },
    { tool: "api", place: { kind: "api.samples", params: { endpoint: "POST /payments" } }, href: "/api/prod.eu%2F1/endpoints/POST%20%2Fpayments/samples" },
    { tool: "api", place: { kind: "api.sample", params: { sample: "s1" } }, href: "/api/prod.eu%2F1/samples/s1/sample" },
    { tool: "api", place: { kind: "api.samples", params: {} }, href: "/api/prod.eu%2F1/samples" },
    { tool: "api", place: { kind: "api.drift", params: {} }, href: "/api/prod.eu%2F1/drift" },
    { tool: "api", place: { kind: "api.runs", params: {} }, href: "/api/prod.eu%2F1/runs" },
    { tool: "api", place: { kind: "api.scripts", params: {} }, href: "/api/prod.eu%2F1/scripts" },
    { tool: "api", place: { kind: "api.docs", params: {} }, href: "/api/prod.eu%2F1/docs" },
    { tool: "api", place: { kind: "api.graphql", params: {} }, href: "/api/prod.eu%2F1/graphql" },
    { tool: "api", place: { kind: "api.cleanup", params: {} }, href: "/api/prod.eu%2F1/cleanup" },
    { tool: "api", place: { kind: "api.trash", params: {} }, href: "/api/prod.eu%2F1/trash" },
  ];

  test.each(cases)("$place.kind → $href → the place", ({ tool: id, place, href, back }) => {
    expect(placeHref(tool(id), profile, place)).toBe(href);
    expect(targetOf(router, parse(router, href), TOOLS)).toEqual({ type: "place", tool: id, profileName: "prod.eu/1", place: { kind: place.kind, params: back ?? place.params } });
  });

  test("every routed tab kind is covered; a long query stays in the tab", () => {
    const covered = new Set(cases.map((c) => c.place.kind));
    for (const t of TOOLS.filter((x) => x.routes)) for (const [kind, k] of Object.entries(t.tabKinds)) if (k.href) expect(covered, kind).toContain(kind);
    expect(placeHref(tool("temporal"), profile, { kind: "temporal.workflows", params: { namespace: "o", query: "x".repeat(201) } })).toBe("/temporal/prod.eu%2F1/o/workflows");
  });

  test("a URL that is not a place names its tool, or nothing", () => {
    expect(targetOf(router, parse(router, "/"), TOOLS)).toEqual({ type: "start" });
    expect(targetOf(router, parse(router, "/nope/x"), TOOLS)).toEqual({ type: "start" });
    expect(targetOf(router, parse(router, "/temporal"), TOOLS)).toEqual({ type: "tool", tool: "temporal" });
    expect(targetOf(router, parse(router, "/temporal/lab"), TOOLS)).toEqual({ type: "tool", tool: "temporal", profileName: "lab" });
    // No view word: not a place.
    expect(targetOf(router, parse(router, "/temporal/lab/orders/workflows/w1"), TOOLS)).toMatchObject({ type: "tool", tool: "temporal" });
    expect(targetOf(router, parse(router, "/temporal/lab/orders/workflows/w1/nonsense"), TOOLS)).toMatchObject({ type: "tool", tool: "temporal" });
    // A subject never ends a URL: a stream or consumer without its view word is not a place.
    expect(targetOf(router, parse(router, "/nats/lab/streams/orders.created"), TOOLS)).toMatchObject({ type: "tool", tool: "nats" });
    expect(targetOf(router, parse(router, "/nats/lab/streams/ORDERS/consumers/billing"), TOOLS)).toMatchObject({ type: "tool", tool: "nats" });
    // A stream without a name has no URL; subjects too long for the URL stay in the tab.
    const nats = tool("nats");
    expect(placeHref(nats, { name: "lab" }, { kind: "nats.stream", params: {} })).toBe("/nats");
    expect(placeHref(nats, { name: "lab" }, { kind: "nats.subscribe", params: { subjects: ["a".repeat(150), "b".repeat(60)], queueGroup: "q" } })).toBe("/nats/lab/subscribe");
  });

  test("routes carry breadcrumb labels", () => {
    const tree = buildRouteTree(TOOLS, () => null);
    const crumbs: string[] = [];
    const walk = (route: { options: { staticData?: { crumb?: (p: Record<string, string>) => string } }; children?: unknown }) => {
      const crumb = route.options.staticData?.crumb;
      if (crumb) crumbs.push(crumb({ profile: "lab", namespace: "orders", workflowId: "w1", threadId: "3f2a9c1e5b", assistantId: "a", scheduleId: "s", name: "q", stream: "ORDERS", consumer: "billing", bucket: "config" }));
      for (const child of (route.children as (typeof route)[] | undefined) ?? []) walk(child);
    };
    walk(tree as never);
    expect(crumbs).toEqual(expect.arrayContaining(["Mightyconsole", "Temporal", "lab", "orders", "Workflows", "w1", "History", "Input and result", "Threads", "3f2a9c1e5b", "NATS", "ORDERS", "Messages", "billing", "Key-Value", "config", "Watch", "Object Store", "Objects"]));
  });

  test("the page's mode and base path come from the server's meta", () => {
    const doc = document.implementation.createHTMLDocument("x");
    expect(readRouterConfig(doc)).toEqual({ mode: "browser", basePath: "" });
    doc.head.innerHTML = '<meta name="mightyconsole-router" content="hash"><meta name="mightyconsole-base" content="/tools/mc">';
    expect(readRouterConfig(doc)).toEqual({ mode: "hash", basePath: "/tools/mc" });
    doc.head.innerHTML = '<meta name="mightyconsole-router" content="other"><meta name="mightyconsole-base" content="/a/../b">';
    expect(readRouterConfig(doc)).toEqual({ mode: "browser", basePath: "" });
    expect(webSocketUrl({ mode: "hash", basePath: "/tools/mc" }, "localhost:7443")).toBe("wss://localhost:7443/tools/mc/rpc/ws");
    expect(webSocketUrl({ mode: "browser", basePath: "" }, "localhost:7443")).toBe("wss://localhost:7443/rpc/ws");
  });
});

// --- A tab's history -----------------------------------------------------------------------------

describe("a tab's own history (DOC-21 §3.7)", () => {
  const page = (n: number): TabPlace => ({ kind: "walk.page", params: { n: String(n) }, title: `Page ${n}` });
  const tab = (): TabRecord => ({ id: "t", tool: "walk", profileId: "p", ...page(0), pinned: false, history: initialHistory(page(0)) });

  test("push, back, forward, a push after back drops the steps ahead, 50 steps at most", () => {
    let t = pushPlace(pushPlace(tab(), page(1)), page(2));
    expect(t.params).toEqual({ n: "2" });
    t = goTab(goTab(t, -1), -1);
    expect(t.title).toBe("Page 0");
    expect(goTab(t, -1)).toBe(t);
    t = goTab(t, 1);
    expect(t.title).toBe("Page 1");
    t = pushPlace(t, page(9));
    expect(t.history.entries.map((e) => e.title)).toEqual(["Page 0", "Page 1", "Page 9"]);
    // The same place again is not a new step; a replace changes the current one.
    expect(pushPlace(t, page(9)).history.entries).toHaveLength(3);
    expect(replacePlace(t, page(8)).history.entries.map((e) => e.title)).toEqual(["Page 0", "Page 1", "Page 8"]);
    for (let n = 10; n < 100; n++) t = pushPlace(t, page(n));
    expect(t.history.entries).toHaveLength(TAB_HISTORY_LIMIT);
    expect(t.history.entries[0]!.title).toBe("Page 50");
    expect(t.history.index).toBe(TAB_HISTORY_LIMIT - 1);
  });

  test("version 1 tabs get one step; a broken history falls back to the tab's place", () => {
    const v1 = { id: "t", tool: "walk", profileId: "p", ...page(3), pinned: false };
    // Steps stored before version 4 take the tab's tool and profile (DOC-21 §3.2.1).
    const own = (place: ReturnType<typeof page>) => ({ ...place, tool: "walk", profileId: "p" });
    expect(migrateTab(v1).history).toEqual({ entries: [own(page(3))], index: 0 });
    expect(migrateTab({ ...v1, history: { entries: [page(1), page(2)], index: 7 } }).history).toEqual({ entries: [own(page(3))], index: 0 });
    const ok = migrateTab({ ...v1, history: { entries: [page(1), page(2)], index: 0 } });
    expect(ok.history.index).toBe(0);
    expect(ok.title).toBe("Page 1");
  });
});

// --- The shell -----------------------------------------------------------------------------------

/** A tool whose tab moves between pages with `navigate`, as TSK-105's links will. */
function PageTab({ tab, navigate }: TabProps) {
  const n = Number(tab.params["n"] ?? 0);
  return (
    <div>
      <p>On page {n}</p>
      <button type="button" onClick={() => navigate?.({ kind: "walk.page", params: { n: String(n + 1) }, title: `Page ${n + 1}` })}>
        Next page
      </button>
    </div>
  );
}

const walkTool: ToolModule = {
  ...echoTool,
  id: "walk",
  label: "Walk",
  order: 1,
  sidebarTree: ({ profile: p }) => [{ id: `${p.id}/first`, label: "First page", open: { kind: "walk.page", params: { n: "0" }, title: "Page 0" } }],
  tabKinds: { "walk.page": { title: (p) => `Page ${String(p["n"])}`, Component: PageTab, href: (p) => ({ path: `pages/${encodeURIComponent(String(p["n"]))}/view` }) } },
  routes: (parent) => [placeRoute(parent, "pages/$n/view", (p) => `Page ${p["n"]}`, (p) => ({ kind: "walk.page", params: { n: p["n"] ?? "0" } }))],
};
const tools = [walkTool, echoTool];

function profile(patch: Partial<ProfileRecord> = {}): ProfileRecord {
  return { id: `01P${Math.random().toString(36).slice(2, 10).toUpperCase()}`, tool: "walk", version: 1, name: "lab", createdAt: "2026-11-19T10:00:00.000Z", updatedAt: "2026-11-19T10:00:00.000Z", fields: { greeting: "" }, secrets: {}, extras: {}, ...patch };
}

type Fake = ReturnType<typeof createFakeServices>;

async function mount(fake: Fake, initial = "/"): Promise<{ history: RouterHistory; unmount: () => void }> {
  const persisted = await loadPersisted(fake.storage, tools.map((t) => t.id));
  const history = createMemoryHistory({ initialEntries: [initial] });
  const view = render(
    <ServicesContext.Provider value={fake.services}>
      <StoreProvider persisted={persisted} storage={fake.storage} saveDelayMs={0}>
        <App tools={tools} history={history} />
      </StoreProvider>
    </ServicesContext.Provider>,
  );
  await waitFor(() => fake.server.calls.some((c) => c.procedure === "app.events"), "the events subscription");
  return { history, unmount: view.unmount };
}

const treeItem = (label: string) => Array.from(document.querySelectorAll<HTMLElement>("[role=treeitem]")).find((el) => el.textContent?.includes(label)) ?? null;
const tabNamed = (name: string | RegExp) => byRole("tab", name);
const shown = (text: string) => {
  const panel = document.querySelector<HTMLElement>("[role=tabpanel]:not([hidden])");
  return panel !== null && byText(text, panel) !== null;
};

async function openFirstPage() {
  await waitFor(() => treeItem("lab") !== null, "the profile");
  await act(async () => treeItem("lab")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  await waitFor(() => treeItem("First page") !== null, "the resource tree");
  await act(async () => treeItem("First page")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  await waitFor(() => tabNamed("Page 0") !== null, "the tab");
}

const entry = (history: RouterHistory) => ({ href: history.location.href, tab: (history.location.state as { mcTab?: string }).mcTab, step: (history.location.state as { mcStep?: number }).mcStep });

describe("the shell on the router (DOC-21 §3.7)", () => {
  test("the URL follows the active tab; steps push, Alt+Left and Alt+Right move the tab", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    const { history } = await mount(fake);
    expect(history.location.href).toBe("/walk");
    await openFirstPage();
    await waitFor(() => history.location.href === "/walk/lab/pages/0/view", "the tab's URL");
    const length = history.length;
    await waitFor(() => shown("On page 0"), "the page");
    // A step pushes an entry and carries the tab's id and step.
    await click(byRole("button", "Next page"));
    await waitFor(() => history.location.href === "/walk/lab/pages/1/view", "the next page's URL");
    expect(history.length).toBe(length + 1);
    expect(entry(history)).toMatchObject({ step: 1 });
    expect(tabNamed("Page 1")).not.toBeNull();
    await click(byRole("button", "Next page"));
    await waitFor(() => shown("On page 2"), "page 2");
    // Alt+Left and Alt+Right move inside the tab and replace the entry.
    await key("ArrowLeft", { altKey: true }, document.body);
    await waitFor(() => shown("On page 1"), "back to page 1");
    expect(history.location.href).toBe("/walk/lab/pages/1/view");
    expect(history.length).toBe(length + 2);
    await key("ArrowRight", { altKey: true }, document.body);
    await waitFor(() => shown("On page 2"), "forward to page 2");
    // The palette lists them; Forward is off at the end of the tab's history.
    await key("k", { ctrlKey: true }, document.body);
    await waitFor(() => byRole("option", /Back in this tab/) !== null, "the palette");
    expect(byRole("option", /Forward in this tab/)?.getAttribute("aria-disabled")).toBe("true");
    await key("Escape", {}, document.body);

    // Opening another tab replaces the entry; switching back too. (A plain tree click would be a
    // step in this tab, DOC-21 §3.2.1; Ctrl+Shift+click opens a new tab in front.)
    await act(async () => treeItem("First page")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, shiftKey: true })));
    await waitFor(() => history.location.href === "/walk/lab/pages/0/view", "the new tab's URL");
    expect(tabNamed("Page 0")).not.toBeNull();
    expect(history.length).toBe(length + 2);
    await click(tabNamed("Page 2"));
    await waitFor(() => history.location.href === "/walk/lab/pages/2/view", "the first tab's URL again");
  });

  test("the history's Back and Forward move the active tab, else show the entry's own step", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    const { history } = await mount(fake);
    await openFirstPage();
    await click(byRole("button", "Next page"));
    await click(byRole("button", "Next page"));
    await waitFor(() => shown("On page 2"), "page 2");
    await act(async () => history.back());
    await waitFor(() => shown("On page 1"), "back to page 1");
    expect(entry(history)).toMatchObject({ href: "/walk/lab/pages/1/view", step: 1 });
    await act(async () => history.forward());
    await waitFor(() => shown("On page 2"), "forward to page 2");
    // The mouse's back button (memory mode: the shell reads it).
    await act(async () => window.dispatchEvent(new MouseEvent("mouseup", { button: 3, bubbles: true })));
    await waitFor(() => shown("On page 1"), "the mouse's back button");
    await act(async () => window.dispatchEvent(new MouseEvent("mouseup", { button: 4, bubbles: true })));
    await waitFor(() => shown("On page 2"), "the mouse's forward button");

    // A step of a closed tab reopens it with its history.
    await key("W", { altKey: true, shiftKey: true }, document.body);
    await waitFor(() => tabNamed("Page 2") === null, "the tab closed");
    expect(history.location.href).toBe("/walk");
    await act(async () => history.back());
    await waitFor(() => tabNamed("Page 1") !== null, "the tab reopened at that step");
    await waitFor(() => shown("On page 1"), "its page");
    await key("ArrowRight", { altKey: true }, document.body);
    await waitFor(() => shown("On page 2"), "its history came back with it");
  });

  test("a URL that arrives opens or focuses its tab; a missing profile is named", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    const first = await mount(fake, "/walk/lab/pages/7/view");
    await waitFor(() => tabNamed("Page 7") !== null, "the deep link's tab");
    await waitFor(() => shown("On page 7"), "its page");
    expect(first.history.location.href).toBe("/walk/lab/pages/7/view");
    // A pasted URL (an entry without a tab id) focuses the tab already there.
    await click(byRole("button", "Next page"));
    await waitFor(() => shown("On page 8"), "page 8");
    await act(async () => first.history.push("/walk/lab/pages/8/view"));
    await act(async () => first.history.push("/walk/lab/pages/3/view"));
    await act(async () => first.history.back());
    await waitFor(() => tabNamed("Page 8") !== null && document.querySelectorAll("[role=tab]").length === 1, "the same tab focused");
    first.unmount();

    const fake2 = createFakeServices();
    await fake2.storage.putProfile(profile());
    await mount(fake2, "/walk/prod-eu/pages/1/view");
    await waitFor(() => byText("This link needs a Walk profile named prod-eu") !== null, "the missing profile's page");
    // Only the link tab, not saved with the workspace.
    expect(document.querySelectorAll("[role=tab]")).toHaveLength(1);
  });

  test("a tab picked while the profiles load stays picked when the URL arrives (TSK-131)", async () => {
    // The saved tabs draw at once; the URL that loaded the page arrives with the profiles. A press
    // in between (the lab's press right after history.forward() loaded a page) was undone by it.
    const fake = createFakeServices();
    const p = profile();
    await fake.storage.putProfile(p);
    const tab = (n: string) => ({ id: `t${n}`, tool: "walk", profileId: p.id, kind: "walk.page", params: { n }, title: `Page ${n}`, pinned: false });
    await fake.storage.putWorkspace("tabs", { tabs: [tab("1"), tab("2")], activeTab: "t2" });
    const list = fake.storage.listProfiles.bind(fake.storage);
    let release = () => {};
    const loaded = new Promise<void>((resolve) => (release = resolve));
    fake.storage.listProfiles = async () => (await loaded, list());
    const { history } = await mount(fake, "/walk/lab/pages/2/view");
    await waitFor(() => tabNamed("Page 1") !== null, "the saved tabs");
    await click(tabNamed("Page 1"));
    expect(tabNamed("Page 1")?.getAttribute("aria-selected")).toBe("true");
    await act(async () => release());
    await waitFor(() => history.location.href === "/walk/lab/pages/1/view", "the URL of the picked tab");
    await settle(4);
    expect(tabNamed("Page 1")?.getAttribute("aria-selected")).toBe("true");
    expect(history.location.href).toBe("/walk/lab/pages/1/view");
    // A later URL still arrives as before.
    await act(async () => history.push("/walk/lab/pages/3/view"));
    await act(async () => history.push("/walk/lab/pages/4/view"));
    await act(async () => history.back());
    await waitFor(() => tabNamed("Page 3")?.getAttribute("aria-selected") === "true", "a pasted URL's tab");
  });

  test("a tool picked on the rail while the profiles load stays picked (TSK-131)", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    const list = fake.storage.listProfiles.bind(fake.storage);
    let release = () => {};
    const loaded = new Promise<void>((resolve) => (release = resolve));
    fake.storage.listProfiles = async () => (await loaded, list());
    await mount(fake, "/walk/lab/pages/2/view");
    await click(byRole("button", "Echo"));
    expect(byRole("button", "Echo")?.getAttribute("aria-current")).toBe("page");
    await act(async () => release());
    await waitFor(() => fake.server.calls.some((c) => c.procedure === "profiles.list"), "the profiles");
    await settle(4);
    expect(byRole("button", "Echo")?.getAttribute("aria-current")).toBe("page");
  });

  test("the tabs' history survives a reload; version 1 tabs migrate", async () => {
    const fake = createFakeServices();
    const p = profile();
    await fake.storage.putProfile(p);
    const first = await mount(fake);
    await openFirstPage();
    await click(byRole("button", "Next page"));
    await waitFor(() => shown("On page 1"), "page 1");
    await settle(4);
    const saved = await fake.storage.getWorkspace<{ version: number; tabs: TabRecord[] }>("tabs");
    expect(saved?.version).toBe(TABS_VERSION);
    expect(saved?.tabs[0]?.history.entries.map((e) => e.title)).toEqual(["Page 0", "Page 1"]);
    first.unmount();

    // A reload at `/`: the restored active tab's URL, and its Back still works.
    const second = await mount(fake);
    await waitFor(() => second.history.location.href === "/walk/lab/pages/1/view", "the restored tab's URL");
    await waitFor(() => shown("On page 1"), "the restored page");
    await key("ArrowLeft", { altKey: true }, document.body);
    await waitFor(() => shown("On page 0"), "back after the reload");
    second.unmount();

    // A workspace written before TSK-101.
    const fake2 = createFakeServices();
    await fake2.storage.putProfile(p);
    await fake2.storage.putWorkspace("tabs", { tabs: [{ id: "old", tool: "walk", profileId: p.id, kind: "walk.page", params: { n: "5" }, title: "Page 5", pinned: false }], activeTab: "old" });
    const third = await mount(fake2);
    await waitFor(() => third.history.location.href === "/walk/lab/pages/5/view", "the migrated tab's URL");
    expect(tabNamed("Page 5")).not.toBeNull();
  });
});

describe("the Settings tab (TSK-304)", () => {
  const settingsTabs = () => Array.from(document.querySelectorAll<HTMLElement>("[role=tab]")).filter((t) => t.textContent?.trim() === "Settings");
  const heading = () => document.querySelector<HTMLElement>("[data-testid=settings-page] [role=tabpanel]:not([hidden]) h1")?.textContent ?? "";

  test("/settings and /settings/<section> name the Settings tab", () => {
    const router = createAppRouter(tools, () => null, createMemoryHistory({ initialEntries: ["/"] }), { mode: "memory", basePath: "" });
    expect(targetOf(router, parse(router, "/settings"), tools)).toEqual({ type: "settings" });
    expect(targetOf(router, parse(router, "/settings/live"), tools)).toEqual({ type: "settings", view: "live" });
  });

  test("the button and Ctrl+, open one Settings tab and focus it again; the URL follows the section", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    const { history } = await mount(fake);
    await openFirstPage();
    await key(",", { ctrlKey: true }, document.body);
    await waitFor(() => settingsTabs().length === 1 && heading() === "Appearance", "the Settings tab");
    await waitFor(() => history.location.href === "/settings/appearance", "its URL");
    // The shortcut moves the keyboard to the page: the selected section, not the hidden tab before.
    await waitFor(() => document.activeElement?.getAttribute("role") === "tab" && document.activeElement.textContent === "Appearance", "focus on the Appearance section");
    expect(document.querySelector("[data-testid=settings-page] nav")?.textContent).toContain("Settings");
    // Another tab, then the header's button: the same Settings tab, focused.
    await click(tabNamed("Page 0"));
    await waitFor(() => history.location.href === "/walk/lab/pages/0/view", "the page's URL");
    await click(byRole("button", "Settings"));
    await waitFor(() => history.location.href === "/settings/appearance", "Settings focused");
    expect(settingsTabs()).toHaveLength(1);
    expect(settingsTabs()[0]!.getAttribute("aria-selected")).toBe("true");
    await key(",", { ctrlKey: true }, document.body);
    expect(settingsTabs()).toHaveLength(1);

    // A section picked: the title and the URL follow, with no step in the tab's history.
    const length = history.length;
    await click(byRole("tab", "Live views"));
    await waitFor(() => heading() === "Live views" && history.location.href === "/settings/live", "Live views");
    expect(history.length).toBe(length);
    // The section list by keyboard: the arrows move between the sections and show the one reached.
    const live = byRole("tab", "Live views")!;
    live.focus();
    await key("ArrowDown", {}, live);
    expect(document.activeElement?.textContent).toBe("Profiles");
    await waitFor(() => heading() === "Profiles" && history.location.href === "/settings/profiles", "Profiles by keyboard");
    await key("ArrowUp", {}, document.activeElement);
    expect(document.activeElement?.textContent).toBe("Live views");
    await waitFor(() => heading() === "Live views" && history.location.href === "/settings/live", "back to Live views by keyboard");
  });

  test("a change applies at once; the page has no Save and no Close", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    await mount(fake, "/settings/appearance");
    await waitFor(() => heading() === "Appearance", "Settings from its URL");
    const page = document.querySelector<HTMLElement>("[data-testid=settings-page]")!;
    const buttons = Array.from(page.querySelectorAll("button")).map((b) => b.textContent?.trim());
    expect(buttons).not.toContain("Save");
    expect(buttons).not.toContain("Close");
    await click(byRole("button", "Compact"));
    await waitFor(() => document.documentElement.dataset["density"] === "compact", "compact at once");
    // Every caption of every section is one short line (guidelines §5; vi is checked on the catalogue).
    for (const section of ["Appearance", "Live views", "Profiles", "This browser"]) {
      await click(byRole("tab", section));
      await waitFor(() => heading() === section, section);
      const panel = page.querySelector("[role=tabpanel]:not([hidden])")!;
      for (const caption of panel.querySelectorAll("[data-slot=settings-card-description]")) expect((caption.textContent ?? "").length, caption.textContent ?? "").toBeLessThanOrEqual(64);
    }
    // The same limit for the Vietnamese captions (a toast's text, notSaved*, is not one).
    const { VI } = await import("@/locales/vi");
    const captions: string[] = [];
    const walk = (o: unknown) => Object.entries(o as object).forEach(([k, v]) => (typeof v === "string" ? /(description|^in[A-Z].*)$/i.test(k) && !k.startsWith("notSaved") && captions.push(v) : walk(v)));
    walk((VI as Record<string, unknown>)["settings"]);
    expect(captions.length).toBeGreaterThan(5);
    for (const c of captions) expect(c.length, c).toBeLessThanOrEqual(64);
  });

  test("a URL at a section focuses the open Settings tab there", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    const { history } = await mount(fake, "/settings/live");
    await waitFor(() => heading() === "Live views", "Live views from the URL");
    // A pasted URL (an entry without a tab id), reached through Back.
    await act(async () => history.push("/settings/browser"));
    await act(async () => history.push("/walk/lab/pages/3/view"));
    await act(async () => history.back());
    await waitFor(() => heading() === "This browser", "This browser");
    expect(settingsTabs()).toHaveLength(1);
  });

  test("a URL at another section asks first while the network map has unsaved changes (TSK-308)", async () => {
    const fake = createFakeServices();
    await fake.storage.putProfile(profile());
    const login = { host: "h", port: 22, username: "ops", auth: "agent", keepaliveSec: null, hostKey: null } as never;
    const server = { kind: "server" } as const;
    const line = (from: unknown) => ({ from, method: "tcp", args: [], env: [], needsConfirmation: false, etag: "1" }) as never;
    const jump = fake.storeSshHost("jump-b", login);
    const inner = fake.storeSshHost("host-c", login);
    fake.server.sshHosts.get(jump)!.view.line = line(server);
    fake.server.sshHosts.get(inner)!.view.line = line({ kind: "sshHost", id: jump });
    const { history } = await mount(fake);
    await openFirstPage();
    await key(",", { ctrlKey: true }, document.body);
    await waitFor(() => heading() === "Appearance", "Settings");
    await click(byRole("tab", "Network"));
    await waitFor(() => byRole("button", /^host-c/) !== null, "the map");
    await click(byRole("button", /^host-c/));
    await click(byRole("combobox", "Reached from"));
    await waitFor(() => byRole("option", /This server/) !== null, "the options");
    await click(byRole("option", /This server/));
    // Another tab in front; a pasted URL at another section reaches the Settings tab behind it.
    await click(tabNamed("Page 0"));
    await waitFor(() => history.location.href === "/walk/lab/pages/0/view", "the page's URL");
    await act(async () => history.push("/settings/live"));
    await act(async () => history.push("/walk/lab/pages/3/view"));
    await act(async () => history.back());
    await waitFor(() => byText("Discard changes?") !== null, "the question");
    expect(heading()).toBe("Network");
    // Keep: the section stays and the URL goes back to the tab in front.
    await click(byRole("button", "Keep editing"));
    await waitFor(() => history.location.href === "/walk/lab/pages/0/view", "the URL put back");
    expect(settingsTabs()[0]!.getAttribute("aria-selected")).toBe("false");
    expect(heading()).toBe("Network");
    // The same again; Discard shows the section the URL names.
    await act(async () => history.push("/settings/live"));
    await act(async () => history.push("/walk/lab/pages/3/view"));
    await act(async () => history.back());
    await waitFor(() => byText("Discard changes?") !== null, "the question again");
    await click(byRole("button", "Discard changes"));
    await waitFor(() => heading() === "Live views" && settingsTabs()[0]!.getAttribute("aria-selected") === "true", "Live views");
  });
});
