// One exec session on a Terminal (DOC-21 §2.7): the tool's exec stream (`docker.containers.exec`,
// `k8s.pods.exec`) writes the output, and keys go back through `term.write`, batched every 10 ms;
// the size follows the panel through `term.resize`, debounced by 100 ms. Leaving the screen, or
// the connection going away, ends the exec. A running session is state to lose: a step away from
// the tab asks first (DOC-21 §3.2.1).
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useKeepTab } from "@/app/leave-guard";
import type { ActiveGate } from "@/app/while-active";
import type { TerminalHandle } from "@/components/ui/terminal";
import { toBase64 } from "@/messaging/export";
import type { DescribedError, TabProps } from "@/tools/types";

/** How often typed input goes out, and how long a resize waits for the next (spec §2.7). */
export const INPUT_BATCH_MS = 10;
export const RESIZE_DEBOUNCE_MS = 100;

/** `term.write` takes at most this much per call. */
const MAX_WRITE = 64 * 1024;

export type ExecSession = { state: "idle" } | { state: "connecting" } | { state: "open" } | { state: "ended"; exitCode?: number; reason: string };

/** An exec stream: channel byte 1, then the output; ends with the exit code when there is one. */
export interface ExecCall {
  chunks(): AsyncIterable<Uint8Array>;
  readonly result: Promise<{ exitCode?: number | undefined }>;
  cancel(): void;
}

/** Starts the exec on a new `terminalId` at the panel's size. */
export type OpenExec = (start: { terminalId: string; cols: number; rows: number }) => ExecCall;

/** How the session's end reads, in the scrollback and the footer. */
export interface ExecWords {
  ended: string;
  exited: (code: number) => string;
  disconnected: string;
}

/**
 * A command line as arguments: words split on spaces, single and double quotes kept together
 * (`sh -c 'echo hi'` is three). Empty: the server's default.
 */
export function splitCommand(line: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let quote: "'" | '"' | null = null;
  let started = false;
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) {
        words.push(word);
        word = "";
        started = false;
      }
    } else {
      word += ch;
      started = true;
    }
  }
  if (started) words.push(word);
  return words.length > 0 ? words : null;
}

export function useExecSession({
  client,
  connId,
  note,
  gate,
  terminal,
  words,
}: Pick<TabProps, "client" | "connId" | "note"> & { gate: ActiveGate; terminal: RefObject<TerminalHandle | null>; words: ExecWords }) {
  const [session, setSession] = useState<ExecSession>({ state: "idle" });
  useKeepTab(session.state === "connecting" || session.state === "open", "terminal");
  const [error, setError] = useState<DescribedError | null>(null);
  const [size, setSize] = useState<{ cols: number; rows: number }>({ cols: 80, rows: 24 });
  const live = useRef<{ terminalId: string; cancel(): void } | null>(null);
  const outbox = useRef<Uint8Array[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const wordsRef = useRef(words);
  wordsRef.current = words;

  const flush = useCallback(() => {
    flushTimer.current = null;
    const open = live.current;
    if (!open || outbox.current.length === 0) return;
    const total = outbox.current.reduce((n, b) => n + b.length, 0);
    const all = new Uint8Array(total);
    let at = 0;
    for (const b of outbox.current) {
      all.set(b, at);
      at += b.length;
    }
    outbox.current = [];
    for (let i = 0; i < all.length; i += MAX_WRITE) {
      // The terminal may have ended between the key and the call: NotFound is expected then.
      client.term.write({ terminalId: open.terminalId, data: toBase64(all.subarray(i, i + MAX_WRITE)) }).catch(() => undefined);
    }
  }, [client]);

  const connect = useCallback(
    (open: OpenExec) => {
      if (connId === null || live.current) return;
      setError(null);
      terminal.current?.reset();
      setSession({ state: "connecting" });
      const terminalId = crypto.randomUUID();
      const { cols, rows } = sizeRef.current;
      const call = open({ terminalId, cols, rows });
      let cancelled = false;
      live.current = {
        terminalId,
        cancel: () => {
          cancelled = true;
          call.cancel();
        },
      };
      void (async () => {
        try {
          let first = true;
          for await (const chunk of call.chunks()) {
            // Hidden (TSK-107): the session lives on, its output waits in the stream's credits.
            await gate.idle();
            if (first) {
              first = false;
              setSession({ state: "open" });
              terminal.current?.focus();
            }
            terminal.current?.write(chunk.subarray(1));
          }
          const summary = await call.result;
          const reason = summary.exitCode === undefined ? wordsRef.current.ended : wordsRef.current.exited(summary.exitCode);
          terminal.current?.write(`\r\n\x1b[2m[${reason}]\x1b[0m\r\n`);
          setSession({ state: "ended", ...(summary.exitCode !== undefined ? { exitCode: summary.exitCode } : {}), reason });
        } catch (e) {
          if (cancelled) {
            terminal.current?.write(`\r\n\x1b[2m[${wordsRef.current.disconnected}]\x1b[0m\r\n`);
            setSession({ state: "ended", reason: wordsRef.current.disconnected });
            return;
          }
          const d = note(e);
          setError(d);
          setSession({ state: "ended", reason: d.title });
        } finally {
          live.current = null;
          outbox.current = [];
        }
      })();
    },
    [connId, gate, note, terminal],
  );

  const disconnect = useCallback(() => live.current?.cancel(), []);

  // Leaving the screen ends the exec.
  useEffect(
    () => () => {
      live.current?.cancel();
      if (flushTimer.current) clearTimeout(flushTimer.current);
      if (resizeTimer.current) clearTimeout(resizeTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (connId === null) live.current?.cancel();
  }, [connId]);

  const onData = (bytes: Uint8Array) => {
    if (!live.current) return;
    outbox.current.push(bytes);
    flushTimer.current ??= setTimeout(flush, INPUT_BATCH_MS);
  };
  const onResize = (cols: number, rows: number) => {
    setSize({ cols, rows });
    const open = live.current;
    if (!open) return;
    if (resizeTimer.current) clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => {
      resizeTimer.current = null;
      client.term.resize({ terminalId: open.terminalId, cols, rows }).catch(() => undefined);
    }, RESIZE_DEBOUNCE_MS);
  };

  const busy = session.state === "connecting" || session.state === "open";
  return { session, error, size, busy, connect, disconnect, onData, onResize };
}
