// `docker.images {}` (Mightyconsole spec §10.4 "Images", TSK-81 mockup frame docker-images): the
// host's images, a row per tag as `docker images` shows them (an image pulled by digest only shows
// its digest; a dangling one `<none>`, behind a toggle), with the short id and Copy, the size, when
// it was made and the containers that use it; "Only unused" keeps the others. A row's menu has
// Inspect, Copy ID, Copy the `docker pull` name and Remove…, which is off while a running
// container uses the image (Docker refuses even with Force) and says what to do. Removing a tag
// of an image with other tags only takes the tag off; Force removes an image stopped containers
// use. Live through `docker.events`. Pull, build and prune are later (DOC-20).
import { useContext, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { SearchInput } from "@/components/ui/search-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { CopyButton, NoticeContext, Page, PageBar, PageFooter, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { i18n } from "@/i18n/i18n";
import type { ImageRow } from "@/gen/api";
import { ArrowClockwise, Code, Copy, Delete, Image, MoreHorizontal } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { LinkEvent, TabProps } from "../types";
import { formatBytes, formatCreated, shortId, verbDone } from "./format";
import { type InspectTarget, InspectSheet, UsedBy, namesText, removeOutcome, runningUsers, useDockerList } from "./resources";
import { deniedItem, useGateFor } from "@/app/access-ui";
import { containerPlace } from "./places";

/** One row of the table: an image under one of its names. */
export interface ImageLine {
  key: string;
  image: ImageRow;
  /** `ghcr.io/acme/shop-api`, `<none>`. */
  repository: string;
  /** `2.4.1`, `<none>`. */
  tag: string;
  /** What Inspect and Remove name: the tag, else the image id. */
  ref: string;
  /** What `docker pull` takes, when the image has a name. */
  pull?: string;
}

/** `registry.lan:5000/shop/api:1.4` as repository and tag (the port's colon is not the tag's). */
export function splitTag(ref: string): { repository: string; tag: string } {
  const slash = ref.lastIndexOf("/");
  const colon = ref.lastIndexOf(":");
  return colon > slash ? { repository: ref.slice(0, colon), tag: ref.slice(colon + 1) } : { repository: ref, tag: "latest" };
}

/** The table's rows: a row per tag, else one per digest name, else one `<none>` row; sorted by name, nameless last. */
export function imageLines(images: readonly ImageRow[]): ImageLine[] {
  const lines: ImageLine[] = [];
  for (const image of images) {
    if (image.repoTags.length > 0) {
      for (const tag of image.repoTags) lines.push({ key: `${image.id}|${tag}`, image, ...splitTag(tag), ref: tag, pull: tag });
    } else if (image.repoDigests.length > 0) {
      const digest = image.repoDigests[0]!;
      lines.push({ key: `${image.id}|${digest}`, image, repository: digest.slice(0, digest.indexOf("@")), tag: "<none>", ref: image.id, pull: digest });
    } else {
      lines.push({ key: image.id, image, repository: "<none>", tag: "<none>", ref: image.id });
    }
  }
  const nameless = (l: ImageLine) => (l.repository === "<none>" ? 1 : 0);
  return lines.sort((a, b) => nameless(a) - nameless(b) || a.repository.localeCompare(b.repository) || a.tag.localeCompare(b.tag) || a.image.id.localeCompare(b.image.id));
}

export function matchesImage(line: ImageLine, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (q === "") return true;
  return [line.repository, line.tag, line.image.id.replace(/^sha256:/, "")].some((s) => s.toLowerCase().includes(q));
}

export function ImagesTab({ tab, navigate, profile, connId, client, useTabActions, note, openTab, go: goProp, active }: TabProps) {
  const { t } = useTranslation("docker");
  const sort = useTableSort<ImageLine>({ tab, navigate }, "images", {
    repository: (l) => (l.repository === "<none>" ? null : l.repository),
    tag: (l) => (l.tag === "<none>" ? null : l.tag),
    id: (l) => l.image.id,
    size: (l) => l.image.size,
    created: (l) => l.image.created,
    usedBy: (l) => l.image.usedBy.length,
  });
  const removeGate = useGateFor("docker.images.remove", t(($) => $.refusal.removeImage), profile);
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const notify = useContext(NoticeContext);
  const list = useDockerList({ client, connId, note, active, kind: "image", load: (id) => client.docker.images.list({ connId: id }), count: (rows) => rows.length });
  const [search, setSearch] = useState("");
  const [showDangling, setShowDangling] = useState(false);
  const [onlyUnused, setOnlyUnused] = useState(false);
  const [inspect, setInspect] = useState<InspectTarget | null>(null);
  const [confirm, setConfirm] = useState<ImageLine | null>(null);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  useTabActions({ refresh: list.reload });

  const images = useMemo(() => list.data ?? [], [list.data]);
  const lines = useMemo(() => imageLines(images), [images]);
  const dangling = images.filter((i) => i.dangling);
  const shown = sort.rows(lines.filter((l) => (showDangling || !l.image.dangling) && (!onlyUnused || l.image.usedBy.length === 0) && matchesImage(l, search)));

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const openContainer = (name: string, event?: LinkEvent) => go(containerPlace(name), event);
  const total = images.reduce((n, i) => n + i.size, 0);

  const remove = async (line: ImageLine) => {
    setBusy(true);
    try {
      const [result] = await client.docker.images.remove({ connId, ids: [line.ref], force });
      if (result?.error !== undefined) {
        notify(removeOutcome("image", [], [{ name: line.ref === line.image.id ? shortId(line.ref) : line.ref, error: result.error }]));
      } else {
        const name = line.ref === line.image.id ? shortId(line.ref) : line.ref;
        const deleted = result?.deleted.length ?? 0;
        notify({ title: verbDone("remove", name), description: deleted > 0 ? t(($) => $.images.deleted, { count: deleted }) : t(($) => $.images.onlyTag), type: "success" });
      }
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
    setOnlyUnused(false);
  };
  const filtered = search.trim() !== "" || onlyUnused;
  return (
    <Page>
      <PageHeader
        title={t(($) => $.nav.images)}
        adornment={
          list.events.live ? (
            <Badge appearance="tint" variant="success">
              {t(($) => $.containers.live)}
            </Badge>
          ) : null
        }
        subtitle={[
          profile.name,
          list.data ? t(($) => $.count.image, { count: images.length }) : null,
          list.data ? formatBytes(total) : null,
          dangling.length > 0 ? (showDangling ? t(($) => $.images.dangling, { n: dangling.length, size: formatBytes(dangling.reduce((n, i) => n + i.size, 0)) }) : t(($) => $.images.danglingHidden, { n: dangling.length, size: formatBytes(dangling.reduce((n, i) => n + i.size, 0)) })) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <Button appearance="subtle" onClick={list.reload} loading={list.loading && list.data !== null}>
            <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh)}
          </Button>
        }
      />
      <PageBar aria-label={t(($) => $.images.filters)}>
        <SearchInput aria-label={t(($) => $.images.filterLabel)} value={search} onValueChange={setSearch} placeholder={t(($) => $.images.filterPlaceholder)} className="w-panel-sm" />
        <label className="flex items-center gap-inline-sm whitespace-nowrap text-body-1 text-fg">
          <Checkbox checked={showDangling} onCheckedChange={(c) => setShowDangling(c === true)} /> {t(($) => $.images.showDangling, { n: dangling.length })}
        </label>
        <label className="flex items-center gap-inline-sm whitespace-nowrap text-body-1 text-fg">
          <Checkbox checked={onlyUnused} onCheckedChange={(c) => setOnlyUnused(c === true)} /> {t(($) => $.images.onlyUnused)}
        </label>
      </PageBar>
      <PageRegion>
        {list.error ? (
          <div className="px-inset-lg pt-stack-md">
            <ErrorState error={list.error} onRetry={list.reload} />
          </div>
        ) : null}
        {list.data === null && list.loading ? <LoadingRows label={t(($) => $.images.loading)} /> : null}
        {list.data !== null && shown.length === 0 && !list.error ? (
          filtered ? (
            <NoMatch title={search.trim() ? t(($) => $.images.noMatchFor, { filter: search.trim() }) : t(($) => $.images.noMatch)} onClear={clearFilters} className="px-inset-lg" />
          ) : (
            <EmptyPart icon={Image} title={images.length === 0 ? t(($) => $.images.none) : t(($) => $.images.noMatch)} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? (
          <Table aria-label={t(($) => $.nav.images)} size="small" className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("docker.images")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("repository")}>{t(($) => $.column.repository)}</TableHead>
                <TableHead {...sort.head("tag")}>{t(($) => $.column.tag)}</TableHead>
                <TableHead {...sort.head("id")}>{t(($) => $.column.id)}</TableHead>
                <TableHead align="end" {...sort.head("size")}>{t(($) => $.column.size)}</TableHead>
                <TableHead {...sort.head("created")}>{t(($) => $.column.created)}</TableHead>
                <TableHead {...sort.head("usedBy")}>{t(($) => $.column.usedBy)}</TableHead>
                <TableHead align="end" resizable={false}>
                  <span className="sr-only">{t(($) => $.column.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((line) => {
                const running = runningUsers(line.image.usedBy);
                const label = line.repository === "<none>" ? shortId(line.image.id) : `${line.repository}:${line.tag}`;
                return (
                  <TableRow key={line.key}>
                    <TableCell className={cn("max-w-panel-xs truncate font-mono text-code", line.repository === "<none>" && "text-fg-muted")} title={line.repository}>
                      {line.repository}
                    </TableCell>
                    <TableCell className={cn("font-mono text-code", line.tag === "<none>" && "text-fg-muted")}>{line.tag}</TableCell>
                    <TableCell>
                      <span className="flex items-center gap-inline-xs font-mono text-code text-fg-muted" title={line.image.id}>
                        {shortId(line.image.id)}
                        <CopyButton value={line.image.id} what={t(($) => $.images.imageId)} />
                      </span>
                    </TableCell>
                    <TableCell align="end" className="whitespace-nowrap tabular-nums">
                      {formatBytes(line.image.size)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-fg-muted">{formatCreated(line.image.created)}</TableCell>
                    <TableCell className="max-w-panel-sm overflow-hidden">
                      <UsedBy list={line.image.usedBy} onOpen={openContainer} />
                    </TableCell>
                    <TableCell align="end">
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.images.actionsFor, { name: label })} />}>
                          <Icon icon={MoreHorizontal} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="max-w-panel-xs">
                          <DropdownMenuItem onClick={() => setInspect({ what: "image", name: line.ref, load: () => client.docker.images.inspect({ connId, id: line.image.id }) })}>
                            <Icon icon={Code} /> {t(($) => $.action.inspect)}
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => void copy(notify, line.image.id, t(($) => $.images.imageId))}>
                            <Icon icon={Copy} /> {t(($) => $.images.copyId)}
                          </DropdownMenuItem>
                          {line.pull ? (
                            <DropdownMenuItem onClick={() => void copy(notify, line.pull!, t(($) => $.images.pullName))}>
                              <Icon icon={Copy} /> <Trans t={t} i18nKey={($) => $.images.copyPull} components={{ code: <span className="font-mono" /> }} />
                            </DropdownMenuItem>
                          ) : null}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            {...(removeGate ? deniedItem(removeGate) : { disabled: running.length > 0 })}
                            onClick={() => {
                              setForce(false);
                              setConfirm(line);
                            }}
                          >
                            <Icon icon={Delete} /> {t(($) => $.action.remove)}
                          </DropdownMenuItem>
                          {running.length > 0 ? (
                            <p className="px-inset-sm py-stack-xs text-caption-1 text-fg-muted">
                              {t(($) => $.images.runningUse, { count: running.length, names: namesText(running) })}
                            </p>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}
        <PageFooter>
          <span>{t(($) => $.images.later)}</span>
          <span className="flex-1" />
          <span>{t(($) => $.images.footer)}</span>
        </PageFooter>
      </PageRegion>
      <InspectSheet target={inspect} host={profile.name} note={note} onClose={() => setInspect(null)} />
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && !busy && setConfirm(null)}>
        <AlertDialogContent>
          {confirm ? <RemoveImageBody line={confirm} host={profile.name} force={force} onForce={setForce} /> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            {confirm ? (
              <AlertDialogAction appearance="danger" loading={busy} onClick={() => void remove(confirm)}>
                {untagsOnly(confirm) ? t(($) => $.images.removeTag) : t(($) => $.images.removeImage)}
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}

/** Removing this row only takes a tag off: the image keeps its other tags. */
export function untagsOnly(line: ImageLine): boolean {
  return line.ref !== line.image.id && line.image.repoTags.length > 1;
}

async function copy(notify: (n: { title: string; description?: string; type: "success" | "warning" }) => void, value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    notify({ title: i18n.t(($) => $.copy.copied, { ns: "shell", what }), description: value, type: "success" });
  } catch {
    notify({ title: i18n.t(($) => $.copy.failed, { ns: "shell", what }), description: i18n.t(($) => $.copy.failedDetail, { ns: "shell" }), type: "warning" });
  }
}

function RemoveImageBody({ line, host, force, onForce }: { line: ImageLine; host: string; force: boolean; onForce(v: boolean): void }) {
  const name = line.ref === line.image.id ? shortId(line.image.id) : line.ref;
  const others = line.image.repoTags.filter((t) => t !== line.ref);
  const stopped = line.image.usedBy.filter((u) => u.state !== "running");
  const { t } = useTranslation("docker");
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          <Trans t={t} i18nKey={($) => $.images.removeTitle} values={{ name }} components={{ code: <span className="font-mono" /> }} />
        </AlertDialogTitle>
        <AlertDialogDescription>
          {untagsOnly(line)
            ? t(($) => $.images.tagOnly, { count: others.length, host, tags: others.join(", ") })
            : t(($) => $.images.deletedText, { size: formatBytes(line.image.size), host })}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {!untagsOnly(line) ? (
        <AlertDialogBody className="flex flex-col gap-stack-sm">
          {stopped.length > 0 ? (
            <p className="text-body-1 text-fg">
              {t(($) => $.images.stoppedUse, { names: namesText(stopped) })}
            </p>
          ) : null}
          <label className="flex items-center gap-inline-sm text-body-1 text-fg">
            <Checkbox checked={force} onCheckedChange={(c) => onForce(c === true)} /> {t(($) => $.images.force)}
            <span className="text-fg-muted">· {t(($) => $.images.forceNote)}</span>
          </label>
        </AlertDialogBody>
      ) : null}
    </>
  );
}
