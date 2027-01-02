// My history of an API (DOC-30 §3.16, OQ 23, OQ 46; mockup h-history): my last sends, newest first,
// with their environment, status and time; Open puts the request as it was written in a request
// tab, Send again sends it from there. Response bodies are kept only when I turn it on. Auto
// refresh is off until I choose it.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiHistoryEntry } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ArrowClockwise, Delete, Open, Send } from "@/lib/icons";
import type { TabProps } from "../types";
import { useWent } from "./LiveParts";
import { environmentsOf } from "./profile";
import { toneOf } from "./send";
import { setHistoryBodies, useApiState } from "./state";
import { PartBar } from "./page-parts";
import { Method } from "./tree";

const TONE_TEXT = { success: "text-success-fg", info: "text-info-fg", warning: "text-warning-fg", danger: "text-danger-fg" } as const;

/** The path and query of a sent URL, as the server masked it. */
const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, "") || "/";

export function HistoryTab({ profile, connId, client, note, openTab, tab, active }: TabProps) {
  const { t, i18n } = useTranslation("api");
  const state = useApiState(connId);
  const went = useWent();
  const fmt = useFormat();
  const [entries, setEntries] = useState<ApiHistoryEntry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = async (quiet = false) => {
    if (connId === null) return;
    try {
      const list = await client.api.history.list({ connId });
      setEntries(list.entries);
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
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && entries !== null, data: entries, run: () => load(true), note });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const envs = environmentsOf(profile.fields);
  const envName = (id: string) => envs.find((e) => e.id === id)?.name ?? id;
  // The path under the environment's base URL, as the request wrote it; else the URL's own path.
  const pathIn = (e: ApiHistoryEntry) => {
    const base = envs.find((v) => v.id === e.environment)?.baseUrl.replace(/\/+$/, "");
    return base && e.url.startsWith(base) ? e.url.slice(base.length) || "/" : pathOf(e.url);
  };
  const needle = search.trim().toLowerCase();
  const shown = (entries ?? []).filter((e) => needle === "" || pathIn(e).toLowerCase().includes(needle) || String(e.status).startsWith(needle));
  const time = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "medium" });
  const open = (e: ApiHistoryEntry, again: boolean) => {
    const name = `${e.method} ${pathIn(e)}`;
    openTab({ kind: "api.request", params: { history: e.id, name, ...(again ? { again: true } : {}) }, title: name });
  };
  const clear = async () => {
    setBusy(true);
    try {
      await client.api.history.delete({ connId, id: null });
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
      <PartBar line={t(($) => $.history.subtitle)}>
        <AutoRefreshControl auto={auto} />
        <Button appearance="subtle" onClick={() => void load()}>
          <Icon icon={ArrowClockwise} /> {t(($) => $.history.refresh)}
        </Button>
        <Button appearance="subtle" disabled={!entries || entries.length === 0} onClick={() => setClearing(true)}>
          <Icon icon={Delete} /> {t(($) => $.history.clear)}
        </Button>
      </PartBar>
      <PageRegion className="flex flex-col gap-stack-md overflow-auto p-inset-lg">
        <div className="flex flex-wrap items-center gap-inline-lg">
          <SearchInput aria-label={t(($) => $.history.search)} placeholder={t(($) => $.history.search)} value={search} onValueChange={setSearch} className="w-panel-sm" />
          <label className="flex items-center gap-inline-sm text-body-1">
            <Switch checked={state.prefs?.historyBodies === true} disabled={!state.prefs} onCheckedChange={(on) => void setHistoryBodies(client, connId, on).catch((e: unknown) => setError(e))} />
            {t(($) => $.history.keepBodies)}
          </label>
        </div>
        {error ? <ErrorState error={note(error)} /> : null}
        {!entries && !error ? <LoadingRows label={t(($) => $.history.loading)} /> : null}
        {entries && entries.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.history.empty)}</p> : null}
        {entries && entries.length > 0 ? (
          <Table aria-label={t(($) => $.history.table)}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.history.when)}</TableHead>
                <TableHead>{t(($) => $.history.request)}</TableHead>
                <TableHead>{t(($) => $.history.environment)}</TableHead>
                <TableHead>{t(($) => $.history.status)}</TableHead>
                <TableHead className="text-end">{t(($) => $.history.time)}</TableHead>
                <TableHead>
                  <span className="sr-only">{t(($) => $.history.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="whitespace-nowrap text-fg-muted">{time.format(e.at)}</TableCell>
                  <TableCell>
                    <span className="flex min-w-0 items-center gap-inline-sm">
                      <Method method={e.method} /> <span className="truncate font-mono" title={e.url}>{pathIn(e)}</span>
                    </span>
                  </TableCell>
                  <TableCell>{envName(e.environment)}</TableCell>
                  <TableCell className={TONE_TEXT[toneOf(e.status)]}>
                    {e.status} {e.reason}
                    {e.live ? (
                      <span className="block max-w-panel-sm truncate text-caption-1 text-fg-muted" title={went(e.live, e.status)}>
                        {went(e.live, e.status)}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-end font-mono">{e.live ? fmt.duration(e.live.durationMs) : `${Math.round(e.totalMs)} ms`}</TableCell>
                  <TableCell className="text-end whitespace-nowrap">
                    <IconButton size="small" appearance="subtle" aria-label={t(($) => $.history.open, { what: `${e.method} ${pathIn(e)}` })} onClick={() => open(e, false)}>
                      <Icon icon={Open} />
                    </IconButton>
                    <IconButton size="small" appearance="subtle" aria-label={t(($) => $.history.again, { what: `${e.method} ${pathIn(e)}` })} onClick={() => open(e, true)}>
                      <Icon icon={Send} />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        {entries && entries.length > 0 && shown.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.history.noMatch)}</p> : null}
      </PageRegion>
      <AlertDialog open={clearing} onOpenChange={(o) => !o && !busy && setClearing(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.history.clearTitle)}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.history.clearLine, { name: profile.name })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" loading={busy} onClick={() => void clear()}>
              {t(($) => $.history.clear)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
