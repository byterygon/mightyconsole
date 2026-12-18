// Message schedules (DOC-21 §6.8.4, OQ 158, 159; TSK-277): the draft's checks (a time already
// gone, an interval under a second, a cron pattern and its next runs), the Schedules tab of a
// stream with schedules on, the sheet's repeating kinds off below NATS 2.14, and Cancel's
// confirmation, against stub clients.
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { ProgressBus } from "@/app/progress";
import { loadPersisted, StoreProvider } from "@/app/store";
import type { NatsSchedule, NatsStreamInfo } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { profile as schema } from "@/tools/nats/profile";
import { EMPTY_SCHEDULE, cronRuns, draftOf, repeatWords, scheduleInput, scheduleProblems } from "@/tools/nats/schedule";
import { StreamTab } from "@/tools/nats/StreamTab";
import { resetTreeData } from "@/tools/nats/tree-data";
import type { TabProps } from "@/tools/types";
import { byRole, byText, cleanup, click, dialogWith, render, waitFor } from "./support/render";

afterEach(() => {
  cleanup();
  resetTreeData();
  localStorage.clear();
});

const NOW = new Date(2026, 11, 12, 10, 0, 0);

describe("the New schedule draft", () => {
  test("a time already gone, a second's interval and an empty cron are refused before sending", () => {
    const base = { ...EMPTY_SCHEDULE, subject: "r.sched.a", target: "r.due.a" };
    expect(scheduleProblems({ ...base, date: new Date(2026, 11, 12), time: "09:59:59" }, NOW, false)["when"]).toMatch(/passed/);
    expect(scheduleProblems({ ...base, date: new Date(2026, 11, 12), time: "10:00:01" }, NOW, false)).toEqual({});
    expect(scheduleProblems({ ...base, kind: "every", every: "500ms" }, NOW, false)["when"]).toMatch(/At least 1 s/);
    expect(scheduleProblems({ ...base, kind: "cron" }, NOW, false)["when"]).toBeDefined();
    expect(scheduleProblems({ ...base, target: "r.sched.a", kind: "every", every: "1s" }, NOW, false)["target"]).toBeDefined();
    expect(scheduleProblems({ ...base, target: "r.due.*", kind: "every", every: "1s" }, NOW, false)["target"]).toBeDefined();
    expect(scheduleProblems({ ...base, kind: "cron", cron: "0 0 9 * * *", timeZone: "Nowhere/Else" }, NOW, false)["timeZone"]).toBeDefined();
  });

  test("the input: at as UTC microseconds, every in ms, cron with its zone, a source only when it repeats", () => {
    const base = { ...EMPTY_SCHEDULE, subject: "r.sched.a", target: "r.due.a", source: "r.src", ttl: "1h" };
    expect(scheduleInput({ ...base, date: new Date(2026, 11, 12), time: "12:30:00" }, true)).toEqual({ subject: "r.sched.a", target: "r.due.a", atUs: new Date(2026, 11, 12, 12, 30).getTime() * 1000, ttlMs: 3_600_000 });
    expect(scheduleInput({ ...base, kind: "every", every: "30s" }, false)).toEqual({ subject: "r.sched.a", target: "r.due.a", everyMs: 30_000, source: "r.src" });
    expect(scheduleInput({ ...base, kind: "cron", cron: "0 0 9 * * *", timeZone: "Asia/Ho_Chi_Minh" }, false)).toMatchObject({ cron: "0 0 9 * * *", timeZone: "Asia/Ho_Chi_Minh" });
  });

  test("a six-field cron previews its next three runs in its zone, and reads as words", () => {
    const runs = cronRuns("0 0 9 * * *", "UTC", new Date(Date.UTC(2026, 11, 12, 10)));
    expect("runs" in runs && runs.runs).toHaveLength(3);
    expect("runs" in runs && runs.runs[0]).toMatch(/13 Dec 2026, 09:00/);
    expect(repeatWords({ pattern: "0 0 9 * * *", timeZone: "Asia/Ho_Chi_Minh" })).toMatch(/09:00 \(Asia\/Ho_Chi_Minh\)$/);
    expect(repeatWords({ pattern: "@every 30s" })).toBe("Every 30s");
    const { atUs: _, ...every } = schedule({ pattern: "@every 30s" });
    expect(draftOf(every)).toMatchObject({ kind: "every", every: "30s" });
  });
});

function record(): ProfileRecord {
  return { id: "01N", tool: "nats", version: 1, name: "edge-nats", createdAt: "x", updatedAt: "x", ...schema.defaults() };
}

function props(client: unknown): TabProps {
  return {
    tab: { id: "t1", tool: "nats", profileId: "01N", kind: "nats.stream", params: { stream: "REMINDERS", view: "schedules" }, title: "t", pinned: false },
    profile: record(),
    connId: "conn-1",
    client: client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
  };
}

async function mount(client: unknown) {
  const storage = new MemoryStorage();
  const persisted = await loadPersisted(storage, ["nats"]);
  return render(
    <ServicesContext.Provider value={{ decoder: inThreadArrowDecoder(), progress: new ProgressBus() } as never}>
      <StoreProvider persisted={persisted} storage={storage} saveDelayMs={0}>
        <StreamTab {...props(client)} />
      </StoreProvider>
    </ServicesContext.Provider>,
  );
}

function schedule(patch: Partial<NatsSchedule> = {}): NatsSchedule {
  const at = Date.UTC(2027, 0, 1, 7, 0, 0) * 1000;
  return { subject: "reminders.sched.invoice-58817", sequence: 41, pattern: "@at 2027-01-01T07:00:00Z", atUs: at, target: "reminders.due.invoice", size: 212, timeUs: at - 1, ...patch };
}

const REMINDERS: NatsStreamInfo = {
  config: { name: "REMINDERS", subjects: ["reminders.>"], storage: "file", retention: "limits", discard: "old", discardNewPerSubject: false, replicas: 1, allowDirect: true, allowRollup: true, denyDelete: false, denyPurge: false, allowMessageTtl: false, allowCounter: false, allowSchedules: true, allowAtomic: false, allowBatched: false, compression: "none", sealed: false, sources: [] },
  createdUs: 1_794_000_000_000_000,
  state: { messages: 3, bytes: 600, firstSequence: 1, lastSequence: 41, consumers: 0, subjects: 3, deleted: 0 },
  sources: [],
  subjectCounts: [],
};

function client(level: number) {
  const schedules = { list: vi.fn(async () => ({ schedules: [schedule()], truncated: false })), cancel: vi.fn(async () => ({ cancelled: true })), create: vi.fn() };
  const monitor = { watch: vi.fn(() => ({ chunks: async function* () {}, result: new Promise<never>(() => undefined), cancel: vi.fn() })), control: vi.fn(async () => ({})) };
  return {
    nats: {
      monitor,
      server: { info: vi.fn(async () => ({ server: { version: level >= 4 ? "2.14.10" : "2.12.15", connectUrls: [] }, jetstream: { apiLevel: level } })) },
      js: { schedules, streams: { info: vi.fn(async () => REMINDERS), list: vi.fn(async () => []) }, consumers: { list: vi.fn(async () => []) } },
    },
    messaging: { filter: { check: vi.fn(async () => ({ ok: true, errors: [] })) }, schemas: { inspect: vi.fn() }, encode: vi.fn() },
  };
}

describe("the Schedules tab (DOC-21 §6.8.4)", () => {
  test("lists what waits under the filter, with the time in the browser's zone and UTC on hover", async () => {
    const c = client(4);
    await mount(c);
    await waitFor(() => byText("reminders.sched.invoice-58817") !== null, "the schedule");
    expect(c.nats.js.schedules.list).toHaveBeenCalledWith({ connId: "conn-1", stream: "REMINDERS", subject: ">" });
    expect(byRole("tab", "Schedules")).not.toBeNull();
    expect(document.querySelector('[title="2027-01-01T07:00:00Z"]')).not.toBeNull();
    expect(byText("reminders.due.invoice")).not.toBeNull();
  });

  test("Cancel asks first, then purges the subject through cancel", async () => {
    const c = client(4);
    await mount(c);
    await waitFor(() => byRole("button", "More for reminders.sched.invoice-58817") !== null, "the row");
    await click(byRole("button", "More for reminders.sched.invoice-58817"));
    await click(byRole("menuitem", "Cancel schedule…"));
    await waitFor(() => dialogWith("Cancel the schedule on reminders.sched.invoice-58817?") !== null, "the confirmation");
    expect(c.nats.js.schedules.cancel).not.toHaveBeenCalled();
    await click(byRole("button", "Cancel schedule"));
    await waitFor(() => c.nats.js.schedules.cancel.mock.calls.length === 1, "the call");
    expect(c.nats.js.schedules.cancel).toHaveBeenCalledWith({ connId: "conn-1", stream: "REMINDERS", subject: "reminders.sched.invoice-58817" });
  });

  test("on NATS 2.12 the sheet offers only At a time: Every and Cron are off with the reason", async () => {
    const c = client(3);
    await mount(c);
    await waitFor(() => byRole("button", "New schedule…") !== null, "the button");
    await waitFor(() => c.nats.server.info.mock.calls.length > 0, "the level");
    await click(byRole("button", "New schedule…"));
    await waitFor(() => byRole("radio", "Every") !== null || byRole("button", "Every") !== null, "the sheet");
    const every = (byRole("radio", "Every") ?? byRole("button", "Every")) as HTMLElement;
    expect(every.getAttribute("title")).toBe("Needs NATS 2.14. edge-nats runs 2.12.15.");
    expect(every.hasAttribute("disabled") || every.getAttribute("aria-disabled") === "true" || every.hasAttribute("data-disabled")).toBe(true);
  });
});
