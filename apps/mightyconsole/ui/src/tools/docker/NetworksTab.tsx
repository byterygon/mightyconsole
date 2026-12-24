// `docker.networks {}` (Mightyconsole spec §10.4 "Networks", TSK-81 mockup frame docker-volumes,
// "the same table"): the host's networks with driver, scope, subnets and gateways, and the
// containers attached; chips All and Unused, a filter by name, driver or subnet. `bridge`, `host`
// and `none` cannot be removed, nor a network a running container is attached to (Docker refuses);
// the reason is in Remove's tooltip. Removing asks once (§10.5) and names the stopped containers
// that will not start without it. Live through `docker.events`.
import { useContext, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleButton } from "@/components/ui/toggle-button";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { NoticeContext, Page, PageBar, PageFooter, PageHeader, PageRegion, chipClass } from "@/app/page";
import { DisconnectedState, EmptyPart, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { i18n } from "@/i18n/i18n";
import type { NetworkRow } from "@/gen/api";
import { ArrowClockwise, Globe } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { LinkEvent, TabProps } from "../types";
import { type InspectTarget, InspectSheet, RowMenu, UsedBy, allNames, namesText, runningUsers, useDockerList } from "./resources";
import { useGateFor } from "@/app/access-ui";
import { fmt, verbDone } from "./format";
import { FailureAlert, FullText, ListBody, Matched, ReadError, cutCell, listTable, listWidths, useDockerAction } from "./parts";
import { containerPlace } from "./places";

const WIDTH = listWidths({ driverScope: [170, 210], subnet: [206, 340], usedBy: [276, 480], actions: [52, 52] });

type NetworkFilter = "all" | "unused";

export function matchesNetwork(row: NetworkRow, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (q === "") return true;
  return [row.name, row.driver, row.id, ...row.subnets.map((s) => s.subnet)].some((s) => s.toLowerCase().includes(q));
}

/** Why a network cannot be removed, or `null`. */
export function networkRefusal(row: NetworkRow): string | null {
  if (row.builtIn) return i18n.t(($) => $.networks.builtIn, { ns: "docker", name: row.name });
  const running = runningUsers(row.usedBy);
  if (running.length > 0) return i18n.t(($) => $.networks.attached, { ns: "docker", count: running.length, names: allNames(running) });
  return null;
}

/** The first subnet, then "+n more" that takes the focus and lists every one; the gateways are in the tooltips. */
function Subnets({ list }: { list: NetworkRow["subnets"] }) {
  const { t } = useTranslation("docker");
  const [first, ...rest] = list;
  if (!first) return <>—</>;
  const full = (s: NetworkRow["subnets"][number]) => (s.gateway ? `${s.subnet} · ${s.gateway}` : s.subnet);
  return (
    <span className="flex min-w-0 items-center gap-inline-md">
      <FullText text={full(first)}>{first.subnet}</FullText>
      {rest.length > 0 ? (
        <FullText text={list.map(full).join("\n")} className="shrink-0 font-sans text-body-1">
          {t(($) => $.resources.more, { n: rest.length })}
        </FullText>
      ) : null}
    </span>
  );
}

export function NetworksTab({ tab, navigate, profile, connId, client, useTabActions, note, openTab, go: goProp, active }: TabProps) {
  const { t } = useTranslation("docker");
  const sort = useTableSort<NetworkRow>({ tab, navigate }, "networks", {
    name: (n) => n.name,
    driverScope: (n) => `${n.driver} ${n.scope}`,
    subnet: (n) => n.subnets[0]?.subnet,
    usedBy: (n) => n.usedBy.length,
  });
  const removeGate = useGateFor("docker.networks.remove", t(($) => $.refusal.removeNetwork), profile);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const notify = useContext(NoticeContext);
  const list = useDockerList({ client, connId, note, active, kind: "network", load: (id) => client.docker.networks.list({ connId: id }), count: (rows) => rows.length });
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<NetworkFilter>("all");
  const [inspect, setInspect] = useState<InspectTarget | null>(null);
  const [confirm, setConfirm] = useState<NetworkRow | null>(null);
  const removing = useDockerAction(note);
  const busy = removing.busy !== null;
  useTabActions({ refresh: list.reload });

  // The predefined networks first, then by name.
  const networks = useMemo(() => [...(list.data ?? [])].sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name)), [list.data]);
  const unused = networks.filter((n) => n.usedBy.length === 0 && !n.builtIn);
  const shown = sort.rows((filter === "unused" ? unused : networks).filter((n) => matchesNetwork(n, search)));

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const openContainer = (name: string, event?: LinkEvent) => go(containerPlace(name), event);

  const close = () => {
    removing.clear();
    setConfirm(null);
  };
  const remove = async (row: NetworkRow) => {
    const out = await removing.run("remove", [{ id: row.id, name: row.name }], () => client.docker.networks.remove({ connId, ids: [row.id] }));
    if (out && out.failed.length === 0) {
      notify({ title: verbDone("remove", row.name), type: "success" });
      setConfirm(null);
    }
    list.reload();
  };

  const stopped = confirm ? confirm.usedBy.filter((u) => u.state !== "running") : [];
  const filtered = search.trim() !== "" || filter !== "all";
  const clearFilters = () => {
    setSearch("");
    setFilter("all");
  };
  const unread = list.data === null && list.error !== null;
  return (
    <Page>
      <PageHeader
        title={t(($) => $.nav.networks)}
        adornment={
          list.events.live && list.error === null ? (
            <Badge appearance="tint" variant="success">
              {t(($) => $.containers.live)}
            </Badge>
          ) : null
        }
        subtitle={[profile.name, list.data ? t(($) => $.count.network, { count: networks.length }) : null, list.data ? t(($) => $.count.unused, { n: unused.length }) : null].filter(Boolean).join(" · ")}
        actions={
          <Button appearance="subtle" onClick={list.reload} loading={list.loading && list.data !== null}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
          </Button>
        }
      />
      {unread ? null : (
        <PageBar aria-label={t(($) => $.images.filters)}>
          <SearchInput aria-label={t(($) => $.networks.filterLabel)} value={search} onValueChange={setSearch} placeholder={t(($) => $.networks.filterPlaceholder)} className="w-panel-sm" />
          <span className="flex items-center gap-inline-xs">
            {(
              [
                ["all", t(($) => $.filter.all), networks.length],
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
        {list.error ? <ReadError error={list.error} title={t(($) => $.networks.unreadable)} host={profile.name} at={list.at} onRetry={list.reload} /> : null}
        {list.data === null && list.loading ? <LoadingRows label={t(($) => $.networks.loading)} /> : null}
        {list.data !== null && shown.length === 0 && !list.error ? (
          networks.length === 0 ? (
            <EmptyPart icon={Globe} title={t(($) => $.networks.none)} className="px-inset-lg" />
          ) : (
            <NoMatch title={search.trim() ? t(($) => $.networks.noMatchFor, { filter: search.trim() }) : t(($) => $.networks.noMatch)} onClear={clearFilters} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.nav.networks)} size="small" {...listTable} {...columnWidths("docker.networks")}>
            <TableHeader>
              <TableRow>
                <TableHead {...WIDTH.name} {...sort.head("name")}>{t(($) => $.column.name)}</TableHead>
                <TableHead {...WIDTH.driverScope} {...sort.head("driverScope")}>{t(($) => $.column.driverScope)}</TableHead>
                <TableHead {...WIDTH.subnet} {...sort.head("subnet")}>{t(($) => $.column.subnet)}</TableHead>
                <TableHead {...WIDTH.usedBy} {...sort.head("usedBy")}>{t(($) => $.column.usedBy)}</TableHead>
                <TableHead align="end" {...WIDTH.actions} className="overflow-visible" resizable={false}>
                  <span className="sr-only">{t(($) => $.column.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <ListBody
              rows={shown}
              render={(row) => (
                <TableRow key={row.id}>
                  <TableCell className={cutCell}>
                    <span className="flex min-w-0 items-center gap-inline-sm">
                      <FullText text={row.name} className="font-mono text-code" />
                      {row.builtIn ? (
                        <Badge size="sm" variant="neutral" className="shrink-0">
                          {t(($) => $.networks.predefined)}
                        </Badge>
                      ) : null}
                      {row.internal ? (
                        <Badge size="sm" variant="info" className="shrink-0">
                          {t(($) => $.networks.internal)}
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-fg-muted">
                    <FullText text={`${row.driver} · ${row.scope}`} />
                  </TableCell>
                  <TableCell className={cn(cutCell, "font-mono text-code text-fg-muted")}>
                    <Subnets list={row.subnets} />
                  </TableCell>
                  <TableCell className={cutCell}>
                    <UsedBy list={row.usedBy} onOpen={openContainer} />
                  </TableCell>
                  <TableCell align="end" className="overflow-visible ps-[var(--by-border-width-0)]">
                    <RowMenu name={row.name} denied={removeGate} refusal={networkRefusal(row)} onInspect={() => setInspect({ what: "network", name: row.name, load: () => client.docker.networks.inspect({ connId, id: row.id }) })} onRemove={() => setConfirm(row)} />
                  </TableCell>
                </TableRow>
              )}
            />
          </Table>
        ) : null}
        {filtered && !unread ? (
          <PageFooter>
            <Matched>{t(($) => $.networks.matched, { n: shown.length, all: networks.length })}</Matched>
          </PageFooter>
        ) : null}
      </PageRegion>
      <InspectSheet target={inspect} host={profile.name} note={note} onClose={() => setInspect(null)} />
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && !busy && close()}>
        <AlertDialogContent>
          {confirm ? (
            <AlertDialogHeader>
              <AlertDialogTitle>
                <Trans t={t} i18nKey={($) => $.networks.removeTitle} values={{ name: confirm.name }} components={{ code: <span className="font-mono" /> }} />
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirm.subnets[0] ? t(($) => $.networks.textSubnets, { driver: confirm.driver, host: profile.name, subnets: confirm.subnets.map((s) => s.subnet).join(", ") }) : t(($) => $.networks.text, { driver: confirm.driver, host: profile.name })}{" "}
                {stopped.length > 0 ? t(($) => $.networks.stoppedAttached, { count: stopped.length, names: namesText(stopped) }) : t(($) => $.networks.noneAttached)}
              </AlertDialogDescription>
            </AlertDialogHeader>
          ) : null}
          <FailureAlert failure={removing.failure} onClose={removing.clear} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            {confirm ? (
              <AlertDialogAction appearance="danger" loading={busy} onClick={() => void remove(confirm)}>
                {t(($) => $.networks.removeButton)}
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
