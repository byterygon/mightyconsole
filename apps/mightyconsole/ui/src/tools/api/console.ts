// The console of the API client (DOC-39 §7.2; mockup x-console): what was sent from this browser tab and
// what its scripts logged, for every request of a connection. In memory only, and gone with the connection.
import { useSyncExternalStore } from "react";
import type { ApiScriptRef, ApiScriptsRun, ApiSendOutput } from "@/gen/api";
import { i18n } from "@/i18n/i18n";

export type ConsoleKind = "log" | "sent" | "warning" | "error";
export interface ConsoleLine {
  id: number;
  at: number;
  /** The workspace tab it was sent from, and the request's name then. */
  tab: string;
  name: string;
  kind: ConsoleKind;
  text: string;
  script?: ApiScriptRef | undefined;
  line?: number | undefined;
  /** The timeline of the send itself, opened while it is the one shown; not the whole answer, whose body would stay in memory. */
  sent?: ApiSendOutput["timeline"];
}
/** The lines kept for a connection; the oldest go first. */
export const MAX_LINES = 1000;

const kept = new Map<string, ConsoleLine[]>();
const NONE: ConsoleLine[] = [];
const listeners = new Set<() => void>();
let next = 1;
const put = (connId: string, lines: ConsoleLine[]) => {
  kept.set(connId, lines);
  for (const l of listeners) l();
};

type New = Omit<ConsoleLine, "id" | "at" | "tab" | "name">;

/** What the scripts of `event` logged and sent, then where they failed. */
export const logged = (run: Pick<ApiScriptsRun, "console" | "errors"> | undefined, event: ApiScriptRef["event"]): New[] => [
  ...(run?.console ?? [])
    .filter((c) => c.script.event === event)
    .map((c): New =>
      c.kind === "log"
        ? { kind: c.level === "error" ? "error" : c.level === "warn" ? "warning" : "log", text: c.text, script: c.script, line: c.line }
        : { kind: c.error === undefined ? "sent" : "error", text: [`${c.method} ${c.url}`, c.status, c.totalMs === undefined ? null : `${c.totalMs} ms`, c.error].filter((x) => x !== undefined && x !== null).join(" · "), script: c.script },
    ),
  ...(run?.errors ?? []).filter((e) => e.script.event === event).map((e): New => ({ kind: "error", text: e.message, script: e.script, line: e.line })),
];

/** The lines of a send, in the order they happened: the scripts before it, the send, the scripts after it. */
export function linesOf(out: ApiSendOutput, method: string): New[] {
  const run = out.scripts;
  return [...logged(run, "before"), ...(run?.notSent ? [] : [{ kind: "sent" as const, text: `${method} ${out.url} · ${out.status} ${out.reason} · ${Math.round(out.timeline.timings.totalMs)} ms`, sent: out.timeline }]), ...logged(run, "after"), ...(run?.consoleCut ? [{ kind: "warning" as const, text: i18n.t(($) => $.console.cut, { ns: "api" }) }] : [])];
}

export function record(connId: string, from: { tab: string; name: string }, lines: readonly New[]): void {
  const at = Date.now();
  put(connId, [...(kept.get(connId) ?? NONE), ...lines.map((l) => ({ ...l, ...from, at, id: next++ }))].slice(-MAX_LINES));
}

/** Clears a tab's lines, or all of them. */
export const clear = (connId: string, tab?: string) => put(connId, tab === undefined ? [] : (kept.get(connId) ?? NONE).filter((l) => l.tab !== tab));

/** Forgets a connection's lines (at disconnect). */
export function forget(connId: string): void {
  if (kept.delete(connId)) for (const l of listeners) l();
}

/** The lines of a connection, oldest first. */
export const useConsole = (connId: string): readonly ConsoleLine[] =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => kept.get(connId) ?? NONE,
  );
