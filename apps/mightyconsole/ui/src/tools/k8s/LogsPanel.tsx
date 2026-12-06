// A pod's Logs (DOC-21 §8.3, mockup frames g-logs, g-previous, g-waiting): the LogViewer on
// `k8s.pods.logs`, the API server's timestamps, tail and since sent to it, the stream kept open
// while the container runs (follow, 12 h). The bar picks the container, Previous (the container
// that ran before the last restart), the tail, the since, timestamps and wrapping; the viewer has
// its own search (Mod+F), follow and Download. Stop ends the stream and Resume continues after the
// last line, as after a lost connection. A container not running yet is tried again every 2 s.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { liveTimeout } from "@/app/client";
import { PageBar } from "@/app/page";
import { EmptyLine, ErrorState, LiveBadge } from "@/app/states";
import { useActiveGate } from "@/app/while-active";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { LogViewer, type LogLine, type LogViewerHandle } from "@/components/ui/log-viewer";
import { Select, SelectItem } from "@/components/ui/select";
import * as api from "@/gen/api";
import { History, Play, Stop } from "@/lib/icons";
import type { DescribedError, LiveState, TabProps } from "../types";
import { type PodContainer, type PodLogLine, newerLines } from "./model";

/** Lines the viewer keeps; older ones are dropped. */
export const MAX_LOG_LINES = 50_000;
/** How often a container that is not running yet is tried again. */
export const WAITING_RETRY_MS = 2000;

const TAILS = ["100", "1000", "10000", "all"] as const;
type Tail = (typeof TAILS)[number];
const SINCES = ["any", "300", "3600", "86400"] as const;
type Since = (typeof SINCES)[number];

/** The remote codes `k8s.pods.logs` marks its refusals with (server: `tools/k8s/pods.rs`). */
const CONTAINER_WAITING = "ContainerWaiting";
const NO_PREVIOUS_CONTAINER = "NoPreviousContainer";

/** A line for the viewer; a cut line says so at its end. */
export function toViewer(l: PodLogLine, cutNote: string): LogLine {
  return { ts: l.ts, text: l.cut ? `${l.text} ${cutNote}` : l.text };
}

export interface LogsPanelProps extends Pick<TabProps, "client" | "connId" | "note" | "onLive" | "useTabActions" | "active"> {
  namespace: string;
  pod: string;
  containers: readonly PodContainer[];
  container: string;
  onContainer: (name: string) => void;
}

export function LogsPanel({ client, connId, note, onLive, useTabActions, active, namespace, pod, containers, container, onContainer }: LogsPanelProps) {
  const { t } = useTranslation("k8s");
  const gate = useActiveGate(active);
  const viewer = useRef<LogViewerHandle>(null);
  const [previous, setPrevious] = useState(false);
  const [tail, setTail] = useState<Tail>("1000");
  const [since, setSince] = useState<Since>("any");
  const [timestamps, setTimestamps] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [live, setLive] = useState<LiveState | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [noPrevious, setNoPrevious] = useState(false);
  const run = useRef<{ cancel(): void } | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTs = useRef("");
  const atLast = useRef(0);
  const cutNote = t(($) => $.logs.cut);

  const report = useCallback(
    (next: LiveState | null) => {
      setLive(next);
      onLive(next);
    },
    [onLive],
  );

  /** Starts the stream; `resume` continues after the last line instead of starting over. */
  const start = useCallback(
    (resume: boolean) => {
      if (connId === null || container === "") return;
      run.current?.cancel();
      if (retry.current) clearTimeout(retry.current);
      retry.current = null;
      setError(null);
      setNoPrevious(false);
      if (!resume) {
        lastTs.current = "";
        atLast.current = 0;
        viewer.current?.clear();
      }
      const resumeFrom = resume && lastTs.current !== "" ? lastTs.current : null;
      const seenAtLast = atLast.current;
      const sinceTime = since === "any" ? null : new Date(Date.now() - Number(since) * 1000).toISOString();
      const follow = !previous;
      const call = client.k8s.pods.logs(
        {
          connId,
          namespace,
          pod,
          container,
          follow,
          previous,
          tailLines: resumeFrom !== null || tail === "all" ? null : Number(tail),
          sinceTime: resumeFrom ?? sinceTime,
          streamId: crypto.randomUUID(),
        },
        liveTimeout(api.procedures.k8s.pods.logs),
      );
      let cancelled = false;
      run.current = {
        cancel: () => {
          cancelled = true;
          call.cancel();
        },
      };
      report(follow ? { status: "live" } : null);
      const decoder = new TextDecoder();
      let first = resumeFrom !== null;
      void (async () => {
        try {
          let received = 0;
          let since0 = Date.now();
          let backlog = true;
          for await (const chunk of call.chunks()) {
            // Hidden (TSK-107): no parsing and no further credit until the tab is shown.
            await gate.idle();
            if (cancelled) return;
            setWaiting(null);
            let lines = decoder
              .decode(chunk)
              .split("\n")
              .filter((l) => l !== "")
              .map((l) => JSON.parse(l) as PodLogLine);
            if (first) {
              lines = newerLines(lines, resumeFrom!, seenAtLast);
              first = false;
            }
            if (lines.length === 0) continue;
            for (const l of lines) {
              if (l.ts === "") continue;
              if (l.ts === lastTs.current) atLast.current += 1;
              else {
                lastTs.current = l.ts;
                atLast.current = 1;
              }
            }
            viewer.current?.append(lines.map((l) => toViewer(l, cutNote)));
            // The first chunk is the log's backlog (the tail): the rate counts new lines only.
            if (backlog) {
              backlog = false;
              since0 = Date.now();
              continue;
            }
            received += lines.length;
            const elapsed = (Date.now() - since0) / 1000;
            if (follow && elapsed >= 1) {
              report({ status: "live", ratePerSec: received / elapsed });
              received = 0;
              since0 = Date.now();
            }
          }
          await call.result;
          report(follow ? { status: "ended", reason: t(($) => $.logs.containerStopped) } : null);
        } catch (e) {
          if (cancelled) {
            report({ status: "ended", reason: t(($) => $.logs.stopped) });
            return;
          }
          const d = note(e);
          if (d.remoteCode === CONTAINER_WAITING) {
            // Not running yet: try again, the logs start as soon as it runs.
            setWaiting(d.description ?? d.title);
            report(null);
            retry.current = setTimeout(() => start(false), WAITING_RETRY_MS);
            return;
          }
          if (d.remoteCode === NO_PREVIOUS_CONTAINER) {
            setNoPrevious(true);
            report(null);
            return;
          }
          if (d.code === "Cancelled") report({ status: "ended", reason: t(($) => $.logs.stopped) });
          else {
            setError(d);
            report({ status: "ended", reason: d.title });
          }
        } finally {
          if (run.current && cancelled) run.current = null;
        }
      })();
    },
    [client, connId, container, cutNote, gate, namespace, note, pod, previous, report, since, t, tail],
  );

  // Another container, previous, tail or since: the log again from the start.
  useEffect(() => {
    setWaiting(null);
    start(false);
    return () => {
      run.current?.cancel();
      if (retry.current) clearTimeout(retry.current);
    };
  }, [start]);
  useEffect(() => () => onLive(null), [onLive]);

  const stop = () => run.current?.cancel();
  const resume = () => start(true);
  useTabActions({ stop, refresh: () => start(false), find: () => viewer.current?.openSearch() });

  const download = (text: string) => {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${pod}-${container}${previous ? "-previous" : ""}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const tailLabel = (v: Tail) => (v === "100" ? t(($) => $.logs.tail100) : v === "1000" ? t(($) => $.logs.tail1000) : v === "10000" ? t(($) => $.logs.tail10000) : t(($) => $.logs.tailAll));
  const sinceLabel = (v: Since) => (v === "300" ? t(($) => $.logs.since5m) : v === "3600" ? t(($) => $.logs.since1h) : v === "86400" ? t(($) => $.logs.since24h) : t(($) => $.logs.sinceAny));
  const streaming = live?.status === "live";
  const containerItems = Object.fromEntries(containers.map((c) => [c.name, c.name]));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar aria-label={t(($) => $.logs.options)} className="pb-stack-sm">
        <Select aria-label={t(($) => $.pod.container)} size="small" items={containerItems} value={container} onValueChange={(v) => v && onContainer(v as string)} className="w-auto">
          {containers.map((c) => (
            <SelectItem key={c.name} value={c.name}>
              {c.name}
            </SelectItem>
          ))}
        </Select>
        <label className="flex items-center gap-inline-sm text-body-1 text-fg">
          <Checkbox checked={previous} onCheckedChange={(c) => setPrevious(c === true)} /> {t(($) => $.logs.previous)}
        </label>
        <Select aria-label={t(($) => $.logs.tail)} size="small" items={Object.fromEntries(TAILS.map((v) => [v, tailLabel(v)]))} value={tail} onValueChange={(v) => setTail(v as Tail)} className="w-auto">
          {TAILS.map((v) => (
            <SelectItem key={v} value={v}>
              {tailLabel(v)}
            </SelectItem>
          ))}
        </Select>
        <Select aria-label={t(($) => $.logs.since)} size="small" items={Object.fromEntries(SINCES.map((v) => [v, sinceLabel(v)]))} value={since} onValueChange={(v) => setSince(v as Since)} className="w-auto">
          {SINCES.map((v) => (
            <SelectItem key={v} value={v}>
              {sinceLabel(v)}
            </SelectItem>
          ))}
        </Select>
        <label className="flex items-center gap-inline-sm text-body-1 text-fg">
          <Checkbox checked={timestamps} onCheckedChange={(c) => setTimestamps(c === true)} /> {t(($) => $.logs.timestamps)}
        </label>
        <label className="flex items-center gap-inline-sm text-body-1 text-fg">
          <Checkbox checked={wrap} onCheckedChange={(c) => setWrap(c === true)} /> {t(($) => $.logs.wrap)}
        </label>
        <span className="flex-1" />
        {live ? <LiveBadge live={live} unit="lines/s" /> : null}
        {!previous && waiting === null ? (
          streaming ? (
            <Button appearance="subtle" size="small" onClick={stop}>
              <Icon icon={Stop} /> {t(($) => $.action.stop, { ns: "common" })}
            </Button>
          ) : (
            <Button appearance="subtle" size="small" onClick={resume}>
              <Icon icon={Play} /> {t(($) => $.action.resume, { ns: "common" })}
            </Button>
          )
        ) : null}
      </PageBar>
      {error ? (
        <div className="px-inset-lg pb-stack-sm">
          <ErrorState error={error} onRetry={resume} />
        </div>
      ) : null}
      {waiting !== null ? (
        <div className="px-inset-lg pb-stack-sm" role="status">
          <EmptyLine
            action={
              <Button appearance="secondary" size="small" onClick={() => setPrevious(true)}>
                <Icon icon={History} /> {t(($) => $.logs.showPrevious)}
              </Button>
            }
          >
            {t(($) => $.logs.waiting, { container, reason: waiting })}
          </EmptyLine>
        </div>
      ) : null}
      {noPrevious ? (
        <div className="px-inset-lg pb-stack-sm" role="status">
          <EmptyLine>{t(($) => $.logs.noPrevious, { container })}</EmptyLine>
        </div>
      ) : null}
      <LogViewer
        ref={viewer}
        aria-label={t(($) => $.logs.label, { container })}
        maxLines={MAX_LOG_LINES}
        defaultFollow
        wrap={wrap}
        timestamps={timestamps}
        onDownload={download}
        emptyText={streaming ? t(($) => $.logs.waitingFirst) : t(($) => $.logs.none)}
        className="min-h-0 flex-1 border-t border-border-subtle"
      />
    </div>
  );
}
