// The drift report (DOC-30 §3.17.9, OQ 39, OQ 46; mockup d-drift): where responses differed from the
// spec in anyone's sends, per endpoint, status and JSON path. Counts only: never a value, never who
// sent it. Everyone who reads the API sees it; Copy report gives Markdown for the backend team;
// editors clear it; a new spec version starts a new count. Auto refresh is off until chosen.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated, useGateFor } from "@/app/access-ui";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { PageFooter, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { type SortTab, columnWidths, useTableSort } from "@/app/table-prefs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiDriftOutput, ApiDriftRow } from "@/gen/api";
import { CheckmarkCircle, Copy, Delete, Flash } from "@/lib/icons";
import type { TFunction } from "i18next";
import type { TabProps } from "../types";
import { PartBar } from "./page-parts";
import { reloadDrift } from "./state";
import { Method } from "./tree";

/** What differed, in words; `found` is the JSON type or media type seen. */
export function difference(t: TFunction<"api">, row: Pick<ApiDriftRow, "kind" | "found">): string {
  switch (row.kind) {
    case "status":
      return t(($) => $.drift.status);
    case "mediaType":
      return t(($) => $.drift.mediaType, { found: row.found });
    case "notJson":
      return t(($) => $.drift.notJson);
    case "type":
      return t(($) => $.drift.type, { found: row.found });
    case "required":
      return t(($) => $.drift.required);
    case "enum":
      return t(($) => $.drift.enum);
    case "format":
      return t(($) => $.drift.format);
    case "extraProperty":
      return t(($) => $.drift.extra);
    default:
      return t(($) => $.drift.schema);
  }
}

const split = (key: string): [string, string] => {
  const at = key.indexOf(" ");
  return at < 0 ? ["", key] : [key.slice(0, at), key.slice(at + 1)];
};

export function DriftTab({ profile, connId, client, tab, note, navigate, active, onContract }: TabProps & { onContract: (() => void) | undefined }) {
  const { t, i18n } = useTranslation("api");
  const [report, setReport] = useState<ApiDriftOutput | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const clearGate = useGateFor("api.drift.clear", t(($) => $.drift.clearNeeds), profile);
  const load = async (quiet = false) => {
    if (connId === null) return;
    try {
      setReport(await reloadDrift(client, connId));
      setError(null);
    } catch (e) {
      if (quiet) throw e;
      setError(e);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads the props it needs
  }, [client, connId]);
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && report !== null, data: report, run: () => load(true), note });
  const place: SortTab = { tab, navigate };
  const sort = useTableSort<ApiDriftRow>(place, "drift", {
    endpoint: (r) => r.endpoint,
    status: (r) => r.status,
    path: (r) => r.path,
    difference: (r) => difference(t, r),
    count: (r) => r.count,
    first: (r) => r.first,
    last: (r) => r.last,
  });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const rows = report ? [...report.rows].sort((a, b) => b.count - a.count) : [];
  const shown = sort.rows(rows);
  const top = rows[0];
  const day = new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short" });
  const endpoints = new Set(rows.map((r) => r.endpoint)).size;

  const markdown = () => {
    if (!report) return "";
    const line = (r: ApiDriftRow) => `| \`${r.endpoint}\` | ${r.status} | ${r.path ? `\`${r.path}\`` : "—"} | ${difference(t, r)} | ${r.count} | ${day.format(r.first)} | ${day.format(r.last)} |`;
    return [`# ${t(($) => $.drift.title, { name: profile.name })}`, "", t(($) => $.drift.subtitle, { version: report.version }), "", `| ${t(($) => $.drift.endpoint)} | ${t(($) => $.drift.statusCol)} | ${t(($) => $.drift.path)} | ${t(($) => $.drift.difference)} | ${t(($) => $.drift.count)} | ${t(($) => $.drift.first)} | ${t(($) => $.drift.last)} |`, "| --- | --- | --- | --- | ---: | --- | --- |", ...rows.map(line)].join("\n");
  };
  const clear = async () => {
    setBusy(true);
    try {
      await client.api.drift.clear({ connId });
      setClearing(false);
      await load();
    } catch (e) {
      setError(e);
      setClearing(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PartBar line={report ? t(($) => $.drift.subtitle, { version: report.version }) : undefined}>
        <AutoRefreshControl auto={auto} />
        {onContract ? (
          <Button appearance="secondary" onClick={onContract}>
            <Icon icon={CheckmarkCircle} /> {t(($) => $.contract.menu)}
          </Button>
        ) : null}
        <Button appearance="subtle" disabled={rows.length === 0} onClick={() => void navigator.clipboard.writeText(markdown())}>
          <Icon icon={Copy} /> {t(($) => $.drift.copy)}
        </Button>
        <Gated refusal={clearGate}>
          <Button appearance="subtle" disabled={rows.length === 0} onClick={() => setClearing(true)}>
            <Icon icon={Delete} /> {t(($) => $.drift.clear)}
          </Button>
        </Gated>
      </PartBar>
      <PageRegion className="overflow-auto">
        {error ? <ErrorState error={note(error)} onRetry={() => void load()} /> : null}
        {!report && !error ? <LoadingRows label={t(($) => $.drift.loading)} /> : null}
        {report && top ? (
          <div className="p-inset-lg pb-0">
            <Alert intent="warning" data-testid="drift-top">
              <AlertTitle>{t(($) => $.drift.top, { count: top.count, path: top.path || top.endpoint, what: difference(t, top) })}</AlertTitle>
              <AlertDescription>{t(($) => $.drift.topLine, { endpoint: top.endpoint, status: top.status, since: day.format(top.first) })}</AlertDescription>
            </Alert>
          </div>
        ) : null}
        {report && rows.length === 0 ? <p className="p-inset-lg text-body-1 text-fg-muted">{t(($) => $.drift.none)}</p> : null}
        {rows.length > 0 ? (
          <Table aria-label={t(($) => $.drift.table)} {...columnWidths("api.drift")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("endpoint")}>{t(($) => $.drift.endpoint)}</TableHead>
                <TableHead {...sort.head("status")}>{t(($) => $.drift.statusCol)}</TableHead>
                <TableHead {...sort.head("path")}>{t(($) => $.drift.path)}</TableHead>
                <TableHead {...sort.head("difference")}>{t(($) => $.drift.difference)}</TableHead>
                <TableHead align="end" {...sort.head("count")}>
                  {t(($) => $.drift.count)}
                </TableHead>
                <TableHead {...sort.head("first")}>{t(($) => $.drift.first)}</TableHead>
                <TableHead {...sort.head("last")}>{t(($) => $.drift.last)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => {
                const [method, path] = split(r.endpoint);
                return (
                  <TableRow key={`${r.endpoint} ${r.status} ${r.path} ${r.kind} ${r.found}`}>
                    <TableCell>
                      <span className="flex items-center gap-inline-sm">
                        <Method method={method} /> <span className="font-mono">{path}</span>
                      </span>
                    </TableCell>
                    <TableCell>{r.status}</TableCell>
                    <TableCell className="font-mono text-caption-1">{r.path || "—"}</TableCell>
                    <TableCell>{difference(t, r)}</TableCell>
                    <TableCell className="text-end font-mono">{r.count}</TableCell>
                    <TableCell className="text-fg-muted">{day.format(r.first)}</TableCell>
                    <TableCell className="text-fg-muted">
                      <RelativeTime date={r.last} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
      <PageFooter>
        <Icon icon={Flash} size="sm" /> {t(($) => $.drift.footer)}
        {endpoints > 0 ? <span className="ms-auto">{t(($) => $.drift.summary, { count: rows.length, endpoints })}</span> : null}
      </PageFooter>
      <AlertDialog open={clearing} onOpenChange={(o) => !o && !busy && setClearing(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.drift.clearTitle)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.drift.clearLine)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" loading={busy} onClick={() => void clear()}>
              {t(($) => $.drift.clear)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
