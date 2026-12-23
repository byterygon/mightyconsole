// Schedules (Mightyconsole spec §9.3): `temporal.schedules { namespace }` lists them with their next
// runs and recent actions; a row opens `temporal.schedule` (ScheduleTab.tsx).
import { linkTo } from "@/app/tab-view";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { PlaceRowButton, placeButton, usePlaceLinks } from "@/app/place-link";
import { EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { cn } from "@/lib/cn";
import type { ScheduleSummary } from "@/gen/api";
import { Add, ArrowClockwise, CalendarClock } from "@/lib/icons";
import type { DescribedError, TabProps } from "../types";
import { formatTime, statusLabel } from "./format";
import { useTranslation } from "react-i18next";
import { ScheduleSheet } from "./ScheduleSheet";
import { useSheetRequest } from "./sheet-parts";

const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

export function SchedulesTab({ tab, navigate, profile, connId, client, active, useTabActions, note, openTab, go: goProp }: TabProps) {
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  const namespace = text(tab.params["namespace"]) || "default";
  const links = usePlaceLinks();
  const { t } = useTranslation("temporal");
  const schedulePlace = (scheduleId: string) => ({ kind: "temporal.schedule", params: { namespace, scheduleId }, title: scheduleId });
  const [creating, setCreating] = useState(false);
  // "Create schedule" from the palette opens this tab and asks it for the sheet.
  const request = useSheetRequest(profile.id, "createSchedule");
  useEffect(() => {
    if (request.waiting && active && connId !== null) {
      request.take();
      setCreating(true);
    }
  }, [request, active, connId]);
  const [rows, setRows] = useState<ScheduleSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const generation = useRef(0);
  const sort = useTableSort<ScheduleSummary>({ tab, navigate }, "schedules", {
    id: (s) => s.scheduleId,
    type: (s) => s.workflowType,
    spec: (s) => s.spec,
    paused: (s) => s.paused,
    next: (s) => Date.parse(s.nextRuns[0] ?? ""),
    last: (s) => {
      const action = s.recentActions[s.recentActions.length - 1];
      return Date.parse(action?.actualTime ?? action?.scheduledTime ?? "");
    },
  });

  // `quiet`: the auto refresh (no skeleton, the rows stay on failure, which is thrown), and it never
  // makes a newer manual load stale.
  const load = useCallback(async (quiet = false) => {
    if (connId === null) return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const list = await client.temporal.schedules.list({ connId, namespace, query: null });
      if (mine === generation.current) setRows(list);
    } catch (e) {
      if (mine !== generation.current) return;
      if (quiet) throw e;
      setRows([]);
      setError(note(e));
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, namespace, note]);

  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load() });
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && !loading, data: rows, run: () => load(true), note });

  return (
    <Page>
      <PageHeader
        title={t(($) => $.schedules.title)}
        subtitle={t(($) => $.schedules.subtitle, { profile: profile.name, namespace, count: rows.length })}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => void load()}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.schedules.refresh)}
            </Button>
            <Button appearance="primary" onClick={() => setCreating(true)}>
              <Icon icon={Add} /> {t(($) => $.schedule.create)}
            </Button>
          </>
        }
      />
      <ScheduleSheet
        open={creating}
        onOpenChange={setCreating}
        client={client}
        connId={connId}
        profile={profile}
        namespace={namespace}
        mode={{ kind: "create" }}
        suggestions={{ types: [...new Set(rows.map((s) => s.workflowType).filter(Boolean))] }}
        note={note}
        onSaved={(scheduleId) => {
          void load();
          go({ kind: "temporal.schedule", params: { namespace, scheduleId }, title: scheduleId });
        }}
      />
      <PageRegion>
      {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
      {loading && rows.length === 0 ? (
        <LoadingRows label={t(($) => $.schedules.loading)} />
      ) : rows.length === 0 && !error ? (
        <EmptyPart icon={CalendarClock} title={t(($) => $.schedules.empty, { namespace })} className="px-inset-lg" />
      ) : rows.length > 0 ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <Table aria-label={t(($) => $.schedules.title)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("temporal.schedules")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("id")}>{t(($) => $.schedules.id)}</TableHead>
                <TableHead {...sort.head("type")}>{t(($) => $.schedules.type)}</TableHead>
                <TableHead {...sort.head("spec")}>{t(($) => $.schedules.spec)}</TableHead>
                <TableHead {...sort.head("paused")}>{t(($) => $.schedules.state)}</TableHead>
                <TableHead {...sort.head("next")}>{t(($) => $.schedules.next)}</TableHead>
                <TableHead {...sort.head("last")}>{t(($) => $.schedules.last)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sort.rows(rows).map((s) => {
                const last = s.recentActions[s.recentActions.length - 1];
                return (
                  <TableRow key={s.scheduleId}>
                    <TableCell>
                      <span className="flex items-center gap-inline-xs">
                        <Button size="small" appearance="subtle" {...placeButton(links, schedulePlace(s.scheduleId), (e) => go(schedulePlace(s.scheduleId), e))}>
                          {s.scheduleId}
                        </Button>
                        <PlaceRowButton place={schedulePlace(s.scheduleId)} />
                      </span>
                    </TableCell>
                    <TableCell>{s.workflowType}</TableCell>
                    <TableCell>{s.spec}</TableCell>
                    <TableCell>
                      <Badge appearance="tint" variant={s.paused ? "warning" : "success"}>{s.paused ? t(($) => $.scheduleTab.paused) : t(($) => $.scheduleTab.active)}</Badge>
                    </TableCell>
                    <TableCell>{formatTime(s.nextRuns[0])}</TableCell>
                    <TableCell>{last ? `${formatTime(last.actualTime ?? last.scheduledTime)} ${last.status ? statusLabel(last.status as never) : ""}`.trim() : ""}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {/* The server reads at most 1,000 schedules (`schedules_list`). */}
          {rows.length >= 1000 && sort.active ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.table.sortedLoadedOnly, { ns: "common" })}</p> : null}
        </div>
      ) : null}
      </PageRegion>
    </Page>
  );
}
