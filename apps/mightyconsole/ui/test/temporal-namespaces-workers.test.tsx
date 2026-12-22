// Namespaces and Workers of the Temporal tool (Mightyconsole spec §9.3, TSK-92) against a stub
// client: the namespace table and the selected one's pane with its search attributes and the
// buttons to its tabs; the workers from the pollers, their filters, the idle mark, a typed task
// queue and the refresh while the tab is shown.
import { RpcError } from "@byterygon/ambidex";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resetTreeData } from "@/tools/temporal/tree-data";
import { describeError } from "@/app/messages";
import type { MightyClient } from "@/app/client";
import type { NamespaceDetail, NamespaceSummary, WorkerRow, WorkersListOutput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { NamespacesTab, formatBytes, formatRetention } from "@/tools/temporal/NamespacesTab";
import { REFRESH_MS, WorkersTab, filterWorkers, isIdle, pollsFor } from "@/tools/temporal/WorkersTab";
import { temporalTool } from "@/tools/temporal";
import { profile as schema } from "@/tools/temporal/profile";
import type { TabProps, TabView } from "@/tools/types";
import { axeViolations, byRole, byText, cleanup, click, render, type, waitFor } from "./support/render";
import { stepped } from "./support/stepped";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function props(client: unknown, tab: Partial<TabView> & { kind: string; params: Record<string, unknown> }, active = true): TabProps & { openTab: ReturnType<typeof vi.fn> } {
  const profile: ProfileRecord = { id: "01T", tool: "temporal", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...schema.defaults() };
  profile.fields["namespace"] = "lab";
  const openTab = vi.fn();
  return { tab: { id: "t", tool: "temporal", profileId: "01T", title: "t", pinned: false, ...tab }, profile, connId: "conn-1", client: client as MightyClient, active, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab };
}

const ns = (name: string, patch: Partial<NamespaceSummary> = {}): NamespaceSummary => ({ name, state: "Registered", retentionSecs: 86_400, description: "", ownerEmail: "", isGlobal: false, isDefault: false, ...patch });

const detail = (name: string): NamespaceDetail => ({
  name,
  id: `id-of-${name}`,
  state: "Registered",
  description: "",
  ownerEmail: "orders-team@example.test",
  retentionSecs: 2_592_000,
  historyArchival: { enabled: false, uri: "" },
  visibilityArchival: { enabled: true, uri: "s3://archive" },
  isGlobal: false,
  activeCluster: "active",
  clusters: ["active"],
  capabilities: ["eagerWorkflowStart", "standaloneActivities"],
  limits: { blobSizeLimitError: 2_097_152 },
  data: [],
});

describe("Namespaces", () => {
  test("selects the first namespace when the cluster does not have the profile's (TSK-338)", async () => {
    const describe = vi.fn(async ({ namespace }: { namespace: string }) => detail(namespace));
    const p = props({ temporal: { info: async () => ({ serverVersion: "" }), namespaces: { list: async () => [ns("orders"), ns("payments")], describe, searchAttributes: async () => ({ attributes: [] }) } } }, { kind: "temporal.namespaces", params: {} });
    render(<NamespacesTab {...p} />);
    await waitFor(() => byText("id-of-orders") !== null, "the first namespace's pane");
    expect(describe.mock.calls.every(([input]) => input.namespace === "orders")).toBe(true);
    cleanup();
    // A profile that names none: the server's fallback `default` is no one's choice, so it has no badge.
    const unnamed = props({ temporal: { info: async () => ({ serverVersion: "" }), namespaces: { list: async () => [ns("apps"), ns("default", { isDefault: true })], describe, searchAttributes: async () => ({ attributes: [] }) } } }, { kind: "temporal.namespaces", params: {} });
    unnamed.profile.fields["namespace"] = "";
    render(<NamespacesTab {...unnamed} />);
    await waitFor(() => byText("id-of-apps") !== null, "the first namespace, not default");
    expect(byText("profile")).toBeNull();
  });

  test("lists them with the profile's one selected; its pane has settings, attributes and buttons", async () => {
    const list = vi.fn(async () => [ns("default"), ns("lab", { isDefault: true, retentionSecs: 129_600 })]);
    const describe = vi.fn(async ({ namespace }: { namespace: string }) => detail(namespace));
    const searchAttributes = vi.fn(async () => ({ attributes: [{ name: "CustomerTier", valueType: "Keyword", custom: true }, { name: "WorkflowType", valueType: "Keyword", custom: false }] }));
    const p = props({ temporal: { info: async () => ({ serverVersion: "1.28.1" }), namespaces: { list, describe, searchAttributes } } }, { kind: "temporal.namespaces", params: {} });
    const { container } = render(<NamespacesTab {...p} />);
    await waitFor(() => byText("id-of-lab") !== null, "the pane of the profile's namespace");
    await waitFor(() => byText("lab · 2 namespaces · server 1.28.1") !== null, "the server version in the subtitle");
    const rows = Array.from(container.querySelectorAll("table[aria-label='Namespaces'] tbody tr")).map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("1 day");
    expect(rows[1]).toContain("36 hours");
    expect(rows[1]).toContain("profile");
    expect(byText("s3://archive")).not.toBeNull();
    expect(byText("2 MiB")).not.toBeNull();
    expect(byText("eager workflow start, standalone activities")).not.toBeNull();
    await waitFor(() => byText("CustomerTier") !== null, "the attributes");
    expect(byText("custom")).not.toBeNull();

    await click(byRole("button", "Workers"));
    expect(p.openTab).toHaveBeenCalledWith({ kind: "temporal.workers", params: { namespace: "lab" }, title: "Workers · lab" });
    await click(byRole("button", "Workflows"));
    expect(p.openTab).toHaveBeenCalledWith({ kind: "temporal.workflows", params: { namespace: "lab", query: "" }, title: "Workflows · lab" });

    await click(byRole("button", "default"));
    await waitFor(() => byText("id-of-default") !== null, "the other namespace's pane");
    expect(describe).toHaveBeenLastCalledWith({ connId: "conn-1", namespace: "default" });
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a namespace that cannot be described shows the error in the pane, the list stays", async () => {
    const list = async () => [ns("lab", { isDefault: true })];
    const describe = () => Promise.reject(new Error("boom"));
    const p = props({ temporal: { info: async () => Promise.reject(new Error("no")), namespaces: { list, describe, searchAttributes: async () => ({ attributes: [] }) } } }, { kind: "temporal.namespaces", params: {} });
    render(<NamespacesTab {...p} />);
    await waitFor(() => byRole("alert") !== null, "the error");
    expect(document.querySelector("table[aria-label='Namespaces'] tbody tr")?.textContent).toContain("lab");
  });

  test("retention and sizes read in words", () => {
    expect(formatRetention(86_400 * 30)).toBe("30 days");
    expect(formatRetention(3_600)).toBe("1 hour");
    expect(formatRetention(undefined)).toBe("");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2 MiB");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(980)).toBe("980 B");
  });
});

const now = Date.parse("2026-11-18T10:00:00Z");
const worker = (identity: string, patch: Partial<WorkerRow> = {}): WorkerRow => ({ identity, taskQueue: "lab", pollsWorkflows: true, pollsActivities: true, lastAccessTime: "2026-11-18T09:59:58Z", ratePerSecond: 1.5, ...patch });

describe("Workers sort (TSK-219)", () => {
  test("a head orders the workers, inside each queue when grouped; the tab's params keep it", async () => {
    const rows = [worker("b@2", { taskQueue: "q2" }), worker("c@1", { taskQueue: "q1" }), worker("a@2", { taskQueue: "q2" }), worker("d@1", { taskQueue: "q1" })];
    const list = async () => ({ workers: rows, taskQueues: [{ name: "q1", source: "workflows" }, { name: "q2", source: "workflows" }], truncated: false });
    const { element, seen } = stepped(WorkersTab, props({ temporal: { workers: { list } } }, { kind: "temporal.workers", params: { namespace: "lab" } }));
    render(element);
    await waitFor(() => byText("a@2") !== null, "the rows");
    const identities = () => Array.from(document.querySelectorAll("tbody tr td:first-child .font-mono"), (e) => e.textContent);
    await click(byRole("button", "Identity"));
    expect(identities()).toEqual(["a@2", "b@2", "c@1", "d@1"]);
    expect(seen.params).toEqual({ namespace: "lab", sort: { workers: { column: "identity", direction: "ascending" } } });
    await click(byRole("checkbox", "Group by task queue"));
    expect(identities()).toEqual(["c@1", "d@1", "a@2", "b@2"]);
  });
});

describe("Workers", () => {
  const out = (patch: Partial<WorkersListOutput> = {}): WorkersListOutput => ({
    workers: [worker("w1@host-1", { buildId: "8c1e2a" }), worker("w2@host-2", { taskQueue: "payments", pollsWorkflows: false, lastAccessTime: "2026-11-18T09:55:00Z", ratePerSecond: 0 })],
    taskQueues: [
      { name: "lab", source: "workflows" },
      { name: "payments", source: "workflows" },
    ],
    truncated: false,
    ...patch,
  });

  test("lists the workers with what they poll, their version, and the idle one marked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now });
    const list = vi.fn(async (_input: unknown) => out());
    const p = props({ temporal: { workers: { list } } }, { kind: "temporal.workers", params: { namespace: "lab" } });
    const { container } = render(<WorkersTab {...p} />);
    await waitFor(() => byText("w2@host-2") !== null, "the rows");
    expect(list).toHaveBeenCalledWith({ connId: "conn-1", namespace: "lab", taskQueues: null });
    expect(byText(/2 workers polling 2 of 2 task queues · 1 idle/)).not.toBeNull();
    const rows = Array.from(container.querySelectorAll("tbody tr")).map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("Workflow, activity");
    expect(rows[0]).toContain("8c1e2a");
    expect(rows[0]).toContain("1.5 / s");
    expect(rows[1]).toContain("Activity");
    expect(rows[1]).toContain("Idle");
    await click(byRole("button", "payments"));
    expect(p.openTab).toHaveBeenCalledWith({ kind: "temporal.taskQueue", params: { namespace: "lab", name: "payments" }, title: "Task queue payments" });
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a typed task queue is asked for; the list refreshes every 10 s while shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now });
    const list = vi.fn(async (_input: unknown) => out());
    const p = props({ temporal: { workers: { list } } }, { kind: "temporal.workers", params: { namespace: "lab" } });
    render(<WorkersTab {...p} />);
    await waitFor(() => byText("w1@host-1") !== null, "the rows");
    await click(byRole("button", "Add a task queue"));
    await waitFor(() => byRole("textbox", "Task queue to add") !== null, "the popover");
    await type(byRole("textbox", "Task queue to add") as HTMLInputElement, "billing");
    await click(byRole("button", "Add"));
    await waitFor(() => list.mock.calls.some(([input]) => JSON.stringify(input).includes("billing")), "the typed queue");
    const before = list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(REFRESH_MS + 50);
    await waitFor(() => list.mock.calls.length > before, "a refresh");
  });

  test("no task queue seen asks for one; no pollers says so", async () => {
    const none = props({ temporal: { workers: { list: async () => out({ workers: [], taskQueues: [] }) } } }, { kind: "temporal.workers", params: { namespace: "lab" } });
    render(<WorkersTab {...none} />);
    await waitFor(() => byText(/Type a task queue/) !== null, "the empty line");
    cleanup();
    const idle = props({ temporal: { workers: { list: async () => out({ workers: [] }) } } }, { kind: "temporal.workers", params: { namespace: "lab" } });
    render(<WorkersTab {...idle} />);
    await waitFor(() => byText("No worker is polling these task queues.") !== null, "no pollers");
  });

  test("filters by queue, kind and text; idle and polls-for read as said", () => {
    const rows = out().workers;
    expect(filterWorkers(rows, "payments", "any", "").map((w) => w.identity)).toEqual(["w2@host-2"]);
    expect(filterWorkers(rows, "*", "workflow", "").map((w) => w.identity)).toEqual(["w1@host-1"]);
    expect(filterWorkers(rows, "*", "any", "8C1E").map((w) => w.identity)).toEqual(["w1@host-1"]);
    expect(isIdle(rows[0]!, now)).toBe(false);
    expect(isIdle(rows[1]!, now)).toBe(true);
    expect(isIdle({}, now)).toBe(true);
    expect(pollsFor({ pollsWorkflows: true, pollsActivities: false })).toBe("Workflow");
  });
});

describe("the tree", () => {
  const SAVED = [{ name: "Failed today", query: 'ExecutionStatus = "Failed"' }];
  const record = (id: string, namespace?: string): ProfileRecord => {
    const defaults = schema.defaults();
    return { id, tool: "temporal", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...defaults, fields: { ...defaults.fields, ...(namespace === undefined ? {} : { namespace }) }, extras: { ...defaults.extras, savedQueries: SAVED } };
  };
  const cluster = (names: string[] | Error) => ({
    temporal: {
      namespaces: { list: vi.fn(async () => (names instanceof Error ? Promise.reject(names) : names.map((name) => ({ name })))) },
      schedules: { list: vi.fn(async () => [{}, {}, {}]) },
      workers: { list: vi.fn(async () => ({ workers: [{ identity: "a" }, { identity: "a" }, { identity: "b" }], taskQueues: [] })) },
      activities: { count: vi.fn(async () => ({ count: 7 })) },
    },
  });
  const tree = (profile: ProfileRecord, connId: string) => temporalTool.sidebarTree({ profile, connId });
  const load = (profile: ProfileRecord, connId: string, client: unknown) => temporalTool.sidebarData!.load({ profile, connId, client: client as never });
  const text = (node: { meta?: unknown } | undefined) => (node?.meta as { props: { children: number } } | undefined)?.props.children;
  const workflowsOf = (folder: ReturnType<typeof tree>[number] | undefined) => folder?.children?.[0];

  test("every namespace of the cluster has the same nodes and the saved queries, in name order (TSK-338)", async () => {
    resetTreeData();
    const profile = record("01T", "lab");
    // Before the list arrives: the namespace the profile names.
    expect(tree(profile, "c").map((n) => n.label)).toEqual(["Namespaces", "lab"]);
    load(profile, "c", cluster(["payments", "temporal-system", "default", "lab"]));
    await waitFor(() => tree(profile, "c").length === 4, "the namespaces");
    const [namespaces, ...folders] = tree(profile, "c");
    expect(text(namespaces)).toBe(3);
    expect(folders.map((n) => n.label)).toEqual(["default", "lab", "payments"]);
    // The one the profile names only opens by itself.
    expect(folders.map((n) => n.expanded)).toEqual([false, true, false]);
    for (const folder of folders) {
      const ns = folder.label;
      expect(folder.children?.map((n) => n.id)).toEqual(["workflows", "activities", "schedules", "task-queues", "workers"].map((part) => `01T/ns/${ns}/${part}`));
      expect(workflowsOf(folder)?.children?.map((n) => [n.label, n.open, n.actions?.length])).toEqual([
        ["Failed today", { kind: "temporal.workflows", params: { namespace: ns, query: SAVED[0]!.query }, title: `Failed today · ${ns}` }, 2],
      ]);
      const saved = workflowsOf(folder)!.children![0]!;
      expect(temporalTool.nodeOfTab({ ...saved.open!, params: saved.open!.params }, profile)).toEqual([folder.id, `01T/ns/${ns}/workflows`, saved.id]);
    }
    const ids = folders.map((f) => workflowsOf(f)!.children![0]!.id);
    expect(new Set(ids).size).toBe(3);
  });

  test("a namespace's counts load when its folder opens, once", async () => {
    resetTreeData();
    const profile = record("01T");
    const client = cluster(["orders", "payments"]);
    load(profile, "c", client);
    await waitFor(() => tree(profile, "c").length === 3, "the namespaces");
    expect(client.temporal.schedules.list).not.toHaveBeenCalled();
    tree(profile, "c")[2]!.load!();
    tree(profile, "c")[2]!.load!();
    await waitFor(() => text(tree(profile, "c")[2]?.children?.[1]) === 7 && text(tree(profile, "c")[2]?.children?.[2]) === 3 && text(tree(profile, "c")[2]?.children?.[4]) === 2, "the counts of payments");
    expect(client.temporal.schedules.list.mock.calls).toEqual([[{ connId: "c", namespace: "payments" }]]);
    expect(text(tree(profile, "c")[1]?.children?.[2])).toBeUndefined();
  });

  test("no namespace named: nothing is guessed until the list arrives; an only namespace opens", async () => {
    resetTreeData();
    const profile = record("01T");
    expect(tree(profile, "c").map((n) => n.label)).toEqual(["Namespaces"]);
    load(profile, "c", cluster(["payments"]));
    await waitFor(() => tree(profile, "c").length === 2, "the namespaces");
    expect(tree(profile, "c")[1]).toMatchObject({ label: "payments", expanded: true });
  });

  test("a server that refuses to list its namespaces shows the one the profile names, else default", async () => {
    resetTreeData();
    const named = record("01T", "orders.a1b2c");
    load(named, "c", cluster(new Error("refused")));
    const unnamed = record("01U");
    load(unnamed, "u", cluster(new Error("refused")));
    await waitFor(() => tree(unnamed, "u").length === 2, "the fallback");
    expect(tree(unnamed, "u")[1]).toMatchObject({ label: "default", expanded: true });
    expect(tree(named, "c").map((n) => n.label)).toEqual(["Namespaces", "orders.a1b2c"]);
  });

  test("the palette's Start workflow opens a namespace the cluster has", async () => {
    resetTreeData();
    const start = async (profile: ProfileRecord, connId: string, client: unknown) => {
      const openTab = vi.fn();
      await temporalTool.actions!.find((a) => a.id === "startWorkflow")!.run({ client: client as never, profile, connId, openTab });
      return openTab.mock.calls[0]![0].params.namespace;
    };
    // A connection saved before TSK-338 names "default" although nobody chose it.
    const old = record("01T", "default");
    // The tree never showed, so the action asks for the list itself, once.
    const client = cluster(["orders", "payments"]);
    expect(await start(old, "c", client)).toBe("orders");
    expect(await start(record("01T", "payments"), "c", client)).toBe("payments");
    expect(client.temporal.namespaces.list).toHaveBeenCalledTimes(1);
    expect(await start(record("01T"), "u", cluster(new Error("refused")))).toBe("default");
    // A list that hangs does not hold the action.
    const slow = cluster([]);
    slow.temporal.namespaces.list = vi.fn(() => new Promise<never>(() => {}));
    expect(await start(record("01T", "payments"), "s", slow)).toBe("payments");
  });

  test("a server without standalone activities marks the node with its reason", async () => {
    resetTreeData();
    const profile: ProfileRecord = { id: "01U", tool: "temporal", version: 1, name: "old", createdAt: "x", updatedAt: "x", ...schema.defaults() };
    const reason = "This server does not run standalone activities: Standalone activity is disabled.";
    const refused = new RpcError("Internal", reason, { details: { kind: "Remote", system: "temporal", message: reason, retryable: false, remote: { code: "FailedPrecondition", name: "StandaloneActivitiesUnsupported" } } });
    const client = {
      temporal: {
        namespaces: { list: async () => [{ name: "default" }] },
        schedules: { list: async () => [] },
        workers: { list: async () => ({ workers: [], taskQueues: [] }) },
        activities: { count: async () => Promise.reject(refused) },
      },
    };
    let changes = 0;
    const stop = temporalTool.sidebarData!.subscribe(() => (changes += 1));
    temporalTool.sidebarData!.load({ profile, connId: "u", client: client as never });
    await waitFor(() => changes >= 1, "the namespaces");
    temporalTool.sidebarTree({ profile, connId: "u" })[1]!.load!();
    await waitFor(() => changes >= 4, "the tree data");
    stop();
    const node = temporalTool.sidebarTree({ profile, connId: "u" })[1]?.children?.[1];
    const meta = node?.meta as { props: { title: string; children: string } };
    expect(node?.label).toBe("Activities");
    expect(meta.props.children).toBe("not supported");
    expect(meta.props.title).toBe(reason);
  });
});
