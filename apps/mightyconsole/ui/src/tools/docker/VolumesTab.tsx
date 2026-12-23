// `docker.volumes {}` (Mightyconsole spec §10.4 "Volumes", TSK-81 mockup frame docker-volumes):
// the host's volumes with driver, mountpoint, size (from `/system/df`; when Docker cannot say, the
// footer says why) and the containers that mount them; chips All and Unused, a filter by name or
// label. Remove is off while any container, running or stopped, uses the volume, with which ones
// in its tooltip; removing asks for the volume's name typed (§10.5) because the data cannot come
// back. Live through `docker.events`.
import { useContext, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleButton } from "@/components/ui/toggle-button";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { NoticeContext, Page, PageBar, PageFooter, PageHeader, PageRegion, chipClass, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { i18n } from "@/i18n/i18n";
import type { VolumeRow } from "@/gen/api";
import { ArrowClockwise, HardDrive } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { LinkEvent, TabProps } from "../types";
import { formatBytes } from "./format";
import { type InspectTarget, InspectSheet, RowActions, UsedBy, namesText, removeOutcome, useDockerList } from "./resources";
import { useGateFor } from "@/app/access-ui";
import { containerPlace } from "./places";

type VolumeFilter = "all" | "unused";

export function matchesVolume(row: VolumeRow, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (q === "") return true;
  return row.name.toLowerCase().includes(q) || Object.entries(row.labels).some(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q));
}

/** Why a volume cannot be removed, or `null`. */
export function volumeRefusal(row: VolumeRow): string | null {
  return row.usedBy.length > 0 ? i18n.t(($) => $.volumes.inUse, { ns: "docker", names: namesText(row.usedBy) }) : null;
}

export function VolumesTab({ tab, navigate, profile, connId, client, useTabActions, note, openTab, go: goProp, active }: TabProps) {
  const { t } = useTranslation("docker");
  const sort = useTableSort<VolumeRow>({ tab, navigate }, "volumes", {
    name: (v) => v.name,
    driver: (v) => v.driver,
    mountpoint: (v) => v.mountpoint,
    size: (v) => v.size,
    usedBy: (v) => v.usedBy.length,
  });
  const removeGate = useGateFor("docker.volumes.remove", t(($) => $.refusal.removeVolume), profile);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const notify = useContext(NoticeContext);
  const list = useDockerList({ client, connId, note, active, kind: "volume", load: (id) => client.docker.volumes.list({ connId: id }), count: (out) => out.volumes.length });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<VolumeFilter>("all");
  const [inspect, setInspect] = useState<InspectTarget | null>(null);
  const [confirm, setConfirm] = useState<VolumeRow | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useTabActions({ refresh: list.reload });

  const volumes = useMemo(() => [...(list.data?.volumes ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [list.data]);
  const unused = volumes.filter((v) => v.usedBy.length === 0);
  const shown = sort.rows((filter === "unused" ? unused : volumes).filter((v) => matchesVolume(v, search)));
  const sized = volumes.filter((v) => v.size !== undefined);
  const total = sized.reduce((n, v) => n + (v.size ?? 0), 0);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const openContainer = (name: string, event?: LinkEvent) => go(containerPlace(name), event);

  const remove = async (row: VolumeRow) => {
    setBusy(true);
    try {
      const [result] = await client.docker.volumes.remove({ connId, names: [row.name] });
      notify(result?.error !== undefined ? removeOutcome("volume", [], [{ name: row.name, error: result.error }]) : removeOutcome("volume", [row.name], []));
      setConfirm(null);
    } catch (e) {
      const d = note(e);
      notify({ title: d.title, ...(d.description ? { description: d.description } : {}), type: "warning" });
    } finally {
      setBusy(false);
      list.reload();
    }
  };

  const clearFilters = () => {
    setSearch("");
    setFilter("all");
  };
  return (
    <Page>
      <PageHeader
        title={t(($) => $.nav.volumes)}
        adornment={
          list.events.live ? (
            <Badge appearance="tint" variant="success">
              {t(($) => $.containers.live)}
            </Badge>
          ) : null
        }
        subtitle={[profile.name, list.data ? t(($) => $.count.volume, { count: volumes.length }) : null, sized.length > 0 ? formatBytes(total) : null, list.data ? t(($) => $.count.unused, { n: unused.length }) : null].filter(Boolean).join(" · ")}
        actions={
          <Button appearance="subtle" onClick={list.reload} loading={list.loading && list.data !== null}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
          </Button>
        }
      />
      <PageBar aria-label={t(($) => $.images.filters)}>
        <SearchInput aria-label={t(($) => $.volumes.filterLabel)} value={search} onValueChange={setSearch} placeholder={t(($) => $.volumes.filterPlaceholder)} className="w-panel-sm" />
        <span className="flex items-center gap-inline-xs">
          {(
            [
              ["all", t(($) => $.filter.all), volumes.length],
              ["unused", t(($) => $.filter.unused), unused.length],
            ] as const
          ).map(([id, label, n]) => (
            <ToggleButton key={id} size="small" appearance="outline" pressed={filter === id} onPressedChange={(p) => p && setFilter(id)} className={chipClass}>
              {label} <span className="tabular-nums">{n}</span>
            </ToggleButton>
          ))}
        </span>
      </PageBar>
      <PageRegion>
        {list.error ? (
          <div className="px-inset-lg pt-stack-md">
            <ErrorState error={list.error} onRetry={list.reload} />
          </div>
        ) : null}
        {list.data === null && list.loading ? <LoadingRows label={t(($) => $.volumes.loading)} /> : null}
        {list.data !== null && shown.length === 0 && !list.error ? (
          volumes.length === 0 ? (
            <EmptyPart icon={HardDrive} title={t(($) => $.volumes.none)} className="px-inset-lg" />
          ) : (
            <NoMatch title={search.trim() ? t(($) => $.volumes.noMatchFor, { filter: search.trim() }) : t(($) => $.volumes.noMatch)} onClear={clearFilters} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.nav.volumes)} size="small" className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("docker.volumes")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("name")}>{t(($) => $.column.name)}</TableHead>
                <TableHead {...sort.head("driver")}>{t(($) => $.column.driver)}</TableHead>
                <TableHead {...sort.head("mountpoint")}>{t(($) => $.column.mountpoint)}</TableHead>
                <TableHead align="end" {...sort.head("size")}>{t(($) => $.column.size)}</TableHead>
                <TableHead {...sort.head("usedBy")}>{t(($) => $.column.usedBy)}</TableHead>
                <TableHead align="end" resizable={false}>
                  <span className="sr-only">{t(($) => $.column.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((row) => (
                <TableRow key={row.name}>
                  <TableCell className="max-w-panel-xs truncate font-mono text-code" title={row.name}>
                    {row.name}
                  </TableCell>
                  <TableCell className="text-fg-muted">{row.driver}</TableCell>
                  <TableCell className="max-w-panel-xs truncate font-mono text-code text-fg-muted" title={row.mountpoint}>
                    {row.mountpoint}
                  </TableCell>
                  <TableCell align="end" className="whitespace-nowrap tabular-nums">
                    {row.size === undefined ? <span className="text-fg-muted">—</span> : formatBytes(row.size)}
                  </TableCell>
                  <TableCell className="max-w-panel-sm overflow-hidden">
                    <UsedBy list={row.usedBy} onOpen={openContainer} />
                  </TableCell>
                  <TableCell align="end">
                    <RowActions
                      denied={removeGate}
                      name={row.name}
                      refusal={volumeRefusal(row)}
                      onInspect={() => setInspect({ what: "volume", name: row.name, load: () => client.docker.volumes.inspect({ connId, name: row.name }) })}
                      onRemove={() => {
                        setTyped("");
                        setConfirm(row);
                      }}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        <PageFooter>
          <span>{t(($) => $.volumes.footer)}</span>
          <span className="flex-1" />
          <span>{list.data?.sizeError ? t(($) => $.volumes.noSizes, { error: list.data.sizeError }) : t(($) => $.volumes.sizeFrom)}</span>
        </PageFooter>
      </PageRegion>
      <InspectSheet target={inspect} host={profile.name} note={note} onClose={() => setInspect(null)} />
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && !busy && setConfirm(null)}>
        <AlertDialogContent>
          {confirm ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <Trans t={t} i18nKey={($) => $.volumes.removeTitle} values={{ name: confirm.name }} components={{ code: <span className="font-mono" /> }} />
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {confirm.size ? t(($) => $.volumes.textSize, { size: formatBytes(confirm.size), host: profile.name }) : t(($) => $.volumes.text, { host: profile.name })}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogBody>
                <Field>
                  <FieldLabel>
                    <Trans t={t} i18nKey={($) => $.volumes.type} values={{ name: confirm.name }} components={{ code: <span className="font-mono" /> }} />
                  </FieldLabel>
                  <Input
                    value={typed}
                    onValueChange={setTyped}
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && typed === confirm.name && !busy) void remove(confirm);
                    }}
                  />
                </Field>
              </AlertDialogBody>
            </>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            {confirm ? (
              <AlertDialogAction appearance="danger" disabled={typed !== confirm.name} loading={busy} onClick={() => void remove(confirm)}>
                {t(($) => $.volumes.removeButton)}
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
