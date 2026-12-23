// Running one statement (DOC-33 §4, §5.2): the procedure the statement's risk names
// (`db.query.read`, `write` or `destroy`; the server classifies again and refuses one above its
// procedure), the result as an Arrow stream for the grid, or no rows at all for a statement that
// returns none (the server sends no Arrow then, only the summary).
import { isRpcError } from "@byterygon/ambidex";
import { type ArrowStream, decodeArrow } from "@byterygon/ambidex/arrow";
import type { StreamCall } from "@byterygon/ambidex";
import { approvalIdOf } from "@/app/confirmations";
import { type Services, liveTimeout } from "@/app/client";
import type { DbDestroyInput, DbExplainDestroyInput, DbExplainInput, DbQueryError, DbQueryInput, DbQuerySummary, SqlRisk } from "@/gen/api";
import * as api from "@/gen/api";
import { MAX_PLAN_BYTES } from "./plan";

export type Procedure = "read" | "write" | "destroy";

export const procedureOf = (risk: SqlRisk): Procedure => (risk === "Read" ? "read" : risk === "Write" ? "write" : "destroy");

/** What a run opened: the rows for the grid, or (no rows) the summary. */
export type Opened = { kind: "rows"; stream: ArrowStream<DbQuerySummary> } | { kind: "none"; summary: DbQuerySummary };

export type RunInput = DbQueryInput | DbDestroyInput;

/** `analyze` marks a plan rather than a run. */
export type ExplainInput = (DbExplainInput | DbExplainDestroyInput) & { analyze: boolean };

/** Asks `db.explain.<procedure>` for a plan: its JSON, whole; `cancel` stops it at any time. */
export function startExplain(services: Services, procedure: Procedure, input: ExplainInput): { done: Promise<{ json: string; summary: DbQuerySummary }>; cancel(): void } {
  const x = services.client.db.explain;
  const def = api.procedures.db.explain[procedure];
  const call: StreamCall<DbQuerySummary, Uint8Array> =
    procedure === "destroy" ? x.destroy(input as DbExplainDestroyInput, liveTimeout(def)) : procedure === "write" ? x.write(input, liveTimeout(def)) : x.read(input, liveTimeout(def));
  const done = (async () => {
    const text = new TextDecoder();
    let json = "";
    let bytes = 0;
    for await (const chunk of call.chunks()) {
      bytes += chunk.byteLength;
      if (bytes > MAX_PLAN_BYTES) {
        call.cancel();
        throw new Error("the plan is too large");
      }
      json += text.decode(chunk, { stream: true });
    }
    return { json: json + text.decode(), summary: await call.result };
  })();
  done.catch(() => {});
  return { done, cancel: () => call.cancel() };
}

/** Starts `procedure` with `input`; `cancel` stops it at any time. */
export function start(services: Services, procedure: Procedure, input: RunInput): { opened: Promise<Opened>; cancel(): void } {
  const q = services.client.db.query;
  const def = api.procedures.db.query[procedure];
  const call: StreamCall<DbQuerySummary, Uint8Array> =
    procedure === "destroy" ? q.destroy(input as DbDestroyInput, liveTimeout(def)) : procedure === "write" ? q.write(input, liveTimeout(def)) : q.read(input, liveTimeout(def));
  const opened = (async (): Promise<Opened> => {
    const chunks = call.chunks()[Symbol.asyncIterator]();
    const first = await chunks.next();
    if (first.done) return { kind: "none", summary: await call.result };
    // The chunks again, the first one in front, for the decoder.
    const rest = {
      result: call.result,
      cancel: () => call.cancel(),
      async *chunks() {
        yield first.value;
        for (;;) {
          const next = await chunks.next();
          if (next.done) return;
          yield next.value;
        }
      },
    } as unknown as StreamCall<DbQuerySummary, Uint8Array>;
    return { kind: "rows", stream: decodeArrow(rest, services.decoder) };
  })();
  opened.catch(() => {});
  return { opened, cancel: () => call.cancel() };
}

/** The statement error the server sent (DOC-18's `QueryError`), if `error` carries one. */
export function queryErrorOf(error: unknown): DbQueryError | null {
  if (!isRpcError(error)) return null;
  const d = error.details as { kind?: unknown } | undefined;
  const kinds = ["Syntax", "Database", "Connection", "Cancelled", "Unsupported", "NeedsProcedure", "OneStatement", "WrongConnectionName", "StandardStringsOff", "ExportNeedsRead", "TooLarge", "ExplainOfExplain", "ExplainAnalyzeNeedsRead", "NotFound"];
  return typeof d?.kind === "string" && kinds.includes(d.kind) ? (d as DbQueryError) : null;
}

/** The call was cancelled (by the person, or the stream ended so). */
export const isCancelled = (error: unknown): boolean => (isRpcError(error) && error.code === "Cancelled") || queryErrorOf(error)?.kind === "Cancelled";

export { approvalIdOf };

/** 1-based line and column of a 0-based offset in `text`. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
  const lines = before.split("\n");
  return { line: lines.length, column: lines.at(-1)!.length + 1 };
}
