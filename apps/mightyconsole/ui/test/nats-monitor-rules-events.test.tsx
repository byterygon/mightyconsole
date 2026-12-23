// The NATS Monitor's Health rules and Events (DOC-28 §3.5, §3.6, TSK-192 batch 2): the thresholds
// on the profile as patches over the built-in table, the sheet (changed values, Reset, removed
// streams, Save through the profile, read only without the right to edit it), the events' words
// and links, the filters, the refused subscription, and both in Vietnamese and the
// pseudo-language.
import { afterEach, describe, expect, test, vi } from "vitest";
import { describeError } from "@/app/messages";
import type { ProfileRecord } from "@/profiles/record";
import { EventsView, eventDetail, eventPlace, kindLabel } from "@/tools/nats/monitor/EventsView";
import { HealthRulesSheet, mayEditProfile } from "@/tools/nats/monitor/HealthRulesSheet";
import type { MonitorEvent } from "@/tools/nats/monitor/model";
import { BUILT_IN, applyPatch, changedCount, orphans, problems, profileRules, streamPatch, withField, withStreamPatch, withoutRule } from "@/tools/nats/monitor/rules";
import { profile as schema } from "@/tools/nats/profile";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, byRole, byText, cleanup, click, render, settle, type, useLanguage, waitFor } from "./support/render";

afterEach(async () => {
  cleanup();
  await useLanguage("en");
});

const EXTRAS = { monitor: { defaults: { ackPending: { warning: 70 } }, streams: { ORDERS: { nearLimit: { warning: 85 }, quiet: { on: true } }, LEGACY_ORDERS: { idleWithWork: { on: false }, paused: { on: true } } } } };

const record = (patch: Partial<ProfileRecord> = {}): ProfileRecord => ({ id: "01N", tool: "nats", version: 2, name: "edge-nats", createdAt: "x", updatedAt: "x", ...schema.defaults(), extras: { ...schema.defaults().extras, ...EXTRAS }, ...patch });

describe("thresholds on the profile", () => {
  test("a stream's patch over the profile's defaults over the built-in table", () => {
    const base = profileRules(EXTRAS);
    expect(base.ackPending.warning).toBe(70);
    expect(base.nearLimit.warning).toBe(BUILT_IN.nearLimit.warning);
    const rules = applyPatch(base, streamPatch(EXTRAS, "ORDERS"));
    expect(rules.nearLimit).toEqual({ ...BUILT_IN.nearLimit, warning: 85 });
    expect(rules.quiet.on).toBe(true);
    expect(streamPatch(EXTRAS, "NOPE")).toEqual({});
  });

  test("a value equal to the default drops the field, an empty rule and an empty stream go", () => {
    const base = profileRules(EXTRAS);
    let p = streamPatch(EXTRAS, "ORDERS");
    p = withField(p, base, "nearLimit", "warning", 80);
    expect(p.nearLimit).toBeUndefined();
    p = withoutRule(p, "quiet");
    expect(changedCount(p)).toBe(0);
    const extras = withStreamPatch(EXTRAS, "ORDERS", p);
    expect(Object.keys((extras["monitor"] as { streams: object }).streams)).toEqual(["LEGACY_ORDERS"]);
    const none = withStreamPatch(withStreamPatch({}, "A", {}), "A", {});
    expect(none).toEqual({});
  });

  test("thresholds of streams that no longer exist, and what the server would refuse", () => {
    expect(orphans(EXTRAS, new Set(["ORDERS"]))).toEqual(["LEGACY_ORDERS"]);
    expect(problems(BUILT_IN)).toEqual({});
    expect(problems({ ...BUILT_IN, nearLimit: { ...BUILT_IN.nearLimit, warning: 97 } })).toEqual({ "nearLimit.warning": "order" });
    expect(problems({ ...BUILT_IN, backlogGrows: { ...BUILT_IN.backlogGrows, samples: 1 } })).toEqual({ "backlogGrows.samples": "range" });
  });

  test("who may change them: whoever may edit the profile", () => {
    expect(mayEditProfile({})).toBe(true);
    expect(mayEditProfile({ access: "owner" })).toBe(true);
    expect(mayEditProfile({ access: "edit" })).toBe(true);
    expect(mayEditProfile({ access: "use" })).toBe(false);
  });
});

function sheet(p: ProfileRecord, updateProfile: ((change: (r: ProfileRecord) => ProfileRecord) => Promise<void>) | undefined, onOpenChange = vi.fn()) {
  return render(<HealthRulesSheet open onOpenChange={onOpenChange} stream="ORDERS" consumers={["billing", "fraud-check"]} existing={new Set(["ORDERS", "PAYMENTS"])} profile={p} updateProfile={updateProfile} note={describeError} />);
}

describe("the Health rules sheet", () => {
  test("shows the stream's values as changed, saves a change, a reset and a deleted stream to the profile", async () => {
    let saved: ProfileRecord | null = null;
    const updateProfile = vi.fn(async (change: (r: ProfileRecord) => ProfileRecord) => {
      saved = change(record());
    });
    const onOpenChange = vi.fn();
    sheet(record(), updateProfile, onOpenChange);
    await waitFor(() => byText("Health rules · ORDERS") !== null, "the sheet");
    expect(byText("billing, fraud-check")).not.toBeNull();
    expect([...document.querySelectorAll("table")].map((t) => t.getAttribute("aria-label"))).toEqual(["Rules for the stream", "Rules for its consumers"]);
    expect(document.querySelectorAll('[data-slot="badge"]').length).toBeGreaterThanOrEqual(2);
    const warning = byRole("textbox", "Near a limit · Warning at") as HTMLInputElement;
    expect(warning.value).toBe("85");
    // Ack pending warns at the profile's 70, not the table's 80.
    expect((byRole("textbox", "Ack pending saturated · Warning at") as HTMLInputElement).value).toBe("70");
    await type(byRole("textbox", "Backlog grows · time to drain over") as HTMLInputElement, "45");
    await click(byRole("button", "Reset No new message for a while to the default"));
    await click(byRole("button", "Delete the thresholds of LEGACY_ORDERS"));
    expect(await axeViolations()).toEqual([]);
    await click(byRole("button", "Save"));
    await waitFor(() => updateProfile.mock.calls.length === 1, "the save");
    const monitor = saved!.extras["monitor"] as { defaults: object; streams: Record<string, object> };
    expect(monitor.defaults).toEqual({ ackPending: { warning: 70 } });
    expect(monitor.streams).toEqual({ ORDERS: { nearLimit: { warning: 85 }, backlogGrows: { drainMs: 45 * 60_000 } } });
    await waitFor(() => onOpenChange.mock.calls.some((c) => c[0] === false), "closed");
  });

  test("a unit stands inside its field, not after it", async () => {
    sheet(record(), vi.fn());
    await waitFor(() => byText("Health rules · ORDERS") !== null, "the sheet");
    // The unit is drawn over the field's own box, so it sits beside the number inside the frame.
    const unit = (name: string) => byRole("textbox", name)!.closest<HTMLElement>('[data-slot="number-input"]')!.parentElement!.querySelector('[data-slot="field-unit"]');
    expect(unit("Near a limit · Warning at")?.textContent).toBe("%");
    expect(unit("No new message for a while · quiet after")?.textContent).toBe("min");
    // A count has no unit.
    expect(unit("Backlog grows · pending rose over")).toBeNull();
  });

  test("a threshold the server would refuse: Save marks it, says why and moves focus to it", async () => {
    const updateProfile = vi.fn();
    sheet(record(), updateProfile);
    await waitFor(() => byText("Health rules · ORDERS") !== null, "the sheet");
    await type(byRole("textbox", "Near a limit · Warning at") as HTMLInputElement, "99");
    expect((byRole("button", "Save") as HTMLButtonElement).disabled).toBe(false);
    expect(byText("At most the critical threshold")).toBeNull();
    await click(byRole("button", "Save"));
    await waitFor(() => byText("At most the critical threshold") !== null, "the order problem");
    expect(document.activeElement).toBe(byRole("textbox", "Near a limit · Warning at"));
    expect(updateProfile).not.toHaveBeenCalled();
  });

  test("a wrong number of a rule that is off: Save moves focus to the rule's checkbox", async () => {
    const updateProfile = vi.fn();
    sheet(record(), updateProfile);
    await waitFor(() => byText("Health rules · ORDERS") !== null, "the sheet");
    await type(byRole("textbox", "Near a limit · Warning at") as HTMLInputElement, "99");
    const on = byRole("checkbox", /Near a limit/)!;
    await click(on);
    await click(byRole("button", "Save"));
    expect(document.activeElement).toBe(on);
    expect(on.getAttribute("aria-invalid")).toBe("true");
    // On again, Save goes to the number itself.
    await click(on);
    await click(byRole("button", "Save"));
    expect(document.activeElement).toBe(byRole("textbox", "Near a limit · Warning at"));
    expect(updateProfile).not.toHaveBeenCalled();
  });

  test("read only without the right to edit the profile", async () => {
    sheet(record({ access: "use" }), vi.fn());
    await waitFor(() => byText("Health rules · ORDERS") !== null, "the sheet");
    expect(byText(/Read only. Changing thresholds needs the right to edit the profile edge-nats/)).not.toBeNull();
    expect(byRole("button", "Save")).toBeNull();
    expect((byRole("textbox", "Near a limit · Warning at") as HTMLInputElement).disabled).toBe(true);
    expect(byText("Kept for streams that no longer exist")).toBeNull();
  });
});

const T0 = 1_794_000_000_000;
const EVENTS: MonitorEvent[] = [
  { seq: 1, tMs: T0 - 9000, kind: "STREAM.LEADER_ELECTED", stream: "INVENTORY", advisory: { leader: "nats-1" } },
  { seq: 2, tMs: T0 - 8000, kind: "CONSUMER.MSG_NAKED", stream: "ORDERS", consumer: "billing", streamSeq: 77, deliveries: 3 },
  { seq: 3, tMs: T0 - 7000, kind: "CONSUMER.MSG_TERMINATED", stream: "ORDERS", consumer: "fraud-check", streamSeq: 55, advisory: { reason: "card country not allowed" } },
  { seq: 4, tMs: T0 - 6000, kind: "CONSUMER.MAX_DELIVERIES", stream: "ORDERS", consumer: "fraud-check", streamSeq: 12, deliveries: 5 },
  { seq: 5, tMs: T0 - 5000, kind: "CONSUMER.DELETED", stream: "ORDERS", consumer: "tmp-1" },
];

describe("the Events view", () => {
  test("each kind in words, with its numbers and one place", () => {
    expect(kindLabel("CONSUMER.MAX_DELIVERIES")).toBe("Max deliveries");
    expect(kindLabel("STREAM.SOMETHING_NEW")).toBe("STREAM.SOMETHING_NEW");
    expect(eventDetail(EVENTS[3]!)).toBe("seq 12 · 5 deliveries");
    expect(eventDetail(EVENTS[2]!)).toBe('seq 55 · -TERM: "card country not allowed"');
    expect(eventDetail(EVENTS[1]!)).toBe("seq 77 · NAK, delivery 3");
    expect(eventDetail(EVENTS[0]!)).toBe("leader nats-1");
    expect(eventPlace(EVENTS[3]!)).toMatchObject({ kind: "nats.consumer", params: { stream: "ORDERS", consumer: "fraud-check", view: "deadLetters" }, label: "Show dead letters" });
    expect(eventPlace(EVENTS[1]!)).toMatchObject({ kind: "nats.stream", params: { stream: "ORDERS", view: "messages", seq: 77 }, label: "Show message" });
    expect(eventPlace(EVENTS[0]!)).toMatchObject({ kind: "nats.stream", params: { stream: "INVENTORY" }, label: "Open stream" });
    expect(eventPlace(EVENTS[4]!)).toBeNull();
  });

  test("newest first, filtered by the text, followed by a link", async () => {
    const go = vi.fn();
    render(<EventsView events={EVENTS} denied={false} go={go} />);
    const rows = () => [...document.querySelectorAll("tbody tr")].map((r) => r.textContent ?? "");
    expect(rows()[0]).toContain("Consumer deleted");
    expect(rows()[4]).toContain("Leader elected");
    expect(byText(/5 events in the last hour/)).not.toBeNull();
    await type(document.querySelector<HTMLInputElement>('input[type=search][aria-label="Filter events"]')!, "card country");
    await waitFor(() => rows().length === 1, "the filter");
    await click(byRole("button", "Show dead letters"));
    expect(go).toHaveBeenCalledWith({ kind: "nats.consumer", params: { stream: "ORDERS", consumer: "fraud-check", view: "deadLetters" }, title: "fraud-check" }, expect.anything());
    expect(await axeViolations()).toEqual([]);
  });

  test("filters that match nothing offer Clear filters", async () => {
    render(<EventsView events={EVENTS} denied={false} go={vi.fn()} />);
    await type(document.querySelector<HTMLInputElement>('input[type=search][aria-label="Filter events"]')!, "nope");
    await waitFor(() => byText("No events match the filters") !== null, "no match");
    await click(byRole("button", "Clear filters"));
    await waitFor(() => document.querySelectorAll("tbody tr").length === EVENTS.length, "every event again");
  });

  test("an account that may not subscribe to advisories says so", () => {
    render(<EventsView events={[]} denied go={vi.fn()} />);
    expect(byText("This account may not subscribe to advisories")).not.toBeNull();
    expect(byText(/refused the subscription to \$JS\.EVENT\.ADVISORY\.>/)).not.toBeNull();
    // The way out is a button with its words, not an icon alone (ev-noperm).
    expect(byRole("button", "Copy the subject")!.textContent).toContain("Copy the subject");
  });

  test("each filter names what it filters", () => {
    render(<EventsView events={EVENTS} denied={false} go={vi.fn()} />);
    for (const [name, all] of [["Kind", "All kinds"], ["Stream", "All streams"], ["Consumer", "All consumers"]] as const) {
      const trigger = byRole("combobox", name)!;
      expect(trigger.textContent).toContain(name);
      expect(trigger.textContent).toContain(all);
    }
  });
});

describe("in other languages", () => {
  test("the sheet in Vietnamese", async () => {
    await useLanguage("vi");
    sheet(record(), vi.fn());
    await waitFor(() => byText("Quy tắc tình trạng · ORDERS") !== null, "the sheet");
    expect(byText("Quy tắc cho consumer của stream")).not.toBeNull();
  });

  test("the events in Vietnamese", async () => {
    await useLanguage("vi");
    render(<EventsView events={EVENTS} denied={false} go={vi.fn()} />);
    expect(byText("Quá số lần giao")).not.toBeNull();
    expect(byText("seq 12 · giao 5 lần")).not.toBeNull();
  });

  const allowed = [...DATA, ...NOT_YET, "ORDERS", "LEGACY_ORDERS", "billing", "fraud-check", "edge-nats", "x", "Close"];

  test("the sheet in the pseudo-language: no hard-coded words", async () => {
    await useLanguage("pseudo");
    sheet(record(), vi.fn());
    await settle();
    expect(leftovers(document.body, allowed)).toEqual([]);
  });

  test("the events in the pseudo-language: no hard-coded words", async () => {
    await useLanguage("pseudo");
    render(<EventsView events={EVENTS} denied={false} go={vi.fn()} />);
    await settle();
    expect(leftovers(document.body, [...allowed, "INVENTORY", "nats-1", "card", "country", "not", "allowed", "tmp-1", "JS.EVENT.ADVISORY.", "TERM", "NAK", "Clear", "search"])).toEqual([]);
  });
});
