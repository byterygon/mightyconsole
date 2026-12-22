// Temporal's workflow screens in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-183). The
// tests have no English fallback, so a missing message throws in the Vietnamese render. The
// pseudo-language render has every message in ⟦ ⟧: letters left outside that are not fixture data or
// Temporal's own words are a hard-coded string.
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { EventCategory, HistoryEvent, WorkflowDetail, WorkflowRelations } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { temporalTool } from "@/tools/temporal";
import { ConnectionForm } from "@/tools/temporal/ConnectionForm";
import { formatBytes, statusLabel } from "@/tools/temporal/format";
import { spanText } from "@/tools/temporal/history";
import { HistoryStore } from "@/tools/temporal/history-store";
import { PayloadTab } from "@/tools/temporal/PayloadTab";
import { profile as schema } from "@/tools/temporal/profile";
import { WorkflowsTab } from "@/tools/temporal/WorkflowsTab";
import { WorkflowTab } from "@/tools/temporal/WorkflowTab";
import type { TabProps } from "@/tools/types";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);
// "now" is fixed, so the dates and the relative times shown read the same whatever the day the tests
// run (an English month outside a message is a leftover). Only Date is faked; timers stay real.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const T0 = Date.parse("2026-11-18T01:00:00Z");
const RUN = "0190aaaa-bbbb-cccc-dddd-000000000001";
const record = (): ProfileRecord => ({ id: "01T", tool: "temporal", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...schema.defaults() });

const ev = (eventId: number, eventType: string, atMs: number, category: EventCategory, attributes: Record<string, unknown> = {}): HistoryEvent => ({
  eventId,
  eventTime: new Date(T0 + atMs).toISOString(),
  eventType,
  category,
  attributes,
  size: 120,
});

const EVENTS: HistoryEvent[] = [
  { ...ev(1, "WorkflowExecutionStarted", 0, "Workflow", { workflowType: { name: "Fulfilment" }, taskQueue: { name: "lab" }, input: ["ord-1"] }), encodings: ["json/plain"] },
  ev(2, "WorkflowTaskScheduled", 1, "WorkflowTask", { taskQueue: { name: "lab" } }),
  ev(3, "WorkflowTaskStarted", 2, "WorkflowTask", { identity: "w1" }),
  ev(4, "WorkflowTaskCompleted", 3, "WorkflowTask", { scheduledEventId: 2 }),
  ev(5, "ActivityTaskScheduled", 500, "Activity", { activityType: { name: "charge" }, activityId: "5", taskQueue: { name: "lab" }, retryPolicy: { maximumAttempts: 5, backoffCoefficient: 2, initialInterval: "1s" } }),
  ev(6, "TimerStarted", 600, "Timer", { timerId: "t6", startToFireTimeout: "90s" }),
  ev(7, "WorkflowExecutionSignaled", 800, "Signal", { signalName: "approve", input: ["me"], identity: "w1" }),
  ev(8, "MarkerRecorded", 900, "Marker", { markerName: "Version" }),
  ev(9, "StartChildWorkflowExecutionInitiated", 950, "ChildWorkflow", { workflowId: "order-child", workflowType: { name: "Receipt" } }),
];

const DETAIL: WorkflowDetail = {
  historySizeBytes: 2048,
  workflow: { workflowId: "order-1", runId: RUN, workflowType: "Fulfilment", status: "Running", startTime: new Date(T0).toISOString(), taskQueue: "lab", historyLength: EVENTS.length },
  executionConfig: {},
  pendingActivities: [{ activityId: "5", activityType: { name: "charge" }, state: "PENDING_ACTIVITY_STATE_SCHEDULED", attempt: 2, maximumAttempts: 5, lastWorkerIdentity: "w1", lastFailure: { message: "boom", applicationFailureInfo: { type: "CardDeclined" } } }],
  pendingChildren: [{ workflowId: "order-child", runId: RUN, workflowTypeName: "Receipt", parentClosePolicy: "PARENT_CLOSE_POLICY_TERMINATE" }],
  memo: { note: "x" },
  searchAttributes: { CustomerId: "c1" },
  autoResetPoints: [],
};

const RELATIONS: WorkflowRelations = {
  workflow: { workflowId: "order-1", runId: RUN, workflowType: "Fulfilment", status: "Running", taskQueue: "lab", historyLength: 9, parentWorkflowId: "order-root" },
  rootWorkflowId: "order-root",
  nodes: [
    { workflowId: "order-root", runId: "r0", workflowType: "Checkout", status: "Running", level: 0, missing: false, current: false },
    { workflowId: "order-1", runId: RUN, workflowType: "Fulfilment", status: "Running", level: 1, missing: false, current: true },
    { workflowId: "order-child", runId: "r2", workflowType: "Receipt", status: "Unspecified", level: 2, missing: false, current: false },
  ],
  edges: [
    { from: "order-root", to: "order-1", kind: "child" },
    { from: "order-1", to: "order-child", kind: "child" },
  ],
  parent: { workflowId: "order-root", runId: "r0", parentClosePolicy: "Terminate" },
  children: [{ workflowId: "order-child", runId: "r2", workflowType: "Receipt", status: "Unspecified", initiatedEventId: 9 }],
  signals: [{ direction: "received", kind: "signal", workflowId: "order-root", signalName: "approve", eventId: 7 }],
  runs: {},
  family: { scope: "family", supported: true, query: 'RootWorkflowId = "order-root"', total: 3, drawn: 3, levels: 3, notDrawn: 0 },
};

const NODE = {
  path: "",
  kind: "object",
  length: 1,
  bytes: 700_000,
  cut: false,
  offset: 0,
  total: 1,
  children: [{ key: "items", path: "/items", kind: "array", bytes: 650_000, preview: "", length: 12_480 }],
  info: { bytes: 700_000, decodedBytes: 700_000, encoding: "json/plain", largestArrays: [{ path: "/items", length: 12_480, bytes: 650_000, entryBytes: 52 }] },
};

const client = {
  temporal: {
    workflows: {
      list: async () => ({ executions: [{ workflowId: "order-1", runId: RUN, workflowType: "Fulfilment", status: "Running", startTime: new Date(T0).toISOString(), taskQueue: "lab", historyLength: 1200 }] }),
      count: async () => ({ count: 1234 }),
      describe: async () => DETAIL,
      history: async () => ({ events: EVENTS }),
      followHistory: () => ({ result: new Promise(() => {}), cancel: () => {}, async *chunks() {} }),
      query: async () => ({ result: "goroutine" }),
      relations: async () => RELATIONS,
    },
    namespaces: { list: async () => [], searchAttributes: async () => ({ attributes: [] }) },
    payload: { node: async () => NODE },
  },
} as unknown as MightyClient;

const props = (kind: string, params: Record<string, unknown> = {}): TabProps => ({
  tab: { id: "t", tool: "temporal", profileId: "01T", title: "t", pinned: false, kind, params },
  profile: record(),
  connId: "conn-1",
  client,
  active: true,
  useTabActions: () => {},
  onLive: () => {},
  note: describeError,
  openTab: vi.fn(),
  go: vi.fn(),
  navigate: vi.fn(),
});

const noop = () => {};
const form = (fields: Record<string, unknown>) => <ConnectionForm profileId="01T" fields={fields} secrets={{}} storedSecrets={new Set()} errors={{}} onFields={noop} onSecrets={noop} />;
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const workflow = (view: string) => () => <WorkflowTab {...props("temporal.workflow", { namespace: "lab", workflowId: "order-1", view })} />;
const FULL_FORM = {
  ...schema.defaults().fields,
  tls: { enabled: true },
  codec: { enabled: true, endpoint: "https://codec:8888" },
  externalStorage: { enabled: true, bucket: "payloads" },
  codecServer: { enabled: true },
};

/** Each screen, what shows once its data is in, and what to click then. */
const SCREENS: [string, () => ReactNode, string, string?][] = [
  ["Workflows", () => <WorkflowsTab {...props("temporal.workflows", { namespace: "lab", query: "" })} />, "tbody tr"],
  ["a workflow's Timeline", workflow("timeline"), '[data-slot="timeline-item"]'],
  ["a Timeline activity", workflow("timeline"), '[data-slot="timeline-item"]', '[data-slot="timeline-item"][data-status]'],
  ["a workflow's History", workflow("history"), "tbody tr"],
  ["a History event", workflow("history"), "tbody tr", "tbody tr[data-index]"],
  ["a workflow's Relations", workflow("relations"), "[data-graph-node]"],
  ["a workflow's Input and result", workflow("input"), "[role=tabpanel] h3"],
  ["a workflow's Pending", workflow("pending"), "tbody tr"],
  ["a workflow's Queries", workflow("queries"), "form input"],
  ["a workflow's Stack trace", workflow("stack"), '[data-slot="code-block-scroller"]'],
  ["a large payload", () => <PayloadTab {...props("temporal.payload", { namespace: "lab", payloadId: "a1b2", label: "input", workflowId: "order-1" })} />, '[data-slot="payload-view"] ul li button'],
  ["the connection form", () => form(schema.defaults().fields), "input"],
  ["the connection form with every part on", () => form(FULL_FORM), 'input[placeholder="https://codec.internal:8888"]'],
];

async function show([, screen, ready, then]: (typeof SCREENS)[number]) {
  render(screen());
  await waitFor(() => $(ready) !== null, ready);
  await settle();
  if (then) {
    await click($(then));
    await settle();
  }
}

/** The fixtures' names and values, Temporal's own words and types, units and examples in empty fields. */
const TEMPORAL_DATA: string[] = [
  // The fixtures' names.
  "order-1", "order-root", "order-child", "Fulfilment", "Checkout", "Receipt", "charge", "approve", "Version", "t6", "w1", "boom", "CardDeclined", "ApplicationError", "CustomerId", "c1", "note", "x", "me", "ord-1", "default", "items", "input", "goroutine", "payloads", "codec", "conn-1",
  RUN, "0190aaaa", "aaaa-bbbb-cccc-dddd-000000000001",
  // Temporal's event types, ids and words that stay English (glossary).
  ...EVENTS.map((e) => e.eventType),
  "workflow", "Workflow", "activity", "Activity", "task", "queue", "worker", "Worker", "timer", "Timer", "signal", "Signal", "marker", "Marker", "update", "event", "Event", "history", "History", "namespace", "Namespace", "schedule", "payload", "Payload", "attempt", "Terminate", "Parent", "close", "policy", "__stack_trace", "RootWorkflowId", "ExecutionStatus", "WorkflowType", "StartTime", "AND", "Order", "status",
  // Units, protocol words, the pseudo (en) dates and examples in empty fields.
  "ms", "s", "m", "h", "d", "B", "KiB", "MiB", "Nov", "Dec", "F", "and",
  // A run id cut short, a protocol enum as the server writes it, and the examples in the empty jq and arguments fields.
  "aaaa", "plain", "Bearer", "T", "amazonaws.com", "codec.internal", "region", "s3.", "temporal-payloads", "terminate", "approver", "array", "map", "select", "qty", "length", "TLS", "S3", "CA", "PEM", "API", "CLI", "Web", "UI", "BEGIN", "CERTIFICATE-----", "https", "codec-payments.internal", "payments", "temporal", "show", "w", "ID", "codec-endpoint", "http", "localhost", "us-east-1", "minio.example.com", "key", "t", "lab",
];

describe("Temporal in Vietnamese", () => {
  test.each(SCREENS)("%s renders with every message, and passes axe", async (...screen) => {
    await useLanguage("vi");
    await show(screen);
    expect(document.documentElement.lang).toBe("vi");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("the tree, the tab titles and the formats follow the language", async () => {
    await useLanguage("vi");
    expect(temporalTool.tabKinds["temporal.workflows"]!.title({ namespace: "lab" })).toBe("Workflow · lab");
    expect(statusLabel("Running")).toBe("Đang chạy");
    expect(formatBytes(1536)).toBe("1,5 KiB");
    expect(spanText(1_500)).toBe("1,5 s");
    expect(schema.validate({ ...record(), fields: { ...record().fields, address: "x" } })["address"]).toBe("Dùng dạng host:port, ví dụ 127.0.0.1:7233.");
  });

  test("the words the history keeps are written again when the language changes", async () => {
    await useLanguage("vi");
    const store = new HistoryStore();
    store.append(EVENTS);
    const lane = () => store.timeline.view(T0 + 1_000, []).lanes.find((l) => l.kind === "workflowTask")!.detail;
    expect(lane()).toBe("1 task");
    await useLanguage("pseudo");
    store.speak("pseudo-test");
    expect(lane()).toMatch(/^⟦/);
  });
});

describe("a message with a tag", () => {
  test("the payload tab's subtitle keeps the workflow's name in its link", async () => {
    await useLanguage("vi");
    await show(SCREENS.find(([name]) => name === "a large payload")!);
    expect([...document.querySelectorAll("button, a")].some((el) => el.textContent === "order-1")).toBe(true);
  });
});

describe("Temporal in the pseudo-language", () => {
  test.each(SCREENS)("%s has no text outside a message", async (...screen) => {
    await useLanguage("pseudo");
    await show(screen);
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...TEMPORAL_DATA])).toEqual([]);
  });
});
