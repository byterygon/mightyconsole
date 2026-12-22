// A stream's Schedules (DOC-21 §6.8.4, OQ 158, 159; mockup frames sc-view, sc-cancel): the
// schedules that wait under a subject filter (remembered per stream in this browser), when each
// fires (in the browser's zone, UTC on hover; a repeat in words), where it sends, its size and a
// repeat's last run. Auto refresh, Off by default. New schedule… and Replace… open the sheet;
// Show payload and headers opens the message in Messages; Copy as a new schedule fills the sheet
// without its subject; Cancel schedule… purges its subject
// after the server checks it still holds a schedule (Write, `nats.write`, a confirmation).
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { Gated, deniedItem, useGateFor } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { gutterTable } from "@/app/page";
import { ErrorState, LoadingRows } from "@/app/states";
import { columnWidths } from "@/app/table-prefs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { NatsConsumerInfo, NatsSchedule, NatsSchedulesListOutput } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Add, CalendarClock, Code, Copy, DismissCircle, Edit, MoreHorizontal } from "@/lib/icons";
import { EmptyPart } from "./parts";
import { cn } from "@/lib/cn";
import { subjectMatches } from "@/messaging/schemas/model";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError } from "../types";
import { levelReason, useServerLevel } from "./api-level";
import { ConfirmDialog, useAction } from "./JetStreamDialogs";
import { validatePattern } from "./profile";
import { type ScheduleDraft, draftOf, repeatWords } from "./schedule";
import { ScheduleSheet } from "./ScheduleSheet";

const filterKey = (profileId: string, stream: string) => `mightyconsole.nats.schedules.${profileId}.${stream}`;

function keptFilter(key: string): string {
  try {
    return localStorage.getItem(key) ?? ">";
  } catch {
    return ">";
  }
}

export interface SchedulesViewProps {
  stream: string;
  /** A subject to show (the Nats-Scheduler link); `key` changes when asked again. */
  show?: { subject: string; key: number } | undefined;
  ttlAllowed: boolean;
  consumers: readonly NatsConsumerInfo[] | null;
  active: boolean;
  profile: ProfileRecord;
  connId: string;
  client: MightyClient;
  note(error: unknown): DescribedError;
  /** Messages, at the schedule's own message (its payload and headers, through the codecs). */
  onShowMessage(schedule: NatsSchedule): void;
}

/** "14:00 today"-style time in the browser's zone, the UTC instant on hover. */
function When({ s }: { s: NatsSchedule }) {
  const fmt = useFormat();
  if (s.atUs === undefined) return <span>{repeatWords(s)}</span>;
  const at = new Date(s.atUs / 1000);
  return <span title={at.toISOString().replace(/\.\d+Z$/, "Z")}>{fmt.dateTime(at)}</span>;
}

export function SchedulesView({ stream, show, ttlAllowed, consumers, active, profile, connId, client, note, onShowMessage }: SchedulesViewProps) {
  const { t } = useTranslation("nats");
  const fmt = useFormat();
  const createGate = useGateFor("nats.js.schedules.create", t(($) => $.schedules.refusalCreate), profile);
  const cancelGate = useGateFor("nats.js.schedules.cancel", t(($) => $.schedules.refusalCancel), profile);
  const server = useServerLevel(client, connId);
  const needs214 = levelReason("2.14", server, profile.name);
  const key = filterKey(profile.id, stream);
  const [filter, setFilter] = useState(() => keptFilter(key));
  const [applied, setApplied] = useState(filter);
  const [data, setData] = useState<NatsSchedulesListOutput | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [sheet, setSheet] = useState<{ initial?: ScheduleDraft } | null>(null);
  const [cancelling, setCancelling] = useState<NatsSchedule | null>(null);
  const action = useAction(note);
  useEffect(() => {
    if (!show) return;
    setFilter(show.subject);
    setApplied(show.subject);
  }, [show]);
  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setError(null);
      try {
        setData(await client.nats.js.schedules.list({ connId, stream, subject: applied }));
      } catch (e) {
        if (quiet) throw e;
        setError(note(e));
      }
    },
    [client, connId, stream, applied, note],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const auto = useAutoRefresh({ kind: "nats.stream.schedules", defaultMs: 0, active, enabled: data !== null, data, run: () => load(true), note });
  const apply = () => {
    const f = filter.trim() || ">";
    if (validatePattern(f)) return;
    setApplied(f);
    try {
      localStorage.setItem(key, f);
    } catch {
      // Blocked storage: the filter lasts while the tab is open.
    }
  };
  const schedules = data?.schedules ?? [];
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // A consumer that takes a schedule's subject receives the schedule itself (DOC-21 §6.8.9).
  const overlapping = (consumers ?? []).find((c) => schedules.some((s) => (c.config.filterSubjects.length === 0 ? true : c.config.filterSubjects.some((f) => subjectMatches(f, s.subject)))));
  const problem = filter.trim() ? validatePattern(filter.trim()) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-inline-lg px-inset-lg py-inset-sm">
        <form
          className="flex items-center gap-inline-sm"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <Input size="small" aria-label={t(($) => $.schedules.filter)} value={filter} onValueChange={setFilter} onBlur={apply} className="w-field font-mono" spellCheck={false} aria-invalid={problem !== null} title={problem ?? undefined} />
        </form>
        <span className="text-body-1 text-fg-muted">{t(($) => $.schedules.waiting, { count: schedules.length })}</span>
        <span className="flex-1 text-caption-1 text-fg-muted">{t(($) => $.schedules.zoneNote, { zone })}</span>
        <AutoRefreshControl auto={auto} />
        <Gated refusal={createGate}>
          <Button appearance="primary" onClick={() => setSheet({})}>
            <Icon icon={Add} /> {t(($) => $.schedules.newAction)}
          </Button>
        </Gated>
      </div>
      {overlapping ? (
        <Alert intent="info" className="mx-inset-lg mb-stack-sm">
          <AlertTitle>{t(($) => $.schedules.overlapTitle, { consumer: overlapping.name })}</AlertTitle>
          <AlertDescription>{t(($) => $.schedules.overlapText)}</AlertDescription>
        </Alert>
      ) : null}
      {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
      {data === null && !error ? <LoadingRows label={t(($) => $.schedules.loading)} /> : null}
      {data !== null && schedules.length === 0 && !error ? <EmptyPart icon={CalendarClock} title={t(($) => $.schedules.none, { filter: applied })} className="px-inset-lg" /> : null}
      {data?.truncated ? <p className="px-inset-lg text-caption-1 text-warning-fg">{t(($) => $.schedules.truncated)}</p> : null}
      {schedules.length > 0 ? (
        <Table aria-label={t(($) => $.schedules.title)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("nats.schedules")}>
          <TableHeader>
            <TableRow>
              <TableHead>{t(($) => $.schedules.subject)}</TableHead>
              <TableHead>{t(($) => $.schedules.when)}</TableHead>
              <TableHead>{t(($) => $.schedules.sendsTo)}</TableHead>
              <TableHead align="end">{t(($) => $.schedules.payload)}</TableHead>
              <TableHead>{t(($) => $.schedules.lastRun)}</TableHead>
              <TableHead>
                <span className="sr-only">{t(($) => $.stream.rowActions)}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedules.map((s) => (
              <TableRow key={s.subject}>
                <TableCell className="font-mono">{s.subject}</TableCell>
                <TableCell>
                  <When s={s} />
                </TableCell>
                <TableCell className="font-mono">{s.source ? t(($) => $.schedules.withSource, { target: s.target, source: s.source }) : s.target}</TableCell>
                <TableCell align="end" className="tabular-nums">
                  {fmt.bytes(s.size)}
                </TableCell>
                <TableCell>{s.lastRunUs !== undefined ? fmt.dateTime(new Date(s.lastRunUs / 1000)) : "—"}</TableCell>
                <TableCell align="end">
                  <span className="inline-flex">
                    <IconButton appearance="subtle" aria-label={t(($) => $.schedules.replace, { subject: s.subject })} title={t(($) => $.schedules.replaceHint)} onClick={() => setSheet({ initial: draftOf(s) })} {...deniedItem(createGate)}>
                      <Icon icon={Edit} />
                    </IconButton>
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.schedules.more, { subject: s.subject })} />}>
                        <Icon icon={MoreHorizontal} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => onShowMessage(s)}>
                          <Icon icon={Code} /> {t(($) => $.schedules.showMessage)}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setSheet({ initial: { ...draftOf(s), subject: "" } })} {...deniedItem(createGate)}>
                          <Icon icon={Copy} /> {t(($) => $.schedules.copyAsNew)}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => setCancelling(s)} {...deniedItem(cancelGate)}>
                          <Icon icon={DismissCircle} /> {t(($) => $.schedules.cancelAction)}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <ScheduleSheet
        open={sheet !== null}
        onOpenChange={(o) => !o && setSheet(null)}
        stream={stream}
        ttlAllowed={ttlAllowed}
        needs214={needs214}
        version={server?.version ?? ""}
        existing={schedules}
        initial={sheet?.initial}
        profile={profile}
        connId={connId}
        client={client}
        refusal={createGate}
        onSaved={() => void load(true).catch(() => undefined)}
      />
      <ConfirmDialog
        open={cancelling !== null}
        onOpenChange={(o) => {
          if (!o) {
            setCancelling(null);
            action.clear();
          }
        }}
        title={t(($) => $.schedules.cancelTitle, { subject: cancelling?.subject ?? "" })}
        description={t(($) => $.schedules.cancelText, { size: fmt.bytes(cancelling?.size ?? 0), target: cancelling?.target ?? "", when: cancelling?.atUs !== undefined ? fmt.dateTime(new Date(cancelling.atUs / 1000)) : cancelling ? repeatWords(cancelling) : "" })}
        confirm={t(($) => $.schedules.cancelConfirm)}
        cancelLabel={t(($) => $.schedules.keep)}
        danger={false}
        disabled={false}
        busy={action.busy}
        error={action.error}
        onConfirm={() =>
          cancelling &&
          void action.run(
            async () => {
              const out = await client.nats.js.schedules.cancel({ connId, stream, subject: cancelling.subject });
              if (!out.cancelled) throw new Error(t(($) => $.schedules.alreadyFired, { subject: cancelling.subject }));
            },
            () => {
              setCancelling(null);
              void load(true).catch(() => undefined);
            },
          )
        }
      >
        <ul className="list-disc ps-inset-lg text-body-1 text-fg-muted">
          <li>{t(($) => $.schedules.cancelChecks)}</li>
          <li>{t(($) => $.schedules.cancelDenyDelete)}</li>
        </ul>
      </ConfirmDialog>
    </div>
  );
}
