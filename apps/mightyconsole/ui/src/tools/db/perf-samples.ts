// `db.perf.sample` as the performance tab uses it (DOC-19 §6): one subscription while the tab is
// shown, samples at the chosen interval, 15 minutes of them in memory. With auto refresh Off or
// paused it takes one sample and leaves. A failure is tried again after the interval, not at once.
import type { Subscription } from "@byterygon/ambidex";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { MightyClient } from "@/app/client";
import type { DbPerfSample } from "@/gen/api";
import type { DescribedError } from "../types";
import { addSample, type PerfHistory } from "./perf";

/** The shortest pause before a failed subscription starts again. */
const RETRY_MS = 5_000;
/** The interval by which samples taken by hand count as one line. */
const BY_HAND_MS = 60_000;

/** Whether the browser shows the page. */
function usePageShown(): boolean {
  const [shown, setShown] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const changed = () => setShown(document.visibilityState !== "hidden");
    changed();
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  return shown;
}

export interface Samples {
  history: PerfHistory;
  /** Why the last one did not come; `null` once one does. */
  error: DescribedError | null;
  /** When the last one came, by this browser's clock. */
  at: number | null;
}

/** `everyMs` 0 takes one sample; `asked` changes when the person asks for one now; `kept` holds the history over a reconnect. */
export function useSamples(options: { client: MightyClient; connId: string; active: boolean; everyMs: number; asked: number; kept: RefObject<PerfHistory>; note(error: unknown): DescribedError }): Samples {
  const { client, connId, everyMs, asked, kept } = options;
  const shown = usePageShown() && options.active;
  const [samples, setSamples] = useState<Samples>(() => ({ history: kept.current, error: null, at: null }));
  kept.current = samples.history;
  const note = useRef(options.note);
  note.current = options.note;
  /** The `asked` a single sample came for: coming back to the tab is not asking again. */
  const answered = useRef<number | null>(null);

  useEffect(() => {
    if (!shown || (everyMs === 0 && answered.current === asked)) return undefined;
    let stopped = false;
    let subscription: Subscription<DbPerfSample> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        subscription = client.db.perf.sample({ connId, ...(everyMs > 0 ? { everyMs } : {}) });
        for await (const sample of subscription) {
          if (stopped) return;
          answered.current = asked;
          setSamples((s) => ({ history: addSample(s.history, sample, everyMs || BY_HAND_MS), error: null, at: Date.now() }));
          if (everyMs === 0) return;
        }
      } catch (e) {
        if (stopped) return;
        const error = note.current(e);
        setSamples((s) => ({ ...s, error }));
        // A closed connection comes back as another one; a refusal does not change by asking.
        if (error.code !== "NotFound" && error.code !== "Cancelled" && !error.denied && everyMs > 0) timer = setTimeout(() => void run(), Math.max(everyMs, RETRY_MS));
      } finally {
        subscription?.unsubscribe();
      }
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
      subscription?.unsubscribe();
    };
  }, [client, connId, shown, everyMs, asked]);
  return samples;
}
