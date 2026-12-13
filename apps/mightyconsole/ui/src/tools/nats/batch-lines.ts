// The pure parts of the atomic batch (DOC-21 §6.8.5): the rows, "Paste JSON lines", the checks that
// need no server (the server repeats them) and the messages a refusal could mean.
import type { KeyValueEntry } from "@/components/ui/key-value-editor";
import type { ComposePayload } from "@/gen/api";

/** Messages in one batch. */
export const MAX_BATCH = 1000;

export interface BatchRow {
  id: number;
  subject: string;
  headers: KeyValueEntry[];
  payload: ComposePayload;
}

export const emptyRow = (id: number, subject = ""): BatchRow => ({ id, subject, headers: [], payload: { codec: "utf8", text: "" } });

/** NATS subject matching: `*` one token, a last `>` one or more. */
export function subjectMatches(pattern: string, subject: string): boolean {
  const p = pattern.split(".");
  const s = subject.split(".");
  for (let i = 0; i < p.length; i++) {
    if (p[i] === ">") return i === p.length - 1 && s.length > i;
    if (i >= s.length || (p[i] !== "*" && p[i] !== s[i])) return false;
  }
  return p.length === s.length;
}

export type LineProblem = "json" | "object" | "subject" | "headers";

/** Why a pasted line is no message, with its 1-based line number. */
export interface LineError {
  line: number;
  problem: LineProblem;
}

function headersOf(v: unknown): KeyValueEntry[] | null {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) {
    const out: KeyValueEntry[] = [];
    for (const h of v) {
      if (typeof h !== "object" || h === null || typeof (h as { key?: unknown }).key !== "string" || typeof (h as { value?: unknown }).value !== "string") return null;
      out.push({ key: (h as KeyValueEntry).key, value: (h as KeyValueEntry).value });
    }
    return out;
  }
  if (typeof v !== "object") return null;
  const out: KeyValueEntry[] = [];
  for (const [key, value] of Object.entries(v)) {
    if (typeof value !== "string") return null;
    out.push({ key, value });
  }
  return out;
}

/**
 * One message per line: `{"subject": "...", "headers": {"Name": "value"}, "payload": ...}`. A string
 * payload is text, any other JSON value is sent as JSON. Blank lines are skipped.
 */
export function parseJsonLines(text: string): { rows: Omit<BatchRow, "id">[] } | { error: LineError } {
  const rows: Omit<BatchRow, "id">[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (raw === "") continue;
    const line = i + 1;
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      return { error: { line, problem: "json" } };
    }
    if (typeof v !== "object" || v === null || Array.isArray(v)) return { error: { line, problem: "object" } };
    const o = v as { subject?: unknown; headers?: unknown; payload?: unknown };
    if (typeof o.subject !== "string" || o.subject.trim() === "") return { error: { line, problem: "subject" } };
    const headers = headersOf(o.headers);
    if (headers === null) return { error: { line, problem: "headers" } };
    const payload: ComposePayload =
      o.payload === undefined ? { codec: "utf8", text: "" } : typeof o.payload === "string" ? { codec: "utf8", text: o.payload } : { codec: "json", text: JSON.stringify(o.payload) };
    rows.push({ subject: o.subject.trim(), headers, payload });
  }
  return { rows };
}

/** What is wrong with one row before anything is sent. */
export type RowProblem =
  | { kind: "subject" }
  | { kind: "noStream" }
  | { kind: "otherStream"; stream: string; first: string }
  | { kind: "batchHeader"; name: string }
  | { kind: "lastMsgId" }
  | { kind: "twice"; first: number };

/** The streams a batch is checked against: their subjects and whether they allow atomic publish. */
export interface BatchStream {
  name: string;
  subjects: readonly string[];
  allowAtomic: boolean;
}

export const streamOf = (streams: readonly BatchStream[], subject: string) => streams.find((s) => s.subjects.some((p) => subjectMatches(p, subject)));

/**
 * The problems that need no server, by row index (the server checks again and is the authority);
 * `streams` is null while it is not known, then only the rows themselves are checked.
 */
export function checkRows(rows: readonly BatchRow[], streams: readonly BatchStream[] | null, validSubject: (s: string) => boolean): Map<number, RowProblem> {
  const out = new Map<number, RowProblem>();
  const ids = new Map<string, number>();
  let first: BatchStream | undefined;
  rows.forEach((r, i) => {
    const subject = r.subject.trim();
    if (!validSubject(subject)) return void out.set(i, { kind: "subject" });
    for (const h of r.headers) {
      const name = h.key.trim().toLowerCase();
      if (name.startsWith("nats-batch-")) return void out.set(i, { kind: "batchHeader", name: h.key.trim() });
      if (name === "nats-expected-last-msg-id") return void out.set(i, { kind: "lastMsgId" });
      if (name === "nats-msg-id") {
        const seen = ids.get(h.value.trim());
        if (seen !== undefined) return void out.set(i, { kind: "twice", first: seen });
        ids.set(h.value.trim(), i);
      }
    }
    if (streams === null) return;
    const s = streamOf(streams, subject);
    if (!s) return void out.set(i, { kind: "noStream" });
    if (first && first.name !== s.name) return void out.set(i, { kind: "otherStream", stream: s.name, first: first.name });
    first ??= s;
  });
  return out;
}

/** The server does not say which message it means: the rows that could be (10201: an id; 10071, 10164: an expected check). */
export function couldBeMeant(code: string | undefined, rows: readonly BatchRow[]): number[] {
  const has = (r: BatchRow, f: (name: string) => boolean) => r.headers.some((h) => f(h.key.trim().toLowerCase()));
  const pick = code === "10201" ? (n: string) => n === "nats-msg-id" : code === "10071" || code === "10164" ? (n: string) => n.startsWith("nats-expected-") : null;
  return pick ? rows.flatMap((r, i) => (has(r, pick) ? [i] : [])) : [];
}
