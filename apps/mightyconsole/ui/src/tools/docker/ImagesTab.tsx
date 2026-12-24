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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { SearchInput } from "@/components/ui/search-input";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { CopyButton, LinkButton, NoticeContext, Page, PageBar, PageFooter, PageHeader, PageRegion } from "@/app/page";
import { PlaceRowButton } from "@/app/place-link";
import { DisconnectedState, EmptyPart, LoadingRows, NoMatch } from "@/app/states";
import { linkTo } from "@/app/tab-view";
import { i18n } from "@/i18n/i18n";
import type { ImageRow } from "@/gen/api";
import { ArrowClockwise, Copy, Image } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { LinkEvent, TabProps } from "../types";
import { formatBytes, imageTitle, shortId } from "./format";
import { type InspectTarget, InspectSheet, RowMenu, UsedBy, allNames, runningUsers, useDockerList } from "./resources";
import { useGateFor } from "@/app/access-ui";
import { FullText, ImageText, ListBody, Matched, ReadError, When, cutCell, listTable, listWidths, isLong, useNarrowList } from "./parts";
import { containerPlace, imagePlace } from "./places";
import { RemoveImageDialog } from "./remove-dialogs";

const WIDTH = listWidths({ tag: [116, 200], id: [134, 170], size: [122, 122], created: [114, 170], usedBy: [228, 400], actions: [52, 52] });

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

/** Why an image cannot be removed, or `null`. */
export function imageRefusal(image: ImageRow): string | null {
  const running = runningUsers(image.usedBy);
  return running.length > 0 ? i18n.t(($) => $.images.runningUse, { ns: "docker", count: running.length, names: allNames(running) }) : null;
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
  const list = useDockerList({ client, connId, note, active, kind: "image", load: (id) => client.docker.images.list({ connId: id }), count: (rows) => rows.length });
  const [search, setSearch] = useState("");
  const [showDangling, setShowDangling] = useState(false);
  const [onlyUnused, setOnlyUnused] = useState(false);
  const [inspect, setInspect] = useState<InspectTarget | null>(null);
  const [confirm, setConfirm] = useState<ImageLine | null>(null);
  const [table, narrow] = useNarrowList();
  useTabActions({ refresh: list.reload });

  const images = useMemo(() => list.data ?? [], [list.data]);
  const lines = useMemo(() => imageLines(images), [images]);
  const dangling = images.filter((i) => i.dangling);
  const shown = sort.rows(lines.filter((l) => (showDangling || !l.image.dangling) && (!onlyUnused || l.image.usedBy.length === 0) && matchesImage(l, search)));

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const openContainer = (name: string, event?: LinkEvent) => go(containerPlace(name), event);
  const total = images.reduce((n, i) => n + i.size, 0);

  const clearFilters = () => {
    setSearch("");
    setOnlyUnused(false);
  };
  const filtered = search.trim() !== "" || onlyUnused;
  const unread = list.data === null && list.error !== null;
  return (
    <Page>
      <PageHeader
        title={t(($) => $.nav.images)}
        adornment={
          list.events.live && list.error === null ? (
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
      {unread ? null : (
        <PageBar aria-label={t(($) => $.images.filters)}>
          <SearchInput aria-label={t(($) => $.images.filterLabel)} value={search} onValueChange={setSearch} placeholder={t(($) => $.images.filterPlaceholder)} className="w-panel-sm" />
          <label className="flex items-center gap-inline-sm whitespace-nowrap text-body-1 text-fg">
            <Checkbox checked={showDangling} onCheckedChange={(c) => setShowDangling(c === true)} /> {t(($) => $.images.showDangling, { n: dangling.length })}
          </label>
          <label className="flex items-center gap-inline-sm whitespace-nowrap text-body-1 text-fg">
            <Checkbox checked={onlyUnused} onCheckedChange={(c) => setOnlyUnused(c === true)} /> {t(($) => $.images.onlyUnused)}
          </label>
        </PageBar>
      )}
      <PageRegion>
        {list.error ? <ReadError error={list.error} title={t(($) => $.images.unreadable)} host={profile.name} at={list.at} onRetry={list.reload} /> : null}
        {list.data === null && list.loading ? <LoadingRows label={t(($) => $.images.loading)} /> : null}
        {list.data !== null && shown.length === 0 && !list.error ? (
          filtered ? (
            <NoMatch title={search.trim() ? t(($) => $.images.noMatchFor, { filter: search.trim() }) : t(($) => $.images.noMatch)} onClear={clearFilters} className="px-inset-lg" />
          ) : (
            <EmptyPart icon={Image} title={images.length === 0 ? t(($) => $.images.none) : t(($) => $.images.noMatch)} className="px-inset-lg" />
          )
        ) : null}
        {shown.length > 0 ? (
          <Table ref={table} aria-label={t(($) => $.nav.images)} size="small" {...listTable} {...columnWidths("docker.images")}>
            <TableHeader>
              <TableRow>
                <TableHead {...WIDTH.name} {...sort.head("repository")}>{t(($) => $.column.repository)}</TableHead>
                <TableHead {...WIDTH.tag} {...sort.head("tag")}>{t(($) => $.column.tag)}</TableHead>
                <TableHead {...WIDTH.id} {...sort.head("id")}>{t(($) => $.column.id)}</TableHead>
                <TableHead align="end" {...WIDTH.size} {...sort.head("size")}>{t(($) => $.column.size)}</TableHead>
                <TableHead {...WIDTH.created} {...sort.head("created")}>{t(($) => $.column.created)}</TableHead>
                <TableHead {...WIDTH.usedBy} {...sort.head("usedBy")}>{t(($) => $.column.usedBy)}</TableHead>
                <TableHead align="end" {...WIDTH.actions} className="overflow-visible" resizable={false}>
                  <span className="sr-only">{t(($) => $.column.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <ListBody
              rows={shown}
              render={(line) => {
                const place = imagePlace(line.ref, imageTitle(line.pull ?? line.ref));
                const label = line.repository === "<none>" ? shortId(line.image.id) : `${line.repository}:${line.tag}`;
                return (
                  <TableRow key={line.key}>
                    <TableCell className={cn(cutCell, "font-mono text-code")}>
                      <span className="flex min-w-0 items-center gap-inline-xs">
                        <ImageText
                          image={line.repository}
                          link={(text) => (
                            <LinkButton className="flex max-w-full font-mono text-code" place={place} onOpen={(e) => go(place, e)} aria-label={line.repository === "<none>" ? `<none> ${label}` : label}>
                              {text}
                            </LinkButton>
                          )}
                        />
                        <PlaceRowButton place={place} />
                      </span>
                    </TableCell>
                    <TableCell className={cn(cutCell, "font-mono text-code", line.tag === "<none>" && "text-fg-muted")}>
                      <FullText text={line.tag} />
                    </TableCell>
                    <TableCell className={cutCell}>
                      <span className="flex items-center gap-inline-xs font-mono text-code text-fg-muted" title={line.image.id}>
                        {shortId(line.image.id)}
                        <CopyButton value={line.image.id} what={t(($) => $.images.imageId)} />
                      </span>
                    </TableCell>
                    <TableCell align="end" className="whitespace-nowrap tabular-nums">
                      {formatBytes(line.image.size)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-fg-muted">
                      <When ms={line.image.created * 1000} many={isLong(shown)} />
                    </TableCell>
                    <TableCell className={cutCell}>
                      <UsedBy list={line.image.usedBy} onOpen={openContainer} narrow={narrow} />
                    </TableCell>
                    <TableCell align="end" className="overflow-visible ps-[var(--by-border-width-0)]">
                      <RowMenu
                        name={label}
                        denied={removeGate}
                        refusal={imageRefusal(line.image)}
                        onInspect={() => setInspect({ what: "image", name: line.ref, load: () => client.docker.images.inspect({ connId, id: line.image.id }) })}
                        onRemove={() => setConfirm(line)}
                      >
                        <ImageCopyItems line={line} />
                      </RowMenu>
                    </TableCell>
                  </TableRow>
                );
              }}
            />
          </Table>
        ) : null}
        {filtered && !unread ? (
          <PageFooter>
            <Matched>{t(($) => $.images.matched, { n: new Set(shown.map((l) => l.image.id)).size, all: images.length })}</Matched>
          </PageFooter>
        ) : null}
      </PageRegion>
      <InspectSheet target={inspect} host={profile.name} note={note} onClose={() => setInspect(null)} />
      <RemoveImageDialog target={confirm} host={profile.name} connId={connId} client={client} note={note} onClose={() => setConfirm(null)} onDone={list.reload} />
    </Page>
  );
}

async function copy(notify: (n: { title: string; description?: string; type: "success" | "warning" }) => void, value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    notify({ title: i18n.t(($) => $.copy.copied, { ns: "shell", what }), description: value, type: "success" });
  } catch {
    notify({ title: i18n.t(($) => $.copy.failed, { ns: "shell", what }), description: i18n.t(($) => $.copy.failedDetail, { ns: "shell" }), type: "warning" });
  }
}

/** The ⋯ menu's Copy ID and Copy docker pull name. */
export function ImageCopyItems({ line }: { line: ImageLine }) {
  const { t } = useTranslation("docker");
  const notify = useContext(NoticeContext);
  return (
    <>
      <DropdownMenuItem onClick={() => void copy(notify, line.image.id, t(($) => $.images.imageId))}>
        <Icon icon={Copy} /> {t(($) => $.images.copyId)}
      </DropdownMenuItem>
      {line.pull ? (
        <DropdownMenuItem onClick={() => void copy(notify, line.pull!, t(($) => $.images.pullName))}>
          <Icon icon={Copy} /> <Trans t={t} i18nKey={($) => $.images.copyPull} components={{ code: <span className="font-mono" /> }} />
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
