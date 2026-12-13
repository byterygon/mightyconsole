import { describe, expect, it } from "vitest";
import { type BatchRow, checkRows, couldBeMeant, emptyRow, parseJsonLines, subjectMatches } from "@/tools/nats/batch-lines";

const row = (id: number, subject: string, headers: [string, string][] = []): BatchRow => ({ ...emptyRow(id, subject), headers: headers.map(([key, value]) => ({ key, value })) });
const valid = (s: string) => s !== "" && !s.includes(">");

describe("parseJsonLines", () => {
  it("reads subject, headers (object or list) and payload, skipping blank lines", () => {
    const r = parseJsonLines('{"subject":"a.b","headers":{"Nats-Msg-Id":"1"},"payload":"hi"}\n\n{"subject":"a.c","headers":[{"key":"K","value":"v"}],"payload":{"n":1}}');
    expect(r).toEqual({
      rows: [
        { subject: "a.b", headers: [{ key: "Nats-Msg-Id", value: "1" }], payload: { codec: "utf8", text: "hi" } },
        { subject: "a.c", headers: [{ key: "K", value: "v" }], payload: { codec: "json", text: '{"n":1}' } },
      ],
    });
  });
  it("names the line and what is wrong", () => {
    expect(parseJsonLines('{"subject":"a"}\nnope')).toEqual({ error: { line: 2, problem: "json" } });
    expect(parseJsonLines("[1]")).toEqual({ error: { line: 1, problem: "object" } });
    expect(parseJsonLines('{"payload":"x"}')).toEqual({ error: { line: 1, problem: "subject" } });
    expect(parseJsonLines('{"subject":"a","headers":{"k":1}}')).toEqual({ error: { line: 1, problem: "headers" } });
  });
});

describe("subjectMatches", () => {
  it("follows NATS", () => {
    expect(subjectMatches("orders.>", "orders.eu.paid")).toBe(true);
    expect(subjectMatches("orders.>", "orders")).toBe(false);
    expect(subjectMatches("orders.*", "orders.eu.paid")).toBe(false);
    expect(subjectMatches("orders.*.paid", "orders.eu.paid")).toBe(true);
  });
});

describe("checkRows", () => {
  const streams = [
    { name: "ORDERS", subjects: ["orders.>"], allowAtomic: true },
    { name: "LOGS", subjects: ["logs.>"], allowAtomic: true },
  ];
  it("points at the second use of an id, the server's headers and other streams", () => {
    const rows = [row(1, "orders.a", [["Nats-Msg-Id", "x"]]), row(2, "orders.b", [["nats-msg-id", "x"]]), row(3, "logs.a"), row(4, "orders.c", [["Nats-Batch-Id", "m"]]), row(5, "nobody.x"), row(6, "orders.d", [["Nats-Expected-Last-Msg-Id", "q"]])];
    const p = checkRows(rows, streams, valid);
    expect(p.get(0)).toBeUndefined();
    expect(p.get(1)).toEqual({ kind: "twice", first: 0 });
    expect(p.get(2)).toEqual({ kind: "otherStream", stream: "LOGS", first: "ORDERS" });
    expect(p.get(3)).toEqual({ kind: "batchHeader", name: "Nats-Batch-Id" });
    expect(p.get(4)).toEqual({ kind: "noStream" });
    expect(p.get(5)).toEqual({ kind: "lastMsgId" });
  });
  it("checks only the rows while the streams are unknown", () => {
    expect(checkRows([row(1, "nobody.x"), row(2, "")], null, valid).size).toBe(1);
  });
});

describe("couldBeMeant", () => {
  it("for 10201 the rows with an id", () => {
    const rows = [row(1, "a"), row(2, "a", [["Nats-Msg-Id", "x"]])];
    expect(couldBeMeant("10201", rows)).toEqual([1]);
    expect(couldBeMeant("10176", rows)).toEqual([]);
  });
});
