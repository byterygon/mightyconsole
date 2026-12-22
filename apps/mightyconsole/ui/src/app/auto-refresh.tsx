// Auto refresh with a chosen interval (TSK-223, rule in apps/mightyconsole/AGENTS.md): the one control
// every screen of changing data without a live stream uses. Off, 5 s, 10 s, 30 s or 1 min, Pause,
// and the time of the last update. The interval is remembered in this browser per kind of screen;
// Pause is not.
//
// A refresh is quiet: the screen's `run` loads without a skeleton or a spinner, keeps page, scroll
// and rows, and throws when it fails, so the control shows "could not update" and the old data
// stays. A tick is skipped while the previous one has not answered, so refreshes never overlap and a
// slow server is not asked again before it answers. A hidden tab does not tick (`useActiveInterval`).
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { useFormat } from "@/i18n/format";
import { ChevronDown, Clock, Pause, Play, Warning } from "@/lib/icons";
import type { DescribedError } from "@/tools/types";
import { useActiveInterval } from "./while-active";

/** The intervals offered; 0 is Off. Never under 5 s. */
export const REFRESH_INTERVALS = [0, 5_000, 10_000, 30_000, 60_000] as const;

const keyOf = (kind: string) => `mightyconsole.refresh.${kind}`;

/** A stored interval if it is a whole number of milliseconds, else the default. */
export function storedInterval(kind: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(keyOf(kind));
    const n = Number(raw);
    return raw !== null && Number.isInteger(n) && n >= 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

export interface AutoRefresh {
  /** The chosen interval in ms; 0 is Off. */
  ms: number;
  setMs(ms: number): void;
  /** What a screen that polled before keeps; the menu offers it even under 5 s. */
  defaultMs: number;
  paused: boolean;
  togglePause(): void;
  /** When rows last arrived; `null` before the first answer. */
  updatedAt: number | null;
  /** Why the last quiet refresh failed; cleared by the next one that works. */
  failure: DescribedError | null;
}

/**
 * Runs `run` every chosen interval while the tab is shown, `enabled` and not paused. `run` loads
 * quietly and throws on failure; `data` is the screen's rows or detail, replaced by every answer, and
 * its changing stamps "updated" (also for a manual refresh). `defaultMs` is what a screen that polled
 * before keeps (0 for one that did not).
 */
export function useAutoRefresh(options: {
  kind: string;
  defaultMs: number;
  active: boolean;
  enabled?: boolean;
  data: unknown;
  run(): Promise<void>;
  note(error: unknown): DescribedError;
}): AutoRefresh {
  const { kind, defaultMs, active, enabled = true, data } = options;
  const [ms, set] = useState(() => storedInterval(kind, defaultMs));
  const [paused, setPaused] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [failure, setFailure] = useState<DescribedError | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const busy = useRef(false);

  // The value the screen starts with (an empty list, null) is not an answer.
  const initial = useRef(data);
  useEffect(() => {
    if (data !== initial.current && data !== null && data !== undefined) {
      setUpdatedAt(Date.now());
      setFailure(null);
    }
  }, [data]);

  const tick = useCallback(() => {
    // The browser's own hidden page (another window or browser tab) asks for nothing either.
    if (busy.current || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
    busy.current = true;
    latest.current.run().then(
      () => setFailure(null),
      (e: unknown) => setFailure(latest.current.note(e)),
    ).finally(() => {
      busy.current = false;
    });
  }, []);
  const running = active && enabled && ms > 0 && !paused;
  useActiveInterval(tick, ms, active, enabled && ms > 0 && !paused);
  // The page shown again after being hidden catches up at once.
  useEffect(() => {
    if (!running) return undefined;
    const shown = () => document.visibilityState !== "hidden" && tick();
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [running, tick]);

  const setMs = useCallback(
    (next: number) => {
      set(next);
      try {
        localStorage.setItem(keyOf(kind), String(next));
      } catch {
        // Blocked storage: the choice lasts for this tab only.
      }
    },
    [kind],
  );
  return { ms, setMs, defaultMs, paused, togglePause: () => setPaused((p) => !p), updatedAt, failure };
}

/**
 * The control for a page header: the interval menu, Pause while it runs, the update time or the failure.
 * `compact` is for a narrow place (a tree's first row): the interval alone, and a failure as its icon
 * and the time, with the words in the title and for a screen reader.
 */
export function AutoRefreshControl({ auto, compact = false }: { auto: AutoRefresh; compact?: boolean }) {
  const { t } = useTranslation("common");
  const f = useFormat();
  const label = (ms: number) => (ms === 0 ? t(($) => $.autoRefresh.off) : t(($) => $.autoRefresh.every, { interval: f.duration(ms) }));
  const time = auto.updatedAt ? f.time(new Date(auto.updatedAt)) : "—";
  const failed = t(($) => $.autoRefresh.failed, { time });
  const chosen = !compact ? label(auto.ms) : auto.ms === 0 ? t(($) => $.autoRefresh.offShort) : f.duration(auto.ms);
  const size = compact ? "small" : "medium";
  // A screen that polled before offers its own interval, even one under 5 s.
  const choices = [...new Set([...REFRESH_INTERVALS, auto.ms, auto.defaultMs])].sort((a, b) => a - b);
  return (
    <span className="flex items-center gap-inline-xs">
      {auto.failure ? (
        <span className="flex items-center gap-inline-xs text-caption-1 text-warning-fg" role="status" title={compact ? [failed, auto.failure.description].filter(Boolean).join(". ") : auto.failure.description}>
          <Icon icon={Warning} size="xs" />
          {compact ? (
            <>
              <span aria-hidden="true">{time}</span>
              <span className="sr-only">{failed}</span>
            </>
          ) : (
            failed
          )}
        </span>
      ) : auto.updatedAt !== null ? (
        <span className="text-caption-1 text-fg-muted">{t(($) => $.autoRefresh.updated, { time })}</span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button appearance="subtle" size={size} aria-label={t(($) => $.autoRefresh.menu)} />}>
          {compact ? null : <Icon icon={Clock} />} {auto.paused && auto.ms > 0 ? t(($) => $.autoRefresh.pausedLabel) : chosen} <Icon icon={ChevronDown} size="xs" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t(($) => $.autoRefresh.title)}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={auto.ms} onValueChange={(v) => auto.setMs(Number(v))}>
              {choices.map((ms) => (
                <DropdownMenuRadioItem key={ms} value={ms}>
                  {label(ms)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <p className="max-w-panel-xs px-inset-sm py-inset-xs text-caption-1 text-fg-muted">{t(($) => $.autoRefresh.hint)}</p>
        </DropdownMenuContent>
      </DropdownMenu>
      {auto.ms > 0 ? (
        <IconButton appearance="subtle" size={size} aria-label={auto.paused ? t(($) => $.autoRefresh.resume) : t(($) => $.autoRefresh.pause)} aria-pressed={auto.paused} onClick={auto.togglePause}>
          <Icon icon={auto.paused ? Play : Pause} />
        </IconButton>
      ) : null}
    </span>
  );
}
