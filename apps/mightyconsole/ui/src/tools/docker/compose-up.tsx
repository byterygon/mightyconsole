// Compose Up (TSK-246, TSK-274; DOC-21 Open questions 116, 117, 119, 154; mockup docs/mockups/mightyconsole/
// docker-compose, frames c-up, c-up-run, u-socket, u-noexec, u-nocli, u-nofile, u-label,
// st-up-fail). Up runs `docker --host 'unix://<socket>' compose … up --detach --no-build` on the
// host over SSH, as the profile's login, with values the server reads from the project's labels
// (or saved before Down) and the connection's socket path, all checked before anything runs. The dialog shows what `docker.compose.upCheck` found: the values, the four
// checks (the first that failed stops the rest) and the exact command with the values marked;
// then `docker.compose.up` streams Compose's own output. Closing the tab or Stop waiting only
// stops showing it: the command goes on on the host, and its end is in the audit log.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated, useGateFor } from "@/app/access-ui";
import { liveTimeout, type MightyClient } from "@/app/client";
import { Page, PageHeader } from "@/app/page";
import { ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { LogViewer, type LogLine, type LogViewerHandle } from "@/components/ui/log-viewer";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import * as api from "@/gen/api";
import type { ComposeUpCheck, ComposeUpSummary, DockerTransportKind, UpFailure } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { ArrowUpload, CheckmarkCircle, Copy, ErrorCircle, Stop, Subtract } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError } from "../types";
import { type ComposeUpLine, clockText, fixed, fmt, formatBytes, parseLines, spanWords } from "./format";

const PROCEDURE = "docker.compose.up";

/** The options' words at the end of the command, as the server writes them (`PULL_FLAG`, `ORPHANS_FLAG`). */
const PULL_FLAG = " --pull always";
const ORPHANS_FLAG = " --remove-orphans";

/** What Up was started with. */
export interface UpStart {
  id: number;
  pull: boolean;
  removeOrphans: boolean;
  command: string;
  login: string;
  at: number;
}

// ---- Up asked for from another tab (the Containers list's project row) --------------------------

const requests = new Set<string>();
const listeners = new Set<() => void>();
const requestKey = (connId: string, project: string) => `${connId}\u0000${project}`;

/** Asks the project's tab to open its Up dialog (the row menu opens the tab first). */
export function requestUp(connId: string, project: string): void {
  requests.add(requestKey(connId, project));
  for (const l of listeners) l();
}

/** Opens the Up dialog when another tab asked for it. */
export function useUpRequest(connId: string | null, project: string, open: () => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (connId === null) return;
    const check = () => {
      if (requests.delete(requestKey(connId, project))) latest.current();
    };
    check();
    listeners.add(check);
    return () => void listeners.delete(check);
  }, [connId, project]);
}

// ---- Whether the connection runs over SSH ----------------------------------------------------------

const transports = new WeakMap<MightyClient, Map<string, Promise<DockerTransportKind | null>>>();

/** The connection's transport (`docker.host.info`), once per handle; `null` while unknown. */
export function useTransport(client: MightyClient, connId: string | null): DockerTransportKind | null {
  const [kind, setKind] = useState<DockerTransportKind | null>(null);
  useEffect(() => {
    if (connId === null) return;
    let live = true;
    const known = transports.get(client) ?? new Map<string, Promise<DockerTransportKind | null>>();
    transports.set(client, known);
    let transport = known.get(connId);
    if (!transport) {
      transport = client.docker.host.info({ connId }).then(
        (h) => h.transport,
        () => null,
      );
      known.set(connId, transport);
    }
    void transport.then((k) => live && setKind(k));
    return () => {
      live = false;
    };
  }, [client, connId]);
  return kind;
}

/** Why Up is off on a connection that is not over SSH (frame u-socket); `null` over SSH or while unknown. */
export function notSshReason(kind: DockerTransportKind | null, host: string): string | null {
  if (kind === null || kind === "ssh") return null;
  const via = kind === "tcp" ? "TCP" : i18n.t(($) => $.compose.up.viaSocket, { ns: "docker" });
  return i18n.t(($) => $.compose.up.notSsh, { ns: "docker", host, via });
}

// ---- Words ------------------------------------------------------------------------------------------

/** `5.2 s` under a minute, then in words. */
export function upSpan(ms: number): string {
  return ms < 60_000 ? `${fixed(ms / 1000, 1)} s` : spanWords(ms);
}

const fieldName: Record<"socket" | "project" | "workingDir" | "configFiles" | "envFiles", string> = {
  socket: "socket path",
  project: "project",
  workingDir: "working_dir",
  configFiles: "config_files",
  envFiles: "environment_file",
};

function problemText(failure: Extract<UpFailure, { check: "values" }>): string {
  const ns = "docker" as const;
  switch (failure.problem) {
    case "missing":
      return i18n.t(($) => $.compose.up.problem.missing, { ns });
    case "differ":
      return i18n.t(($) => $.compose.up.problem.differ, { ns });
    case "name":
      return i18n.t(($) => $.compose.up.problem.name, { ns });
    case "tooLong":
      return i18n.t(($) => $.compose.up.problem.tooLong, { ns });
    case "lineBreak":
      return i18n.t(($) => $.compose.up.problem.lineBreak, { ns });
    case "quote":
      return i18n.t(($) => $.compose.up.problem.quote, { ns });
    case "relative":
      return i18n.t(($) => $.compose.up.problem.relative, { ns });
    case "dotDot":
      return i18n.t(($) => $.compose.up.problem.dotDot, { ns });
  }
}

/** Why Up is not offered, by the check that failed (frames u-noexec, u-nocli, u-nofile, u-label). */
function whyText(failure: UpFailure, host: string): string {
  const ns = "docker" as const;
  switch (failure.check) {
    case "values":
      return failure.field === "socket" ? i18n.t(($) => $.compose.up.why.socket, { ns }) : i18n.t(($) => $.compose.up.why.values, { ns });
    case "exec":
      return i18n.t(($) => $.compose.up.why.exec, { ns });
    case "compose":
      return i18n.t(($) => $.compose.up.why.compose, { ns });
    case "files":
      return i18n.t(($) => $.compose.up.why.files, { ns, host });
  }
}

/** A value as the dialog shows it: a line break as ⏎, so it cannot hide a second line. */
const shown = (value: string | undefined) => (value ?? "").replace(/\r\n|\r|\n/g, "⏎");

// ---- The dialog --------------------------------------------------------------------------------------

type CheckState = "ok" | "bad" | "neutral";

function CheckRow({ state, text, detail }: { state: CheckState; text: React.ReactNode; detail?: React.ReactNode }) {
  const { t } = useTranslation("docker");
  const icon = state === "ok" ? CheckmarkCircle : state === "bad" ? ErrorCircle : Subtract;
  const color = state === "ok" ? "text-success-fg" : state === "bad" ? "text-danger-fg" : "text-fg-muted";
  return (
    <li className="flex items-baseline gap-inline-sm" data-state={state}>
      <Icon icon={icon} className={`shrink-0 self-center ${color}`} filled={state !== "neutral"} />
      <span className={`min-w-0 ${state === "neutral" ? "text-fg-muted" : ""}`}>{text}</span>
      <span className="flex-1" />
      <span className="min-w-0 max-w-1/2 text-end text-fg-muted">{state === "neutral" ? t(($) => $.compose.up.notChecked) : detail}</span>
    </li>
  );
}

const mono = (text: string) => <span className="font-mono">{text}</span>;

function Checks({ check, host }: { check: ComposeUpCheck; host: string }) {
  const { t } = useTranslation("docker");
  const order = ["values", "exec", "compose", "files"] as const;
  const failedAt = check.failed ? order.indexOf(check.failed.check) : order.length;
  const state = (i: number): CheckState => (i < failedAt ? "ok" : i === failedAt ? "bad" : "neutral");
  const f = check.failed;
  const login = mono(check.login);
  const file = check.file;
  const fileName = file ? file.path.slice(file.path.lastIndexOf("/") + 1) : "";
  const fileFacts = file ? [fileName, file.size !== undefined ? formatBytes(file.size) : null, file.modifiedMs !== undefined ? t(($) => $.compose.up.changed, { at: fmt().dateTime(new Date(file.modifiedMs)) }) : null].filter(Boolean).join(" · ") : undefined;
  return (
    <ul aria-label={t(($) => $.compose.up.checks)} className="flex flex-col gap-stack-xs rounded-md border border-border-subtle px-inset-md py-stack-sm">
      <CheckRow
        state={state(0)}
        text={f?.check === "values" ? (f.field === "socket" ? t(($) => $.compose.up.socketBad) : t(($) => $.compose.up.valuesBad, { problem: problemText(f), field: fieldName[f.field], project: check.project })) : t(($) => $.compose.up.valuesOk)}
        detail={f?.check === "values" && f.field === "socket" ? t(($) => $.compose.up.socketFrom) : check.source === "remembered" ? t(($) => $.compose.up.fromRemembered) : t(($) => $.compose.up.fromLabels)}
      />
      <CheckRow
        state={state(1)}
        text={
          f?.check === "exec" ? (
            <>
              {login} {f.refused ? t(($) => $.compose.up.execRefused) : t(($) => $.compose.up.execOther)}
            </>
          ) : (
            <>
              {login} {t(($) => $.compose.up.execOk)}
            </>
          )
        }
        detail={f?.check === "exec" ? (f.said ?? t(($) => $.compose.up.execBadDetail)) : t(($) => $.compose.up.execOkDetail)}
      />
      <CheckRow
        state={state(2)}
        text={f?.check === "compose" ? t(($) => $.compose.up.composeBad, { host }) : check.version ? t(($) => $.compose.up.composeOk, { version: check.version, host }) : t(($) => $.compose.up.composeNeutral, { host })}
        detail={f?.check === "compose" ? (f.exitCode !== undefined ? t(($) => $.compose.up.composeBadDetail, { said: f.said, code: f.exitCode }) : f.said) : undefined}
      />
      <CheckRow
        state={state(3)}
        text={
          f?.check === "files" ? (
            <>
              {mono(f.file)} {t(($) => $.compose.up.filesBad, { host })}
            </>
          ) : (
            t(($) => $.compose.up.filesOk, { host })
          )
        }
        detail={f?.check === "files" ? t(($) => $.compose.up.filesBadDetail) : fileFacts}
      />
    </ul>
  );
}

interface UpDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  project: string;
  connId: string;
  client: MightyClient;
  profile: ProfileRecord;
  note(error: unknown): DescribedError;
  onStart(start: Omit<UpStart, "id" | "at">): void;
}

/** Up (frame c-up, and u-noexec, u-nocli, u-nofile, u-label when a check fails). */
export function UpDialog({ open, onOpenChange, project, connId, client, profile, note, onStart }: UpDialogProps) {
  const { t } = useTranslation("docker");
  const gate = useGateFor("docker.compose.up", t(($) => $.refusal.composeUp), profile);
  const [check, setCheck] = useState<ComposeUpCheck | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [pull, setPull] = useState(false);
  const [orphans, setOrphans] = useState(false);
  const host = profile.name;
  useEffect(() => {
    if (!open) return;
    let live = true;
    setCheck(null);
    setError(null);
    setPull(false);
    setOrphans(false);
    client.docker.compose.upCheck({ connId, project }).then(
      (c) => live && setCheck(c),
      (e) => live && setError(note(e)),
    );
    return () => {
      live = false;
    };
  }, [open, client, connId, project, note]);
  const ok = check !== null && check.failed === undefined;
  const command = check ? check.command.map((p) => p.text).join("") + (pull ? PULL_FLAG : "") + (orphans ? ORPHANS_FLAG : "") : "";
  const submit = <Button appearance="primary" disabled={!ok} onClick={() => check && onStart({ pull, removeOrphans: orphans, command, login: check.login })}>
    <Icon icon={ArrowUpload} /> {t(($) => $.compose.up.submit, { project })}
  </Button>;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-panel-xl">
        <DialogHeader>
          <DialogTitle>{t(($) => $.compose.up.title, { project, host })}</DialogTitle>
          <DialogDescription>
            {check ? (
              <>
                {t(($) => $.compose.up.lead, { host })} {mono(check.login)}.{" "}
              </>
            ) : null}
            <InfoHint label={t(($) => $.compose.up.about)}>{t(($) => $.compose.up.aboutText)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          {check === null && error === null ? <LoadingRows label={t(($) => $.compose.up.checking, { project, host })} /> : null}
          {check ? (
            <>
              <DescriptionList layout="inline">
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.compose.project)}</DescriptionListTerm>
                  <DescriptionListDetails>
                    <b>{check.project}</b>
                  </DescriptionListDetails>
                </DescriptionListItem>
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.compose.workingDir)}</DescriptionListTerm>
                  <DescriptionListDetails className="font-mono">{shown(check.workingDir)}</DescriptionListDetails>
                </DescriptionListItem>
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.compose.files)}</DescriptionListTerm>
                  <DescriptionListDetails className="font-mono">{shown(check.configFiles)}</DescriptionListDetails>
                </DescriptionListItem>
                {check.envFiles ? (
                  <DescriptionListItem>
                    <DescriptionListTerm>{t(($) => $.compose.up.envFiles)}</DescriptionListTerm>
                    <DescriptionListDetails className="font-mono">{shown(check.envFiles)}</DescriptionListDetails>
                  </DescriptionListItem>
                ) : null}
              </DescriptionList>
              <Checks check={check} host={host} />
              {ok ? (
                <>
                  <div className="flex flex-col gap-stack-xs">
                    <b>{t(($) => $.compose.up.commandOn, { host })}</b>
                    <code aria-label={t(($) => $.compose.up.commandOn, { host })} className="block whitespace-pre-wrap break-all rounded-md border border-border-subtle bg-layer-alt px-inset-md py-stack-sm font-mono text-code">
                      {check.command.map((p, i) =>
                        p.fromLabel ? (
                          <mark key={i} data-from-label="" className="rounded-sm bg-accent-subtle px-px text-accent-subtle-fg">
                            {p.text}
                          </mark>
                        ) : (
                          <span key={i}>{p.text}</span>
                        ),
                      )}
                      {pull ? <span>{PULL_FLAG}</span> : null}
                      {orphans ? <span>{ORPHANS_FLAG}</span> : null}
                    </code>
                    <span className="text-caption-1 text-fg-muted">{t(($) => $.compose.up.marked)}</span>
                  </div>
                  <div className="flex flex-col gap-stack-xs">
                    <label className="flex items-center gap-inline-sm">
                      <Checkbox checked={pull} onCheckedChange={(c) => setPull(c === true)} />
                      {t(($) => $.compose.up.pull)}
                    </label>
                    <label className="flex items-center gap-inline-sm">
                      <Checkbox checked={orphans} onCheckedChange={(c) => setOrphans(c === true)} />
                      {t(($) => $.compose.up.orphans)}
                    </label>
                  </div>
                </>
              ) : check.failed ? (
                <Alert intent="danger">
                  <AlertTitle>{t(($) => $.compose.up.notOffered, { project })}</AlertTitle>
                  <AlertDescription>{whyText(check.failed, host)}</AlertDescription>
                </Alert>
              ) : null}
            </>
          ) : null}
          {error ? <ErrorState error={error} /> : null}
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {ok || check === null ? t(($) => $.action.cancel, { ns: "common" }) : t(($) => $.action.close, { ns: "common" })}
          </Button>
          {gate !== null ? (
            <Gated refusal={gate}>{submit}</Gated>
          ) : check?.failed ? (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>{submit}</TooltipTrigger>
              <TooltipContent>{t(($) => $.compose.up.checkFailed)}</TooltipContent>
            </Tooltip>
          ) : (
            submit
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- The run (frames c-up-run, st-up-fail) ------------------------------------------------------------

type RunState = { kind: "running" } | { kind: "ended"; summary: ComposeUpSummary } | { kind: "error"; error: DescribedError };

interface UpRunProps {
  start: UpStart;
  project: string;
  connId: string;
  client: MightyClient;
  profile: ProfileRecord;
  note(error: unknown): DescribedError;
  /** Exit code 0: the tab shows the project again. */
  onDone(summary: ComposeUpSummary): void;
  /** Stop waiting: the command goes on on the host. */
  onStopWaiting(): void;
  onAgain(): void;
}

const toViewer = (l: ComposeUpLine): LogLine => ({ ts: l.timeMs, stream: l.stream, text: l.text });

/** Compose's output while Up runs, and what failed when it did not end with 0. */
export function UpRun({ start, project, connId, client, profile, note, onDone, onStopWaiting, onAgain }: UpRunProps) {
  const { t } = useTranslation("docker");
  const viewer = useRef<LogViewerHandle>(null);
  const [state, setState] = useState<RunState>({ kind: "running" });
  const [now, setNow] = useState(Date.now());
  const [last, setLast] = useState("");
  const cancel = useRef<(() => void) | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let cancelled = false;
    const call = client.docker.compose.up({ connId, project, pull: start.pull, removeOrphans: start.removeOrphans, command: start.command, streamId: crypto.randomUUID() }, liveTimeout(api.procedures.docker.compose.up));
    cancel.current = () => {
      cancelled = true;
      call.cancel();
    };
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const chunk of call.chunks()) {
          if (cancelled) return;
          const lines = parseLines<ComposeUpLine>(chunk, decoder);
          viewer.current?.append(lines.map(toViewer));
          const text = lines.map((l) => l.text.trim()).filter(Boolean).at(-1);
          if (text) setLast(text);
        }
        const summary = await call.result;
        if (cancelled) return;
        if (summary.end === "exited" && summary.exitCode === 0) done.current(summary);
        else setState({ kind: "ended", summary });
      } catch (e) {
        if (!cancelled) setState({ kind: "error", error: note(e) });
      }
    })();
    // Leaving the tab stops showing it; the command goes on on the host.
    return () => cancel.current?.();
  }, [client, connId, project, start, note]);
  useEffect(() => {
    if (state.kind !== "running") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state.kind]);
  const stopWaiting = useCallback(() => {
    cancel.current?.();
    onStopWaiting();
  }, [onStopWaiting]);
  const copy = () => void navigator.clipboard?.writeText(viewer.current?.text() ?? "").catch(() => undefined);
  const failed = state.kind !== "running";
  const summary = state.kind === "ended" ? state.summary : null;
  const status =
    summary === null ? (
      state.kind === "running" ? (
        <span className="text-success-fg">{t(($) => $.compose.up.runningFor, { duration: upSpan(now - start.at) })}</span>
      ) : null
    ) : (
      <span className="text-danger-fg">{summary.end === "exited" ? t(($) => $.compose.up.exited, { code: summary.exitCode ?? "?", duration: upSpan(summary.durationMs) }) : t(($) => $.compose.up.notExited, { duration: upSpan(summary.durationMs) })}</span>
    );
  const failTitle = summary ? (summary.end === "exited" ? t(($) => $.compose.up.failedTitle, { code: summary.exitCode ?? "?" }) : summary.end === "stoppedWaiting" ? t(($) => $.compose.up.failedWaiting) : t(($) => $.compose.up.failedSession)) : null;
  return (
    <Page>
      <PageHeader
        title={project}
        adornment={
          <>
            <Badge appearance="tint" variant="neutral">
              {t(($) => $.project.badge)}
            </Badge>
            <Badge appearance="tint" variant={failed ? "danger" : "info"}>
              {failed ? t(($) => $.compose.up.failed) : t(($) => $.compose.up.running)}
            </Badge>
          </>
        }
        subtitle={`${profile.name} · ${t(($) => $.compose.up.startedAt, { time: clockText(start.at) })}`}
        actions={
          failed ? (
            <Button appearance="primary" onClick={onAgain}>
              <Icon icon={ArrowUpload} /> {t(($) => $.compose.up.again)}
            </Button>
          ) : (
            <Button appearance="secondary" onClick={stopWaiting}>
              <Icon icon={Stop} /> {t(($) => $.compose.up.stopWaiting)}
            </Button>
          )
        }
      />
      {summary !== null && failTitle !== null ? (
        <div className="px-inset-lg pt-stack-sm">
          <Alert intent="danger">
            <AlertTitle>{failTitle}</AlertTitle>
            <AlertDescription>{last ? t(($) => $.compose.up.lastLine, { line: last }) : t(($) => $.compose.up.noOutput)}</AlertDescription>
            <AlertActions>
              <Button appearance="subtle" size="small" onClick={copy}>
                <Icon icon={Copy} /> {t(($) => $.compose.up.copy)}
              </Button>
            </AlertActions>
          </Alert>
        </div>
      ) : null}
      {state.kind === "error" ? (
        <div className="px-inset-lg pt-stack-sm">
          <ErrorState error={state.error} />
        </div>
      ) : null}
      <div className="mt-stack-sm flex items-center gap-inline-md border-y border-border-subtle px-inset-lg py-stack-xs">
        <span className="text-caption-1-strong uppercase text-fg-muted">{t(($) => $.compose.up.output)}</span>
        <span className="min-w-0 truncate font-mono text-caption-1 text-fg-muted" title={start.command}>
          {start.command}
        </span>
        <span className="flex-1" />
        <span className="shrink-0 text-caption-1">{status}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <LogViewer ref={viewer} timestamps defaultFollow wrap aria-label={t(($) => $.compose.up.output)} />
      </div>
      <div className="flex items-center gap-inline-md border-t border-border-subtle px-inset-lg py-stack-xs text-caption-1 text-fg-muted">
        <span>{!failed ? t(($) => $.compose.up.footRunning, { login: start.login }) : summary?.end === "exited" ? t(($) => $.compose.up.footEnded) : t(($) => $.compose.up.footMayRun)}</span>
        {summary && summary.dropped > 0 ? <span>{t(($) => $.compose.up.dropped, { count: summary.dropped })}</span> : null}
        <span className="flex-1" />
        <span className="font-mono">{PROCEDURE}</span>
      </div>
    </Page>
  );
}
