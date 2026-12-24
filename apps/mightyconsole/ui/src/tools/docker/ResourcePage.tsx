// The page of an image, a volume or a network (mockup docker-guidelines i-one, v-one, n-one): the
// header with its name, Live, Inspect and the row's ⋯ menu, then the facts and the parts one under
// the other. It reads the list (what uses it, its size) and `docker inspect` together, and both
// again after the events the list follows. A failed refresh keeps what the last good one read;
// removed, here or elsewhere, the page says so with the way back.
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Refusal } from "@/app/access";
import { CopyButton, LinkButton, Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, EmptyPart, LoadingRows } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadingFrame } from "@/components/ui/reading-frame";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ContainerUse } from "@/gen/api";
import { cn } from "@/lib/cn";
import { BoxMultiple, Code } from "@/lib/icons";
import type { LinkEvent, TabPlace, TabProps } from "../types";
import { StateBadge } from "./ContainersTab";
import { edgeTable } from "./detail";
import { Gone, Section, isMissing, useReloadWhenShown } from "../nats/parts";
import { FullText, ReadError, cutCell } from "./parts";
import { containerPlace, projectPlace } from "./places";
import type { RemoveDialogProps } from "./remove-dialogs";
import { type InspectTarget, InspectSheet, RowMenu, useDockerList } from "./resources";

export type Go = (place: TabPlace, event?: LinkEvent) => void;

/** What the page shows of a thing it has read. */
interface View<T> {
  /** The title where it is not the tab's `name`, and the whole text it is short for. */
  title?: { text: string; full: string };
  badges?: ReactNode;
  /** Why it cannot be removed, or `null`. */
  refusal: string | null;
  /** What Remove… asks about. */
  target: T;
  /** Another one under the same name has another: an open Remove… is closed, it asked about the first. */
  identity: string;
  menu?: ReactNode;
  body: ReactNode;
}

export interface ResourcePageProps<D, T> {
  page: TabProps;
  kind: "image" | "volume" | "network";
  /** The title before the first read: the tab's. */
  name: string;
  /** The thing, or `null` when the list no longer has it; `total` is how many the host has, for the tree. */
  load(connId: string): Promise<{ thing: D | null; total: number }>;
  inspect(connId: string): Promise<{ inspect: Record<string, unknown> }>;
  removeGate: Refusal | null;
  RemoveDialog(props: RemoveDialogProps<T>): ReactNode;
  view(data: D, go: Go): View<T>;
}

export function ResourcePage<D, T>({ page, kind, name, load, inspect, removeGate, RemoveDialog, view }: ResourcePageProps<D, T>) {
  const { t } = useTranslation("docker");
  const { tab, profile, connId, client, note, active, useTabActions, openTab, navigate, go: goProp } = page;
  const go: Go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const list = useDockerList({ client, connId, note, active, kind, load, count: (d) => d.total });
  const [inspecting, setInspecting] = useState<InspectTarget | null>(null);
  const [removing, setRemoving] = useState<{ target: T; identity: string } | null>(null);
  // When it was last known to be gone: what was read before that is not shown again.
  const [goneAt, setGoneAt] = useState(0);
  const missing = isMissing(list.error, kind);
  const read = list.at !== null && list.at > goneAt ? (list.data?.thing ?? null) : null;
  const gone = missing || (list.at !== null && read === null && list.error === null);
  useEffect(() => {
    // Not the time now: a read that finds it again may have begun already.
    if (missing) setGoneAt(list.at ?? 0);
  }, [missing, list.at]);
  useReloadWhenShown(gone, active, async () => list.reload());
  useTabActions({ refresh: list.reload });
  const shown = read === null || gone ? null : view(read, go);
  const id = String(tab.params["id"]);
  const title = shown?.title ?? { text: name, full: id };
  if (removing !== null && removing.identity !== shown?.identity) setRemoving(null);
  // A link or an address knows only the ID: the tab takes the name once it is read.
  const known = shown ? title.text : tab.title;
  useEffect(() => {
    if (known !== tab.title) navigate?.({ kind: tab.kind, params: tab.params, title: known }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new title only
  }, [known, tab.title]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const words = {
    image: { kind: t(($) => $.nav.image), back: t(($) => $.images.back), list: t(($) => $.nav.imagesOn, { profile: profile.name }), loading: t(($) => $.images.loadingOne), unreadable: t(($) => $.images.unreadableOne, { name }) },
    volume: { kind: t(($) => $.nav.volume), back: t(($) => $.volumes.back), list: t(($) => $.nav.volumesOn, { profile: profile.name }), loading: t(($) => $.volumes.loadingOne), unreadable: t(($) => $.volumes.unreadableOne, { name }) },
    network: { kind: t(($) => $.nav.network), back: t(($) => $.networks.back), list: t(($) => $.nav.networksOn, { profile: profile.name }), loading: t(($) => $.networks.loadingOne), unreadable: t(($) => $.networks.unreadableOne, { name }) },
  }[kind];
  return (
    <Page>
      <PageHeader
        title={<FullText text={title.full}>{title.text}</FullText>}
        adornment={
          shown ? (
            <>
              <CopyButton value={title.full} what={title.text} />
              {list.events.live && list.error === null ? (
                <Badge appearance="tint" variant="success" className="shrink-0">
                  {t(($) => $.containers.live)}
                </Badge>
              ) : null}
              {shown.badges}
            </>
          ) : null
        }
        subtitle={shown ? `${words.kind} · ${profile.name}` : profile.name}
        actions={
          shown ? (
            <>
              <Button appearance="secondary" onClick={() => setInspecting({ what: kind, name: id, load: () => inspect(connId) })}>
                <Icon icon={Code} /> {t(($) => $.action.inspect)}
              </Button>
              <RowMenu name={title.text} denied={removeGate} refusal={shown.refusal} onRefresh={list.reload} onRemove={() => setRemoving(shown)}>
                {shown.menu}
              </RowMenu>
            </>
          ) : null
        }
      />
      <PageRegion>
        {gone ? <Gone name={title.text} back={words.back} onBack={(e) => go({ kind: `docker.${kind}s`, params: {}, title: words.list }, e)} /> : null}
        {list.error && !gone ? <ReadError error={list.error} title={words.unreadable} host={profile.name} at={shown ? list.at : null} onRetry={list.reload} /> : null}
        {list.data === null && !list.error ? <LoadingRows label={words.loading} /> : null}
        {shown ? (
          <div className="min-h-0 flex-1 overflow-auto px-inset-lg py-inset-md">
            <ReadingFrame className="@container gap-stack-lg">{shown.body}</ReadingFrame>
          </div>
        ) : null}
      </PageRegion>
      <InspectSheet target={inspecting} host={profile.name} note={note} onClose={() => setInspecting(null)} />
      <RemoveDialog
        target={removing?.target ?? null}
        host={profile.name}
        connId={connId}
        client={client}
        note={note}
        onClose={() => setRemoving(null)}
        onDone={(removed) => {
          if (removed) setGoneAt(Date.now());
          list.reload();
        }}
      />
    </Page>
  );
}

/** Two lists of facts side by side, one under the other where the page is narrow. */
export function FactColumns({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("grid grid-cols-1 items-start gap-x-[calc(2*var(--by-space-inline-xl))] @3xl:grid-cols-2", className)}>{children}</div>;
}

/** The Compose project that made it, a link to its page. */
export function ProjectFact({ project, go }: { project: string | undefined; go: Go }) {
  if (project === undefined) return <>—</>;
  return (
    <FullText text={project} link>
      <LinkButton place={projectPlace(project)} onOpen={(e) => go(projectPlace(project), e)}>
        {project}
      </LinkButton>
    </FullText>
  );
}

/** "Unused", for a thing no container uses. */
export function UnusedBadge() {
  const { t } = useTranslation("docker");
  return (
    <Badge appearance="tint" variant="neutral" className="shrink-0">
      {t(($) => $.filter.unused)}
    </Badge>
  );
}

/** The containers that use it, running ones first; `columns` adds a network's addresses. */
export function Users({ list, empty, go, columns = [] }: { list: readonly ContainerUse[]; empty: string; go: Go; columns?: readonly { head: string; width: string; cell(name: string): string }[] }) {
  const { t } = useTranslation("docker");
  return (
    <Section title={t(($) => $.column.usedBy)} note={list.length > 0 ? String(list.length) : undefined}>
      {list.length === 0 ? (
        <EmptyPart icon={BoxMultiple} title={empty} className="px-[var(--by-border-width-0)]" />
      ) : (
        // shortcut: every row is in the page, use ListBody when one thing has thousands of containers.
        <Table aria-label={t(($) => $.column.usedBy)} size="small" className={edgeTable} tableClassName="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead>{t(($) => $.nav.container)}</TableHead>
              <TableHead className="w-1/5">{t(($) => $.column.state)}</TableHead>
              {columns.map((c) => (
                <TableHead key={c.head} className={c.width}>
                  {c.head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((u) => (
              <TableRow key={u.name}>
                <TableCell className={cutCell}>
                  <FullText text={u.name} link>
                    <LinkButton place={containerPlace(u.name)} onOpen={(e) => go(containerPlace(u.name), e)}>
                      {u.name}
                    </LinkButton>
                  </FullText>
                </TableCell>
                <TableCell>
                  <StateBadge row={u} className="px-[var(--by-border-width-0)] text-body-1" />
                </TableCell>
                {columns.map((c) => {
                  const text = c.cell(u.name);
                  return (
                    <TableCell key={c.head} className={cn(cutCell, text === "" ? "text-fg-muted" : "font-mono text-code")}>
                      {text === "" ? "—" : <FullText text={text} />}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
