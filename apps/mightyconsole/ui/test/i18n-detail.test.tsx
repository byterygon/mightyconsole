// The message detail and its Query bar in Vietnamese and in the pseudo-language (DOC-26 §3.12,
// TSK-171 batch 1): every tab of MessageDetail on a Kafka record (Value with the Query bar, Key,
// Headers, Raw, Schema, Metadata), the Snippets menu, a query's result line and the Profile table.
// Found by role and slot, never by English names; no English fallback in the tests.
import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { QueryOutput } from "@/gen/api";
import type { MessageRow } from "@/messaging/arrow";
import { MessageDetail } from "@/messaging/MessageDetail";
import { profileProgram, type ValueQuery } from "@/messaging/query";
import { systemWords } from "@/messaging/words";
import { i18n } from "@/i18n/i18n";
import { axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";

afterEach(cleanup);

const VALUE = [
  { id: 1, status: "paid", total: 12.5 },
  { id: 2, status: "open", total: 3 },
];
const TEXT = JSON.stringify(VALUE);

function record(): MessageRow {
  const raw = new TextEncoder().encode(TEXT);
  return {
    source: "orders",
    subject: null,
    partition: 1,
    offset: "41",
    sequence: null,
    timestampUs: "1795060000000000",
    timestampKind: "create",
    keyRaw: new TextEncoder().encode("k-9"),
    keyText: "k-9",
    keyCodec: "utf8",
    payloadRaw: raw,
    payloadText: TEXT,
    payloadCodec: "json",
    payloadSize: 12_345,
    payloadTruncated: true,
    decodeError: "the payload is cut at 64 KiB",
    schemaRef: "local:s1#lab.orders.Order",
    headers: [["trace", "abc", "text"]],
    replyTo: null,
    operation: null,
  } as MessageRow;
}

const out = (results: unknown[]): QueryOutput => ({ results, count: results.length, bytes: 1536, ms: 4 });

function fakeQuery(): ValueQuery {
  return {
    recent: [".[0]"],
    remember: () => {},
    run: async (_text, program) =>
      program === profileProgram(".")
        ? out([{ objects: 2, others: 0, more: 0, fields: [{ field: "total", types: [{ type: "number", count: 2 }], present: 2, nulls: 0, distinct: 2, numbers: { min: 3, max: 12.5, average: 7.75 } }] }])
        : out([1, 2, 3]),
  };
}

/** The detail with every part a person can open: the tabs, the Query bar, a run, the Profile. */
async function walk(visit: (root: Element, where: string) => Promise<void>) {
  const { container } = render(
    <MessageDetail message={record()} words={systemWords(i18n.getFixedT(null, "messaging"), "kafka")} onLoadFull={async () => new TextEncoder().encode(TEXT)} loadSchema={async () => '{"type":"object"}'} query={fakeQuery()} onCompose={() => {}} />,
  );
  await settle();
  const detail = container.querySelector('[data-slot="message-detail"]')!;
  await visit(detail, "the Value tab");

  // The Query bar, the Snippets menu, a run and the Profile.
  const explorer = detail.querySelector('[data-slot="value-explorer"]')!;
  await click(explorer.querySelector("[aria-pressed][aria-expanded]"));
  await waitFor(() => explorer.querySelector('[data-slot="query-bar"]') !== null, "the Query bar");
  const bar = explorer.querySelector<HTMLFormElement>('[data-slot="query-bar"]')!;
  await visit(explorer, "the Query bar");
  await click(bar.querySelector('[aria-haspopup="menu"]'));
  await waitFor(() => document.querySelector("[role=menu]") !== null, "the Snippets menu");
  await visit(document.querySelector("[role=menu]")!, "the Snippets menu");
  await click(document.querySelector("[role=menuitem]"));
  await act(async () => bar.requestSubmit());
  await waitFor(() => explorer.querySelector("[role=status]") !== null, "the result line");
  await visit(explorer, "a query's results");
  const profile = [...bar.querySelectorAll<HTMLButtonElement>("button")].at(-1)!;
  await click(profile);
  await waitFor(() => explorer.querySelector("table") !== null, "the Profile table");
  await visit(explorer, "the Profile");

  // The other tabs.
  for (const tab of [...detail.querySelectorAll<HTMLElement>("[role=tab]")].slice(1)) {
    await click(tab);
    await settle();
    await visit(detail, `the tab ${tab.textContent}`);
  }
  return { container, detail };
}

describe("the message detail in Vietnamese", () => {
  test("every tab, the Query bar, a run and the Profile speak Vietnamese and pass axe", async () => {
    await useLanguage("vi");
    const seen: string[] = [];
    const { container } = await walk(async (root) => {
      seen.push(root.textContent ?? "");
    });
    const all = seen.join("\n");
    expect(document.documentElement.lang).toBe("vi");
    // Counts and sizes in vi-VN: a dot groups, a comma is the decimal.
    for (const text of ["Mở trong Trình soạn", "Payload bị cắt", "Tải đủ payload (12.345 byte)", "3 kết quả · 1,5 KiB · 4 ms trên máy chủ", "Hồ sơ dữ liệu của mảng: 2 object, 1 trường · 4 ms trên máy chủ", "Kích thước", "12.345 byte (", "giá trị json, key utf8"]) {
      expect(all).toContain(text);
    }
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("the message detail in the pseudo-language", () => {
  test("no tab, menu or result shows text outside a message", async () => {
    await useLanguage("pseudo");
    const found: Record<string, string[]> = {};
    await walk(async (root, where) => {
      const words = leftovers(root, [...DATA, ...NOT_YET, ...DETAIL_DATA]);
      if (words.length > 0) found[where] = words;
    });
    expect(found).toEqual({});
  });
});

/** The record's own data: its source, key, header, schema reference, timestamp kind and values. */
const DETAIL_DATA = ["select", "T03", "orders", "k-9", "trace", "abc", "local", "s1", "lab.orders.Order", "create", "the", "payload", "is", "cut", "at", "KiB", "status", "paid", "open", "total", "number", "type", "object"];
