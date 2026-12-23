// Dead letters in the Consumer tab (DOC-28 §3.7, §3.8, TSK-192 batch 3): the list from
// `nats.deadLetters.list`, Dismiss kept in the browser, the selected message read with decoding,
// Create a dead-letter stream, Deliver again (the subject, other consumers that also take it,
// Nats-Msg-Id, delete the originals with the server's confirmation, the result per sequence),
// a role without nats.destroy, and Vietnamese and the pseudo-language.
import type { ReactNode } from "react";
import { RpcError } from "@byterygon/ambidex";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AccessProvider } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { Me, NatsConsumerInfo, NatsDeadLettersList, NatsStreamConfig, PermissionGrant } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { fmt } from "@/tools/nats/format";
import { ACCOUNT_SUBJECTS, DeadLettersView, alsoReceive, captureName, captureSubjectProblem, captureSubjects, messageRow, subjectsCollide } from "@/tools/nats/monitor/DeadLetters";
import { profile as schema } from "@/tools/nats/profile";
import { capturesDeadLetters } from "@/tools/nats/monitor/model";
import { resetTreeData } from "@/tools/nats/tree-data";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, byRole, byText, cleanup, click, render, settle, type, useLanguage, waitFor } from "./support/render";

afterEach(async () => {
  cleanup();
  resetTreeData();
  localStorage.clear();
  await useLanguage("en");
});

const T0 = 1_794_000_000_000;
const LIST: NatsDeadLettersList = {
  rows: [
    { streamSeq: 412, reason: "maxDeliveries", tMs: T0 - 1000, deliveries: 5, inStream: true, subject: "orders.paid" },
    { streamSeq: 355, reason: "terminated", tMs: T0 - 2000, deliveries: 2, inStream: true, subject: "orders.paid" },
    { streamSeq: 101, reason: "maxDeliveries", tMs: T0 - 9000, deliveries: 5, inStream: false },
  ],
  captureStreams: [],
  advisoriesLive: true,
  truncated: false,
};

const consumer = (name: string, filterSubjects: string[]): NatsConsumerInfo => ({ name, config: { filterSubjects } }) as unknown as NatsConsumerInfo;
const CONSUMERS = [consumer("fraud-check", ["orders.>"]), consumer("billing", ["orders.paid"]), consumer("shipping", ["orders.shipped"]), consumer("analytics", [])];
const STREAM = { replicas: 3, duplicateWindowMs: 120_000 } as NatsStreamConfig;

function fakeClient(list: NatsDeadLettersList = LIST) {
  const calls: Record<string, unknown[]> = { redeliver: [], deleteOriginals: [], create: [] };
  const client = {
    nats: {
      deadLetters: {
        list: vi.fn(async () => list),
        redeliver: vi.fn(async (input: { sequences: number[] }) => {
          calls["redeliver"]!.push(input);
          return { redeliveryId: "rd-1", results: input.sequences.map((sequence, i) => (i === 0 ? { sequence, outcome: "delivered", newSequence: 900 + i } : { sequence, outcome: "failed", error: "no JetStream ack within 5 s" })) };
        }),
        deleteOriginals: vi.fn(async (input: unknown) => {
          calls["deleteOriginals"]!.push(input);
          return { results: [] };
        }),
      },
      js: {
        consumers: { list: vi.fn(async () => CONSUMERS) },
        streams: {
          getMessage: vi.fn(async () => ({ source: "ORDERS", subject: "orders.paid", sequence: "412", timestampUs: T0 * 1000, timestampKind: "stored", headers: [{ name: "Nats-Msg-Id", value: "a", encoding: "text" }], payloadRaw: btoa('{"orderId":"48230"}'), payloadSize: 19, payloadTruncated: false, payloadText: '{"orderId":"48230"}', payloadCodec: "json" })),
          create: vi.fn(async (input: unknown) => {
            calls["create"]!.push(input);
            return {};
          }),
          list: vi.fn(async () => []),
        },
      },
    },
  };
  return { client: client as unknown as MightyClient, calls, raw: client };
}

const record = (): ProfileRecord => ({ id: "01N", tool: "nats", version: 2, name: "edge-nats", createdAt: "x", updatedAt: "x", ...schema.defaults() });

function view(client: MightyClient, wrap: (ui: ReactNode) => ReactNode = (ui) => ui) {
  return render(<>{wrap(<DeadLettersView client={client} note={describeError} connId="conn-1" profile={record()} stream="ORDERS" consumer="fraud-check" streamConfig={STREAM} reload={0} onCount={() => {}} />)}</>);
}

const rowOf = (seq: number) => [...document.querySelectorAll("tbody tr")].find((r) => r.textContent?.includes(String(seq))) ?? null;
const check = (seq: number) => click(byRole("checkbox", `Select sequence ${seq}`));

test("other consumers that also take the subject get the copies too", () => {
  expect(alsoReceive(CONSUMERS, "fraud-check", ["orders.paid"])).toEqual(["analytics", "billing"]);
  expect(alsoReceive(CONSUMERS, "fraud-check", ["retry.fraud"])).toEqual(["analytics"]);
});

test("a read message becomes a row of the message viewer: bytes decoded, absent fields null", () => {
  const row = messageRow({ source: "ORDERS", subject: "orders.paid", sequence: "412", timestampUs: 1_700_000_000_000_000, timestampKind: "stored", headers: [{ name: "Nats-Msg-Id", value: "a", encoding: "text" }], payloadRaw: btoa("hi"), payloadSize: 2, payloadTruncated: false, payloadCodec: "utf8" }, 412);
  expect(row).toMatchObject({ rowId: "412", subject: "orders.paid", timestampUs: "1700000000000000", headers: [["Nats-Msg-Id", "a", "text"]], keyRaw: null, replyTo: null, payloadText: null, decodeError: null });
  expect([...row.payloadRaw]).toEqual([104, 105]);
});

describe("a dead-letter stream's subjects (DOC-28 OQ 28)", () => {
  const MAX = "$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.";
  test("a line is a pattern under one of the two advisories, naming a stream and a consumer", () => {
    for (const ok of [...captureSubjects("ORDERS"), ...captureSubjects("ORDERS", "billing"), ...ACCOUNT_SUBJECTS, `${MAX}*.billing`, `${MAX}ORDERS.*`]) expect(captureSubjectProblem(ok, [])).toBeNull();
    expect(captureSubjectProblem("orders.>", [])).toMatch(/Not a dead-letter advisory/);
    expect(captureSubjectProblem("$JS.EVENT.ADVISORY.>", [])).toMatch(/Not a dead-letter advisory/);
    expect(captureSubjectProblem(`${MAX}ORDERS`, [])).toMatch(/name only a stream and a consumer/);
    expect(captureSubjectProblem(`${MAX}ORDERS.billing.x`, [])).toMatch(/name only a stream and a consumer/);
    expect(captureSubjectProblem(`${MAX}ORDERS.>.x`, [])).not.toBeNull();
    expect(captureSubjectProblem("", [])).not.toBeNull();
    expect(captureSubjectProblem(`${MAX}ORDERS.billing`, [`${MAX}ORDERS.>`])).toMatch(/Overlaps/);
    expect(captureSubjectProblem(`${MAX}ORDERS.billing`, [`${MAX}PAYMENTS.>`, ""])).toBeNull();
  });

  test("patterns collide when a subject matches both", () => {
    expect(subjectsCollide("a.>", "a.b")).toBe(true);
    expect(subjectsCollide("a.*", "*.b")).toBe(true);
    expect(subjectsCollide("a.>", "a")).toBe(false);
    expect(subjectsCollide("a.b", "a.c")).toBe(false);
    expect(subjectsCollide("a.*", "a.b.c")).toBe(false);
  });

  test("the Monitor badges a dead-letter stream of a stream, of one consumer, or of the account", () => {
    for (const subjects of [captureSubjects("ORDERS"), captureSubjects("ORDERS", "billing"), ACCOUNT_SUBJECTS]) expect(capturesDeadLetters(subjects)).toBe(true);
    expect(capturesDeadLetters(["orders.>"])).toBe(false);
  });

  test("the default name follows the scope", () => {
    expect(captureName(captureSubjects("ORDERS"), "ORDERS", "billing")).toBe("ORDERS_DLQ");
    expect(captureName(captureSubjects("ORDERS", "billing"), "ORDERS", "billing")).toBe("ORDERS_billing_DLQ");
    expect(captureName(ACCOUNT_SUBJECTS, "ORDERS", "billing")).toBe("DEAD_LETTERS");
  });
});

describe("the Dead letters view", () => {
  test("lists the dead letters, says where they come from, dismisses in this browser and reads a message", async () => {
    const { client } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    expect(byText("Only advisories seen in the last hour")).not.toBeNull();
    expect(rowOf(412)!.textContent).toContain("still in the stream");
    expect(rowOf(101)!.textContent).toContain("no longer in the stream");
    await click(byRole("button", "412"));
    await waitFor(() => byText("seq 412 · orders.paid") !== null, "the message");
    expect(byText("Nats-Msg-Id")).not.toBeNull();
    // In the message viewer's tabs (the mockup's Value, Headers, Raw, Metadata).
    for (const tab of ["Value", "Headers", "Raw", "Metadata"]) expect(byRole("tab", tab)).not.toBeNull();
    await check(101);
    await click(byRole("button", "Dismiss"));
    await waitFor(() => rowOf(101) === null, "dismissed");
    expect(localStorage.getItem("mightyconsole:@human%3Aaccount%3A01ADMIN:natsDeadLetters.01N.ORDERS.fraud-check")).toContain("101");
    expect(await axeViolations()).toEqual([]);
  });

  test("the Schema tab of a message shows its schema, as the stream's Messages do", async () => {
    const { client, raw } = fakeClient();
    const getMessage = raw.nats.js.streams.getMessage;
    const plain = getMessage.getMockImplementation()!;
    getMessage.mockImplementation(async () => ({ ...(await plain()), schemaRef: "local:orders#lab.orders.Order" }) as never);
    const inspect = vi.fn(async () => ({ text: "message Order { string orderId = 1; }", jsonSchema: null }));
    Object.assign(raw, { messaging: { schemas: { inspect } } });
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    await click(byRole("button", "412"));
    await waitFor(() => byRole("tab", "Schema") !== null, "the message");
    await click(byRole("tab", "Schema"));
    await click(byRole("button", "Show the schema"));
    await waitFor(() => byText(/message Order/) !== null, "the schema");
    expect(inspect).toHaveBeenCalledWith(expect.objectContaining({ connId: "conn-1", messageType: "lab.orders.Order" }));
  });

  test("Create a dead-letter stream: this stream's subjects, its name, 7 days, 256 MiB, the stream's replicas", async () => {
    const { client, calls } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    await click(byRole("button", /Create a dead-letter stream/));
    await waitFor(() => byText("Create stream") !== null, "the sheet");
    await click(byRole("button", "Create stream"));
    await waitFor(() => calls["create"]!.length === 1, "created");
    const { config } = calls["create"]![0] as { config: NatsStreamConfig };
    expect(config).toMatchObject({ name: "ORDERS_DLQ", subjects: captureSubjects("ORDERS"), storage: "file", retention: "limits", maxAgeMs: 7 * 86_400_000, maxBytes: 256 * 1024 ** 2, replicas: 3 });
  });

  test("Create a dead-letter stream: narrowed to the consumer, another line, a refused line, NATS's overlap in plain words", async () => {
    const { client, calls, raw } = fakeClient();
    raw.nats.js.streams.list.mockResolvedValue([{ name: "PAYMENTS_DLQ", subjects: ["$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.ORDERS.>"] }] as never);
    raw.nats.js.streams.create.mockRejectedValueOnce(new RpcError("InvalidArgument", "subjects overlap with an existing stream", { details: { kind: "Invalid", system: "nats", message: "subjects overlap with an existing stream", retryable: false, field: "subjects", remote: { code: "10065" } } }));
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    await click(byRole("button", /Create a dead-letter stream/));
    await click(byRole("button", "Only fraud-check"));
    expect((byRole("textbox", /^Name\*?$/) as HTMLInputElement).value).toBe("ORDERS_fraud-check_DLQ");
    expect((byRole("textbox", "Subject 1") as HTMLInputElement).value).toBe("$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.ORDERS.fraud-check");
    await click(byRole("button", "Add a subject"));
    await type(byRole("textbox", "Subject 3") as HTMLInputElement, "orders.paid");
    // Back to every consumer and narrowed again: the added line stays.
    await click(byRole("button", "Every consumer of ORDERS"));
    expect((byRole("textbox", "Subject 1") as HTMLInputElement).value).toBe("$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.ORDERS.>");
    await click(byRole("button", "Only fraud-check"));
    expect((byRole("textbox", "Subject 3") as HTMLInputElement).value).toBe("orders.paid");
    // Not marked while typing; Create marks the line and moves focus to it.
    expect(byText(/Not a dead-letter advisory/)).toBeNull();
    await click(byRole("button", "Create stream"));
    await waitFor(() => byText(/Not a dead-letter advisory/) !== null, "refused with the reason");
    expect(document.activeElement).toBe(byRole("textbox", "Subject 3"));
    expect(raw.nats.js.streams.create).not.toHaveBeenCalled();
    await click(byRole("button", "Remove subject 3"));
    await click(byRole("button", "Create stream"));
    await waitFor(() => byText(/PAYMENTS_DLQ already takes some of these advisories/) !== null, "the overlap named");
    expect(calls["create"]).toHaveLength(0);
  });

  test("Create a dead-letter stream is a form sheet: basics first, a wrong field in the closed section opened and focused, a fresh form each time", async () => {
    const { client, calls } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    await click(byRole("button", /Create a dead-letter stream/));
    const sheet = () => document.querySelector('[data-slot="sheet-content"]');
    await waitFor(() => sheet() !== null, "the sheet");
    const section = () => document.querySelector<HTMLElement>("[data-slot=form-section] > button")!;
    expect(section().textContent).toBe("Storage and replicas");
    expect(section().getAttribute("aria-expanded")).toBe("false");
    expect((byRole("textbox", "Max age") as HTMLInputElement).value).toBe("7d");
    expect(await axeViolations()).toEqual([]);
    await click(section());
    await type(byRole("textbox", "Replicas") as HTMLInputElement, "9");
    await click(section());
    await click(byRole("button", "Create stream"));
    expect(section().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(byRole("textbox", "Replicas"));
    expect(calls["create"] ?? []).toHaveLength(0);
    await type(byRole("textbox", /^Name\*?$/) as HTMLInputElement, "");
    await click(byRole("button", "Create stream"));
    expect(document.activeElement).toBe(byRole("textbox", /^Name\*?$/));
    await click(byRole("button", "Cancel"));
    await waitFor(() => sheet() === null, "closed");
    await click(byRole("button", /Create a dead-letter stream/));
    await waitFor(() => sheet() !== null, "the sheet again");
    expect((byRole("textbox", /^Name\*?$/) as HTMLInputElement).value).toBe("ORDERS_DLQ");
    expect(section().getAttribute("aria-expanded")).toBe("false");
  });

  test("Deliver again: the warning for other consumers, copies of the chosen ones, delete after, the result", async () => {
    const { client, calls } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    await check(412);
    await check(355);
    await click(byRole("button", /Deliver again/));
    await waitFor(() => byText(/analytics, billing also take orders.paid/) !== null, "the warning");
    expect(byText("Off: inside the 2 min duplicate window the copy would be ignored.")).not.toBeNull();
    await click(byRole("checkbox", "Delete the originals after delivery"));
    await click(byRole("button", /Deliver and delete/));
    await waitFor(() => byText("Delivered 1 of 2 messages again") !== null, "the result");
    expect(calls["redeliver"]![0]).toMatchObject({ connId: "conn-1", stream: "ORDERS", sequences: [355, 412], keepMsgId: false });
    expect(calls["deleteOriginals"]![0]).toEqual({ connId: "conn-1", stream: "ORDERS", redeliveryId: "rd-1" });
    expect(byText("failed: no JetStream ack within 5 s")).not.toBeNull();
    await click(byRole("button", "Close"));
    await waitFor(() => rowOf(355)?.textContent?.includes("delivered again as 900") ?? false, "marked");
  });

  test("another subject must be a plain subject", async () => {
    const { client, calls } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    await check(412);
    await click(byRole("button", /Deliver again/));
    await waitFor(() => byText("Another subject") !== null, "the dialog");
    await click([...document.querySelectorAll("[role=radio]")][1] ?? null);
    await type(byRole("textbox", "Another subject") as HTMLInputElement, "retry.*");
    expect((byRole("button", "Deliver 1 message") as HTMLButtonElement).disabled).toBe(false);
    expect(byText(/Wildcards \* and > only subscribe/)).toBeNull();
    await click(byRole("button", "Deliver 1 message"));
    expect(byText(/Wildcards \* and > only subscribe/)).not.toBeNull();
    expect(document.activeElement).toBe(byRole("textbox", "Another subject"));
    await type(byRole("textbox", "Another subject") as HTMLInputElement, "");
    await click(byRole("button", "Deliver 1 message"));
    expect(byText("Type a subject")).not.toBeNull();
    expect(calls["redeliver"] ?? []).toHaveLength(0);
  });

  test("without nats.destroy, deleting the originals is off with the reason", async () => {
    const grant = (perm: string): PermissionGrant => ({ perm, everywhere: false, scope: ["profile:01N"] });
    const me = { user: "human:local:bob", displayName: "Bob", tenant: "default", groups: [], workspaces: [], roles: [{ role: "operator", scope: ["profile:01N"], via: "direct" }], permissions: [grant("nats.read"), grant("nats.write")] } as unknown as Me;
    const { client } = fakeClient();
    view(client, (ui) => <AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>{ui}</AccessProvider>);
    await waitFor(() => rowOf(412) !== null, "rows");
    await check(412);
    await click(byRole("button", /Deliver again/));
    await waitFor(() => byRole("checkbox", "Delete the originals after delivery") !== null, "the dialog");
    expect(byRole("checkbox", "Delete the originals after delivery")!.getAttribute("aria-disabled") ?? (byRole("checkbox", "Delete the originals after delivery") as HTMLButtonElement).disabled).toBeTruthy();
    expect(byText(/nats\.destroy/)).not.toBeNull();
  });
});

describe("what the view says about its source, and why Deliver again is off", () => {
  const withStreams = (advisoriesLive: boolean, rows = LIST.rows): NatsDeadLettersList => ({ ...LIST, rows, captureStreams: ["DEAD_LETTERS", "ORDERS_DLQ"], advisoriesLive });
  const deliverAgain = () => byRole("button", /Deliver again/) as HTMLButtonElement;

  test("a capture stream alone, or with the advisories, never claims the last hour for the stream", async () => {
    view(fakeClient(withStreams(false)).client);
    await waitFor(() => rowOf(412) !== null, "rows");
    expect(byText("From the dead-letter stream DEAD_LETTERS, ORDERS_DLQ")).not.toBeNull();
    cleanup();
    view(fakeClient(withStreams(true)).client);
    await waitFor(() => rowOf(412) !== null, "rows");
    expect(byText("From the dead-letter stream DEAD_LETTERS, ORDERS_DLQ and the Monitor's advisories of the last hour")).not.toBeNull();
  });

  test("the empty state names the stream, or the hour when there is only the advisories", async () => {
    view(fakeClient(withStreams(false, [])).client);
    await waitFor(() => byText("No dead letters in DEAD_LETTERS, ORDERS_DLQ") !== null, "the empty state");
    cleanup();
    view(fakeClient({ ...LIST, rows: [] }).client);
    await waitFor(() => byText("No dead letters in the last hour") !== null, "the empty state");
  });

  test("the advisory's time has its date, in the table and in the message pane", async () => {
    const { client } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    expect(rowOf(412)!.textContent).toContain(fmt().dateTime(new Date(T0 - 1000)));
    await click(byRole("button", "412"));
    await waitFor(() => byText(new RegExp(`5 · max deliveries ${fmt().dateTime(new Date(T0 - 1000)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)) !== null, "the Deliveries line");
  });

  test("every off state of Deliver again says why", async () => {
    const { client } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    expect(deliverAgain().disabled).toBe(true);
    expect(deliverAgain().title).toBe("Select the dead letters to deliver again.");
    await check(101);
    expect(deliverAgain().disabled).toBe(true);
    expect(deliverAgain().title).toMatch(/gone from the stream or was delivered again/);
    await check(412);
    expect(deliverAgain().disabled).toBe(false);
    expect(deliverAgain().title).toBe("");
  });

  test("a counter stream: the reason is the counter's", async () => {
    const { client } = fakeClient();
    render(<DeadLettersView client={client} note={describeError} connId="conn-1" profile={record()} stream="ORDERS" consumer="fraud-check" streamConfig={{ ...STREAM, allowCounter: true }} reload={0} onCount={() => {}} />);
    await waitFor(() => rowOf(412) !== null, "rows");
    await check(412);
    expect(deliverAgain().disabled).toBe(true);
    expect(deliverAgain().title).toMatch(/counter stream/);
  });

  test("Select all above 100: Deliver again is on, the copies go in calls of 100 with one result list, and deleting the originals is off", async () => {
    const rows = Array.from({ length: 130 }, (_, i) => ({ streamSeq: i + 1, reason: "maxDeliveries" as const, tMs: T0 - i, deliveries: 5, inStream: true, subject: "orders.paid" }));
    const { client, calls, raw } = fakeClient({ ...LIST, rows });
    raw.nats.deadLetters.redeliver = vi.fn(async (input: { sequences: number[] }) => {
      calls["redeliver"]!.push(input);
      return { redeliveryId: `rd-${calls["redeliver"]!.length}`, results: input.sequences.map((sequence) => ({ sequence, outcome: "delivered", newSequence: 1000 + sequence })) };
    });
    view(client);
    await waitFor(() => rowOf(130) !== null, "rows");
    await click(byRole("checkbox", "Select every dead letter"));
    expect(deliverAgain().disabled).toBe(false);
    await click(deliverAgain());
    await waitFor(() => byText("Off above 100 messages. The server confirms deletions once per call of 100.") !== null, "the reason");
    expect(byText("Sent in 2 calls of at most 100 messages, with one result list.")).not.toBeNull();
    expect(byRole("checkbox", "Delete the originals after delivery")!.getAttribute("aria-disabled") ?? (byRole("checkbox", "Delete the originals after delivery") as HTMLButtonElement).disabled).toBeTruthy();
    await click(byRole("button", "Deliver 130 messages"));
    await waitFor(() => byText("Delivered 130 of 130 messages again") !== null, "one result list");
    expect((calls["redeliver"] as { sequences: number[] }[]).map((c) => c.sequences.length)).toEqual([100, 30]);
    expect(calls["deleteOriginals"]).toEqual([]);
  });

  test("a call that fails: the copies made stay made, the rest is listed as failed to try again", async () => {
    const rows = Array.from({ length: 130 }, (_, i) => ({ streamSeq: i + 1, reason: "maxDeliveries" as const, tMs: T0 - i, deliveries: 5, inStream: true, subject: "orders.paid" }));
    const { client, raw } = fakeClient({ ...LIST, rows });
    let n = 0;
    raw.nats.deadLetters.redeliver = vi.fn(async (input: { sequences: number[] }) => {
      if (++n === 2) throw new Error("connection lost");
      return { redeliveryId: "rd", results: input.sequences.map((sequence) => ({ sequence, outcome: "delivered", newSequence: 1000 + sequence })) };
    });
    view(client);
    await waitFor(() => rowOf(130) !== null, "rows");
    await click(byRole("checkbox", "Select every dead letter"));
    await click(deliverAgain());
    await click(byRole("button", "Deliver 130 messages"));
    await waitFor(() => byText("Delivered 100 of 130 messages again") !== null, "the partial result");
    expect(byText("Try the 30 failed ones again")).not.toBeNull();
    expect(byText("failed: no answer, it may have been delivered: connection lost")).not.toBeNull();
  });
});

describe("in other languages", () => {
  test("Vietnamese", async () => {
    await useLanguage("vi");
    const { client } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    expect(byText("Chỉ có advisory trong một giờ qua")).not.toBeNull();
    expect(rowOf(412)!.textContent).toContain("còn trong stream");
  });

  test("pseudo-language: no hard-coded words", async () => {
    await useLanguage("pseudo");
    const { client } = fakeClient();
    view(client);
    await waitFor(() => rowOf(412) !== null, "rows");
    await settle();
    expect(leftovers(document.body, [...DATA, ...NOT_YET, "orders.paid", "x", "Nov"])).toEqual([]);
  });
});
