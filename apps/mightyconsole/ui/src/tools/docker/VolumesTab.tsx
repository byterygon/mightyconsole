// `docker.volumes {}` (Mightyconsole spec §10.4 "Volumes", TSK-81 mockup frame docker-volumes):
// the host's volumes with driver, size (from `/system/df`; when Docker cannot say, the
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
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleButton } from "@/components/ui/toggle-button";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { NoticeContext, Page, PageBar, PageFooter, PageHeader, PageRegion, chipClass } from "@/app/page";
import { DisconnectedState, EmptyPart, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { i18n } from "@/i18n/i18n";
import type { VolumeRow } from "@/gen/api";
import { ArrowClockwise, HardDrive } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { LinkEvent, TabProps } from "../types";
import { fmt, formatBytes, verbDone } from "./format";
import { type InspectTarget, InspectSheet, RowMenu, UsedBy, allNames, useDockerList } from "./resources";
import { useGateFor } from "@/app/access-ui";
import { FailureAlert, FullText, ListBody, Matched, ReadError, cutCell, listTable, listWidths, useDockerAction } from "./parts";
import { containerPlace } from "./places";

const WIDTH = listWidths({ driver: [110, 160], size: [122, 130], usedBy: [340, 520], actions: [52, 52] });

type VolumeFilter = "all" | "unused";

export function matchesVolume(row: VolumeRow, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (q === "") return true;
  return row.name.toLowerCase().includes(q) || Object.entries(row.labels).some(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q));
}

/** Why a volume cannot be removed, or `null`. */
export function volumeRefusal(row: VolumeRow): string | null {
  return row.usedBy.length > 0 ? i18n.t(($) => $.volumes.inUse, { ns: "docker", names: allNames(row.usedBy) }) : null;
}

export function VolumesTab({ tab, navigate, profile, connId, client, useTabActions, note, openTab, go: goProp, active }: TabProps) {
  const { t } = useTranslation("docker");
  const sort = useTableSort<VolumeRow>({ tab, navigate }, "volumes", {
    name: (v) => v.name,
    driver: (v) => v.driver,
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
  const removing = useDockerAction(note);
  const busy = removing.busy !== null;
  useTabActions({ refresh: list.reload });

  const volumes = useMemo(() => [...(list.data?.volumes ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [list.data]);
  const unused = volumes.filter((v) => v.usedBy.length === 0);
  const shown = sort.rows((filter === "unused" ? unused : volumes).filter((v) => matchesVolume(v, search)));
  const sized = volumes.filter((v) => v.size !== undefined);
  const total = sized.reduce((n, v) => n + (v.size ?? 0), 0);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const openContainer = (name: string, event?: LinkEvent) => go(containerPlace(name), event);

  const close = () => {
    removing.clear();
    setConfirm(null);
  };
  const remove = async (row: VolumeRow) => {
    const out = await removing.run("remove", [{ id: row.name, name: row.name }], () => client.docker.volumes.remove({ connId, names: [row.name] }));
    if (out && out.failed.length === 0) {
      notify({ title: verbDone("remove", row.name), type: "success" });
      setConfirm(null);
    }
    list.reload();
  };

  const filtered = search.trim() !== "" || filter !== "all";
  const clearFilters = () => {
    setSearch("");
    setFilter("all");
  };
  const unread = list.data === null && list.error !== null;
  return (
    <Page>
      <PageHeader
        title={t(($) => $.nav.volumes)}
        adornment={
          list.events.live && list.error === null ? (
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
      {unread ? null : (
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
                {label} <span className="tabular-nums">{fmt().count(n)}</span>
              </ToggleButton>
            ))}
          </span>
        </PageBar>
      )}
      <PageRegion>
        {list.error ? <ReadError error={list.error} title={t(($) => $.volumes.unreadable)} host={profile.name} at={list.at} onRetry={list.reload} /> : null}
        {list.data === null && list.loading ? <LoadingRows label={t(($) => $.volumes.loading)} /> : null}
        {list.data !== null && shown.length === 0 && !list.error ? (
          volumes.length === 0 ? (
            <EmptyPart icon={HardDrive} title={t(($) => $.volumes.none)} className="px-inset-lg" />
          ) : (
            <NoMatch title={search.trim() ? t(($) => $.volumes.noMatchFor, { filter: search.trim() }) : t(($) => $.volumes.noMatch)} onClear={clearFilters} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.nav.volumes)} size="small" {...listTable} {...columnWidths("docker.volumes.v2")}>
            <TableHeader>
              <TableRow>
                <TableHead {...WIDTH.name} {...sort.head("name")}>{t(($) => $.column.name)}</TableHead>
                <TableHead {...WIDTH.driver} {...sort.head("driver")}>{t(($) => $.column.driver)}</TableHead>
                <TableHead align="end" {...WIDTH.size} {...sort.head("size")}>{t(($) => $.column.size)}</TableHead>
                <TableHead {...WIDTH.usedBy} {...sort.head("usedBy")}>{t(($) => $.column.usedBy)}</TableHead>
                <TableHead align="end" {...WIDTH.actions} className="overflow-visible" resizable={false}>
                  <span className="sr-only">{t(($) => $.column.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <ListBody
              rows={shown}
              render={(row) => (
                <TableRow key={row.name}>
                  <TableCell className={cn(cutCell, "font-mono text-code")}>
                    <FullText text={row.name} />
                  </TableCell>
                  <TableCell className="text-fg-muted">
                    <FullText text={row.driver} />
                  </TableCell>
                  <TableCell align="end" className="whitespace-nowrap tabular-nums">
                    {row.size === undefined ? <span className="text-fg-muted">—</span> : formatBytes(row.size)}
                  </TableCell>
                  <TableCell className={cutCell}>
                    <UsedBy list={row.usedBy} onOpen={openContainer} />
                  </TableCell>
                  <TableCell align="end" className="overflow-visible ps-[var(--by-border-width-0)]">
                    <RowMenu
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
              )}
            />
          </Table>
        ) : null}
        {list.data?.sizeError || (filtered && !unread) ? (
          <PageFooter>
            {list.data?.sizeError ? <span>{t(($) => $.volumes.noSizes, { error: list.data.sizeError })}</span> : null}
            {filtered ? <Matched>{t(($) => $.volumes.matched, { n: shown.length, all: volumes.length })}</Matched> : null}
          </PageFooter>
        ) : null}
      </PageRegion>
      <InspectSheet target={inspect} host={profile.name} note={note} onClose={() => setInspect(null)} />
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && !busy && close()}>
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
          <FailureAlert failure={removing.failure} onClose={removing.clear} />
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
