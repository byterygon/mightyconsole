// Temporal's operations in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-184): schedules,
// activities, namespaces, workers, task queues, their sheets and dialogs. The tests have no English
// fallback, so a missing message throws in the Vietnamese render. The pseudo-language render has
// every message in ⟦ ⟧: letters left outside that are not fixture data or Temporal's own words are
// a hard-coded string.
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { i18n } from "@/i18n/i18n";
import type { ActivityDetail, ActivityRow, CalendarForm, NamespaceDetail, ScheduleDetail, ScheduleRunsOutput, ScheduleSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { ActivitiesTab } from "@/tools/temporal/ActivitiesTab";
import { ActivityTab, retryPolicyText } from "@/tools/temporal/ActivityTab";
import { NamespacesTab, formatRetention } from "@/tools/temporal/NamespacesTab";
import { profile as schema } from "@/tools/temporal/profile";
import { describeCalendar, formatRuns, parseRunsText } from "@/tools/temporal/schedule-preview";
import { ScheduleTab } from "@/tools/temporal/ScheduleTab";
import { SchedulesTab } from "@/tools/temporal/SchedulesTab";
import { TaskQueueTab } from "@/tools/temporal/TaskQueueTab";
import { WorkersTab } from "@/tools/temporal/WorkersTab";
import { WorkflowsTab } from "@/tools/temporal/WorkflowsTab";
import type { TabProps } from "@/tools/types";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, byRole, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);
// The fixtures are dated 2026-11-18: "now" stays two weeks later, so the relative times read the same
// ("2 wk. ago") whatever the day the tests run. Only Date is faked; timers stay real.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const record = (): ProfileRecord => ({ id: "01T", tool: "temporal", version: 1, name: "lab", createdAt: "x", updatedAt: "x", ...schema.defaults() });

const SCHEDULE: ScheduleSummary = {
  scheduleId: "every-minute",
  workflowType: "Completed",
  spec: "Every 1 minute",
  paused: false,
  notes: "",
  nextRuns: ["2026-11-18T01:01:00Z"],
  recentActions: [{ scheduledTime: "2026-11-18T01:00:00Z", actualTime: "2026-11-18T01:00:00Z", workflowId: "scheduled-1", runId: "run-1", status: "Completed" }],
};

const SCHEDULE_DETAIL: ScheduleDetail = {
  summary: SCHEDULE,
  spec: { interval: [{ interval: "60s" }] },
  action: { startWorkflow: { workflowType: { name: "Completed" }, input: ["ord-1"] } },
  policies: {},
  state: {},
  info: { actionCount: "12", overlapSkipped: "3", missedCatchupWindow: "1", bufferDropped: "2", createTime: "2026-11-17T18:00:00Z", updateTime: "2026-11-17T19:00:00Z" },
  form: {
    spec: { calendars: [], intervals: [{ every: "1m" }], cronStrings: [] },
    action: { workflowType: "Completed", taskQueue: "lab", workflowId: "scheduled", args: ["ord-1"], executionTimeout: "1h" },
    policies: { overlap: "skip", pauseOnFailure: false },
    state: { paused: false, notes: "" },
  },
  conflictToken: "dG9rZW4=",
};

const RUNS: ScheduleRunsOutput = {
  query: 'TemporalScheduledById = "every-minute"',
  runs: [
    { scheduledTime: "2026-11-18T01:01:00Z", skipped: "Skipped: still running" },
    { scheduledTime: "2026-11-18T01:00:00Z", startTime: "2026-11-18T01:00:00Z", closeTime: "2026-11-18T01:00:01Z", workflowId: "scheduled-1", runId: "run-1", status: "Failed", durationMs: 612 },
  ],
};

const ACTIVITY: ActivityRow = { activityId: "sa-charge-1", runId: "01a1f768", activityType: "charge", status: "Running", startTime: "2026-11-20T10:43:30Z", taskQueue: "lab" };

const ACTIVITY_DETAIL: ActivityDetail = {
  activity: ACTIVITY,
  attempt: 2,
  info: {
    startToCloseTimeout: "30s",
    scheduleToCloseTimeout: "60s",
    heartbeatTimeout: "5s",
    retryPolicy: { initialInterval: "1s", backoffCoefficient: 2, maximumInterval: "100s", maximumAttempts: 3 },
    lastWorkerIdentity: "w1",
    lastFailure: { message: "boom", stackTrace: "at charge", cause: { message: "declined" } },
  },
  input: ["ord-1"],
};

const NAMESPACE: NamespaceDetail = {
  name: "lab",
  id: "id-of-lab",
  state: "Registered",
  description: "",
  ownerEmail: "",
  retentionSecs: 2_592_000,
  historyArchival: { enabled: false, uri: "" },
  visibilityArchival: { enabled: true, uri: "" },
  isGlobal: false,
  activeCluster: "active",
  clusters: ["active"],
  capabilities: [],
  limits: { blobSizeLimitError: 2_097_152 },
  data: [],
};

const POLLER = { identity: "w1", ratePerSecond: 1.5, lastAccessTime: "2026-11-18T01:00:00Z" };

const client = {
  temporal: {
    info: async () => ({ serverVersion: "1.28.1" }),
    schedules: {
      list: async () => [SCHEDULE],
      describe: async () => SCHEDULE_DETAIL,
      runs: async () => RUNS,
      matchingTimes: async () => ({ times: ["2026-11-18T01:03:00Z", "2026-11-18T01:04:00Z"], truncated: false }),
    },
    activities: { list: async () => ({ executions: [ACTIVITY] }), count: async () => ({ count: 1 }), describe: async () => ACTIVITY_DETAIL },
    namespaces: {
      list: async () => [{ name: "lab", state: "Registered", retentionSecs: 129_600, description: "", ownerEmail: "", isGlobal: false, isDefault: true }],
      describe: async () => NAMESPACE,
      searchAttributes: async () => ({ attributes: [{ name: "CustomerId", valueType: "Keyword", custom: true }] }),
    },
    workers: { list: async () => ({ workers: [{ ...POLLER, taskQueue: "lab", pollsWorkflows: true, pollsActivities: true, buildId: "0123456789abcdef" }], taskQueues: [{ name: "lab" }], truncated: true }) },
    taskQueues: { describe: async () => ({ workflowPollers: [POLLER], activityPollers: [], workflowBacklog: 4 }) },
    workflows: { list: async () => ({ executions: [{ workflowId: "order-1", runId: "run-1", workflowType: "Fulfilment", status: "Running", taskQueue: "lab", historyLength: 3 }] }), count: async () => ({ count: 1 }) },
  },
} as unknown as MightyClient;

const props = (kind: string, params: Record<string, unknown> = {}): TabProps => {
  const profile = record();
  profile.fields["namespace"] = "lab";
  return { tab: { id: "t", tool: "temporal", profileId: "01T", title: "t", pinned: false, kind, params }, profile, connId: "conn-1", client, active: true, useTabActions: () => {}, onLive: () => {}, note: describeError, openTab: vi.fn(), go: vi.fn(), navigate: vi.fn() };
};

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);

/** The button named by a message of the shown language. */
const button = (name: () => string) => async () => {
  await click(byRole("button", name()));
  await settle();
};
const tab = (name: () => string) => async () => {
  await click([...document.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent?.includes(name())) ?? null);
  await settle();
};
const menu = (item: () => string) => async () => {
  await button(() => i18n.t(($) => $.scheduleTab.more, { ns: "temporal" }))();
  await click([...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.includes(item())) ?? null);
  await settle();
};
/** Open a sheet or a dialog from a button, and wait for it. */
const opens = (open: () => Promise<void>) => async () => {
  await open();
  await waitFor(() => $("[role=dialog], [role=alertdialog]") !== null, "the dialog");
  await settle(2);
};

const schedule = () => <ScheduleTab {...props("temporal.schedule", { namespace: "lab", scheduleId: "every-minute" })} />;
const schedules = () => <SchedulesTab {...props("temporal.schedules", { namespace: "lab" })} />;
const activities = () => <ActivitiesTab {...props("temporal.activities", { namespace: "lab", query: "" })} />;
const activity = () => <ActivityTab {...props("temporal.activity", { namespace: "lab", activityId: "sa-charge-1" })} />;

/** Each screen, what shows once its data is in, and what to do then. */
const SCREENS: [string, () => ReactNode, string, (() => Promise<void>)?][] = [
  ["Schedules", schedules, "tbody tr"],
  ["a schedule's runs", schedule, "tbody tr"],
  ["a schedule's upcoming times", schedule, "tbody tr", tab(() => i18n.t(($) => $.scheduleTab.upcoming, { ns: "temporal" }))],
  ["a schedule's spec and action", schedule, "tbody tr", tab(() => i18n.t(($) => $.scheduleTab.specAndAction, { ns: "temporal" }))],
  ["Activities", activities, "tbody tr"],
  ["an activity", activity, "h3"],
  ["Namespaces", () => <NamespacesTab {...props("temporal.namespaces")} />, "aside dl"],
  ["Workers", () => <WorkersTab {...props("temporal.workers", { namespace: "lab" })} />, "tbody tr"],
  ["a task queue", () => <TaskQueueTab {...props("temporal.taskQueue", { namespace: "lab", name: "lab" })} />, "tbody tr"],
  ["no task queue named", () => <TaskQueueTab {...props("temporal.taskQueue", { namespace: "lab" })} />, "input"],
  ["the create schedule sheet", schedules, "tbody tr", opens(button(() => i18n.t(($) => $.schedule.create, { ns: "temporal" })))],
  ["the edit schedule sheet", schedule, "tbody tr", opens(button(() => i18n.t(($) => $.scheduleTab.edit, { ns: "temporal" })))],
  ["the run activity sheet", activities, "tbody tr", opens(button(() => i18n.t(($) => $.activities.run, { ns: "temporal" })))],
  ["the start workflow sheet", () => <WorkflowsTab {...props("temporal.workflows", { namespace: "lab", query: "" })} />, "tbody tr", opens(button(() => i18n.t(($) => $.action.startWorkflow, { ns: "temporal" })))],
  ["the pause dialog", schedule, "tbody tr", opens(button(() => i18n.t(($) => $.scheduleTab.pause, { ns: "temporal" })))],
  ["the trigger dialog", schedule, "tbody tr", opens(button(() => i18n.t(($) => $.scheduleTab.triggerNow, { ns: "temporal" })))],
  ["the backfill dialog", schedule, "tbody tr", opens(menu(() => i18n.t(($) => $.scheduleTab.backfill, { ns: "temporal" })))],
  ["the delete schedule dialog", schedule, "tbody tr", opens(menu(() => i18n.t(($) => $.scheduleTab.delete, { ns: "temporal" })))],
  ["the cancel activity dialog", activity, "h3", opens(button(() => i18n.t(($) => $.activityTab.requestCancel, { ns: "temporal" })))],
  ["the terminate activity dialog", activity, "h3", opens(button(() => i18n.t(($) => $.activityTab.terminate, { ns: "temporal" })))],
];

async function show([, screen, ready, then]: (typeof SCREENS)[number]) {
  render(screen());
  await waitFor(() => $(ready) !== null, ready);
  await settle();
  if (then) await then();
}

/** The fixtures' names and values, Temporal's own words, units and examples in empty fields. */
const OPS_DATA: string[] = [
  "every-minute", "scheduled", "scheduled-1", "Completed", "Skipped", "still", "running", "TemporalScheduledById", "ord-1", "sa-charge-1", "charge", "w1", "boom", "declined", "at", "id-of-lab", "active", "Registered", "CustomerId", "Keyword", "Fulfilment", "order-1", "lab", "x", "t", "conn-1", "default", "Every", "minute",
  // Temporal's words that stay English (glossary).
  "workflow", "Workflow", "activity", "Activity", "task", "queue", "Task", "worker", "namespace", "Namespace", "schedule", "cron", "jitter", "backfill", "spec", "Spec", "memo", "payload", "heartbeat", "poll", "identity", "build", "execution", "run", "start", "to", "close", "ID", "Run", "JSON",
  // Units, dates of the pseudo-language and examples in empty fields.
  "ms", "s", "m", "h", "d", "B", "KiB", "MiB", "Nov", "Dec", "UTC", "GMT", "T09", "Z",
  // The examples in empty fields, a run id and a build id cut short, and the relative times Intl writes.
  "AND", "ActivityType", "ExecutionStatus", "Failed", "WorkflowType", "StartTime", "Order", "NotFound", "ValidationError", "approver", "nightly-report", "orders", "run-1", "a1f768", "abcdef", "wk", "ago",
];

describe("Temporal operations in Vietnamese", () => {
  test.each(SCREENS)("%s renders with every message, and passes axe", async (...screen) => {
    await useLanguage("vi");
    await show(screen);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("the words made outside a screen follow the language", async () => {
    await useLanguage("vi");
    expect(formatRetention(86_400 * 30)).toBe("30 ngày");
    expect(retryPolicyText({ maximumAttempts: 1 })).toContain("1 lần");
    expect(describeCalendar({ hour: "2" })).toBe("Hằng ngày lúc 02:00");
    expect(formatRuns([new Date("2026-12-07T02:00:00Z")], "UTC")[0]).toContain("tháng 12");
  });

  test.each<CalendarForm>([
    { hour: "2" },
    { hour: "9", minute: "30", dayOfWeek: "mon-fri" },
    { hour: "*", minute: "15" },
    { hour: "7", minute: "0,30", dayOfWeek: "1,3" },
    { hour: "3", dayOfMonth: "1", month: "jan" },
    { hour: "6", month: "1,7" },
    { hour: "1", dayOfWeek: "0,6" },
  ])("Runs reads back what it writes: %o", async (calendar) => {
    await useLanguage("vi");
    const words = describeCalendar(calendar)!;
    const read = parseRunsText(words);
    expect(read, words).not.toBeNull();
    expect(describeCalendar(read!)).toBe(words);
  });

  test("Runs reads the usual Vietnamese ways to write a time, and still reads English", async () => {
    await useLanguage("vi");
    expect(parseRunsText("Chạy hằng ngày lúc 02:00")).toMatchObject({ hour: "2" });
    expect(parseRunsText("Mỗi 15 phút")).toMatchObject({ minute: "*/15", hour: "*" });
    expect(parseRunsText("Ngày thường lúc 09:30".normalize("NFD"))).toMatchObject({ hour: "9", minute: "30" });
    expect(parseRunsText("Every day at 02:00")).toMatchObject({ hour: "2" });
  });
});

describe("Temporal operations in the pseudo-language", () => {
  test.each(SCREENS)("%s has no text outside a message", async (...screen) => {
    await useLanguage("pseudo");
    await show(screen);
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...OPS_DATA])).toEqual([]);
  });
});
