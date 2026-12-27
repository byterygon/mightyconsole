// My runs of an API (DOC-39 §5.3; mockup u-list, u-list-none): the last 20, the newest first. The list
// follows a run that goes on.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LinkButton, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useActiveInterval } from "@/app/while-active";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiRun } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { CheckmarkCircle, Play } from "@/lib/icons";
import type { TabProps } from "../types";
import { EnvName, PartBar } from "./page-parts";
import { environmentsOf } from "./profile";
import { openRun, wordOf } from "./runs";

const POLL_MS = 2000;

/** `onStart` opens the setup, `onContract` that of a contract run; undefined while there is nothing to send. */
export function RunsTab({ profile, connId, client, note, openTab, tab, navigate, active, onStart, onContract }: TabProps & { onStart: (() => void) | undefined; onContract: (() => void) | undefined }) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const [runs, setRuns] = useState<ApiRun[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = async () => {
    if (connId === null) return;
    try {
      setRuns((await client.api.runs.list({ connId })).runs);
      setError(null);
    } catch (e) {
      setError(e);
    }
  };
  // Also when the tab is shown again: a run may have started or ended meanwhile.
  useEffect(() => {
    if (active) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads the props it needs
  }, [client, connId, active]);
  useActiveInterval(() => void load(), POLL_MS, active, runs?.some((r) => r.state === "running") ?? false);
  const envs = environmentsOf(profile.fields);
  const envOf = (r: ApiRun) => envs.find((e) => e.id === r.settings.environment);
  const nameOf = (r: ApiRun) => (r.contract ? t(($) => $.contract.run) : r.settings.name);
  const sort = useTableSort<ApiRun>({ tab, navigate }, "runs", {
    run: (r) => nameOf(r),
    result: (r) => wordOf(r).word,
    environment: (r) => envOf(r)?.name ?? r.settings.environment,
    sent: (r) => r.sends,
    failed: (r) => r.failed,
    started: (r) => r.startedAt,
  });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const start = (appearance: "primary" | "secondary") => (
    <>
      {onStart ? (
        <Button appearance={appearance} onClick={onStart}>
          <Icon icon={Play} /> {t(($) => $.run.menu)}
        </Button>
      ) : null}
      {onContract ? (
        <Button appearance={onStart ? "secondary" : appearance} onClick={onContract}>
          <Icon icon={CheckmarkCircle} /> {t(($) => $.contract.menu)}
        </Button>
      ) : null}
    </>
  );
  return (
    <>
      {runs && runs.length > 0 ? <PartBar line={t(($) => $.run.kept)}>{start("secondary")}</PartBar> : null}
      <PageRegion className={cn("overflow-auto", runs?.length === 0 && "mt-0 border-t-0")}>
        {error ? <ErrorState error={note(error)} onRetry={() => void load()} /> : null}
        {!runs && !error ? <LoadingRows label={t(($) => $.run.loading)} /> : null}
        {runs && runs.length === 0 ? (
          <EmptyPart icon={Play} title={t(($) => $.run.none, { name: profile.name })} className="p-inset-lg">
            {start("primary")}
          </EmptyPart>
        ) : null}
        {runs && runs.length > 0 ? (
          <Table aria-label={t(($) => $.run.tab)} className={gutterTable} {...columnWidths("api.runs")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("run")}>{t(($) => $.run.run)}</TableHead>
                <TableHead {...sort.head("result")}>{t(($) => $.run.result)}</TableHead>
                <TableHead {...sort.head("environment")}>{t(($) => $.request.environment)}</TableHead>
                <TableHead align="end" {...sort.head("sent")}>
                  {t(($) => $.run.sent)}
                </TableHead>
                <TableHead align="end" {...sort.head("failed")}>
                  {t(($) => $.tests.failed)}
                </TableHead>
                <TableHead {...sort.head("started")}>{t(($) => $.run.started)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sort.rows(runs).map((r) => {
                const { word, tone } = wordOf(r);
                return (
                  <TableRow key={r.id}>
                    <TableCell className="w-full max-w-0">
                      <LinkButton title={nameOf(r)} onOpen={() => openTab(openRun(r.id, r.settings.name, r.contract !== undefined))}>
                        {nameOf(r)}
                      </LinkButton>
                    </TableCell>
                    <TableCell>
                      <Badge appearance="tint" variant={tone}>
                        {word}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <EnvName env={envOf(r)} id={r.settings.environment} />
                    </TableCell>
                    <TableCell align="end" className="tabular-nums">
                      {fmt.count(r.sends)}
                    </TableCell>
                    <TableCell align="end" className="tabular-nums">
                      {fmt.count(r.failed)}
                    </TableCell>
                    <TableCell className="text-fg-muted">
                      <RelativeTime date={r.startedAt} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
    </>
  );
}
