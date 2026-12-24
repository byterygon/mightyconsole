// What the Images, Volumes and Networks tabs share (Mightyconsole spec §10.4, TSK-81 batch 3,
// mockup frames docker-images and docker-volumes): a list loaded once and again after the host's
// events of its kind (and the container events that change what uses an item), the "Used by" cell
// (running containers first, each a link to its container), the Inspect sheet (`docker inspect` in
// the JsonViewer) and the row's ⋯ menu. Each list it loads gives the tree its count.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { JsonView } from "@/app/json-view";
import { i18n } from "@/i18n/i18n";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { MightyClient } from "@/app/client";
import { LinkButton } from "@/app/page";
import { ErrorState, LoadingRows } from "@/app/states";
import type { ContainerUse } from "@/gen/api";
import { cn } from "@/lib/cn";
import { ArrowClockwise, Code, Delete, Eye, EyeOff, MoreHorizontal } from "@/lib/icons";
import type { DescribedError, LinkEvent } from "../types";
import { type DockerEvent, changesRows, fmt, hideSecrets } from "./format";
import { type EventsState, useDockerEvents } from "./live";
import { setTreeCount } from "./tree-data";
import { deniedItem } from "@/app/access-ui";
import type { Refusal } from "@/app/access";
import { FullText, MenuText } from "./parts";
import { containerPlace } from "./places";

const TREE_COUNT = { image: "images", volume: "volumes", network: "networks" } as const;

/** How long after an event the list is loaded again (a project's `down` sends a burst). */
export const RELOAD_DEBOUNCE_MS = 300;

/** Containers named in a "Used by" cell before "+n more". */
export const USED_BY_SHOWN = 2;

/** The container events that change what uses an image, a volume or a network. */
export function changesUsers(event: DockerEvent): boolean {
  return event.kind === "container" && changesRows(event);
}

/** A read of the connection, and the last good answer. */
export interface Read<T> {
  data: T | null;
  /** When the read that gave `data` began. */
  at: number | null;
  error: DescribedError | null;
  loading: boolean;
  reload(): void;
}

export interface DockerList<T> extends Read<T> {
  events: EventsState;
}

/**
 * Reads once connected and `when` it is wanted, then on `reload`, one read at a time: what is asked
 * for during a read is one more read after it. A failure keeps the last good answer.
 */
export function useRead<T>({ connId, note, load, onRead, when = true }: { connId: string | null; note(e: unknown): DescribedError; load(connId: string): Promise<T>; onRead?(connId: string, data: T): void; when?: boolean }): Read<T> {
  const [data, setData] = useState<T | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const running = useRef(false);
  const again = useRef(false);
  const latest = useRef({ load, onRead });
  latest.current = { load, onRead };

  const reload = useCallback(async () => {
    if (connId === null) return;
    again.current = running.current;
    if (running.current) return;
    running.current = true;
    const mine = generation.current;
    setLoading(true);
    do {
      again.current = false;
      const began = Date.now();
      try {
        const next = await latest.current.load(connId);
        if (mine !== generation.current) return;
        setData(next);
        setAt(began);
        setError(null);
        latest.current.onRead?.(connId, next);
      } catch (e) {
        if (mine !== generation.current) return;
        setError(note(e));
      }
    } while (again.current);
    running.current = false;
    setLoading(false);
  }, [connId, note]);

  useEffect(
    () => () => {
      // Another connection starts at once, and the answer for this one is dropped.
      generation.current += 1;
      running.current = false;
    },
    [reload],
  );
  useEffect(() => {
    if (when && !running.current) void reload();
  }, [when, reload]);

  // A timer set before a reconnect reads the connection there is now.
  const newest = useRef(reload);
  newest.current = reload;
  return { data, at, error, loading, reload: useCallback(() => void newest.current(), []) };
}

/** Loads a list while connected and again after the host's events of `kind` or a container's that changes what uses it. */
export function useDockerList<T>({ client, connId, note, kind, load, count, active }: { /** The tab is shown (TSK-107). */ active: boolean; client: MightyClient; connId: string | null; note(e: unknown): DescribedError; kind: "image" | "volume" | "network"; load(connId: string): Promise<T>; count(data: T): number }): DockerList<T> {
  const read = useRead({ connId, note, load, onRead: (conn, data) => setTreeCount(conn, TREE_COUNT[kind], count(data)) });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const events = useDockerEvents({
    client,
    connId,
    active,
    types: [kind, "container"],
    onEvent: (event) => {
      if (event.kind !== kind && !changesUsers(event)) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(read.reload, RELOAD_DEBOUNCE_MS);
    },
  });

  return { ...read, events };
}

/** `shop-api-1, shop-api-2` with a dot per container (green while running); a link to each. `narrow`: one name when there are more than two. */
export function UsedBy({ list, onOpen, narrow = false }: { list: readonly ContainerUse[]; onOpen(name: string, event?: LinkEvent): void; narrow?: boolean }) {
  const { t } = useTranslation("docker");
  if (list.length === 0) return <span className="text-fg-muted">—</span>;
  const shown = list.slice(0, narrow && list.length > USED_BY_SHOWN ? 1 : USED_BY_SHOWN);
  const rest = list.length - shown.length;
  const every = list.map((u) => `${u.name} (${u.state})`).join(", ");
  return (
    <span className="flex min-w-0 items-center gap-inline-sm whitespace-nowrap" {...(rest > 0 ? {} : { title: every })}>
      {shown.map((u) => (
        <Badge key={u.name} appearance="dot" size="sm" className="px-[var(--by-border-width-0)]" variant={u.state === "running" ? "success" : "neutral"}>
          <LinkButton place={containerPlace(u.name)} onOpen={(e) => onOpen(u.name, e)} aria-label={`${u.name}, ${u.state}`}>
            {u.name}
          </LinkButton>
        </Badge>
      ))}
      {rest > 0 ? <FullText text={every} className="shrink-0 text-fg-muted">{t(($) => $.resources.more, { n: rest })}</FullText> : null}
    </span>
  );
}

/** Running containers among the users, for the in-use reasons. */
export function runningUsers(list: readonly ContainerUse[]): ContainerUse[] {
  return list.filter((u) => u.state === "running");
}

/** `shop-api-1`, `shop-api-1 and shop-api-2`, `shop-api-1, shop-api-2 and 3 more`. */
export function namesText(list: readonly ContainerUse[]): string {
  const names = list.map((u) => u.name);
  if (names.length <= 3) return fmt().list(names);
  return i18n.t(($) => $.resources.andMore, { ns: "docker", names: names.slice(0, 2).join(", "), n: names.length - 2 });
}

/** Every name: the reason Remove is off is where a keyboard or a screen reader finds the ones "+n more" hides. */
export function allNames(list: readonly ContainerUse[]): string {
  return fmt().list(list.map((u) => u.name));
}

/** `docker inspect` as JSON. Values that may be secrets are not in it, so not in Copy or Find either, until shown; `lead` stands before the words that say so. */
export function InspectJson({ value, command, modeKey, lead, barClassName }: { value: Record<string, unknown>; command: string; modeKey: string; lead?: ReactNode; barClassName?: string }) {
  const { t } = useTranslation("docker");
  const [shown, setShown] = useState(false);
  const safe = useMemo(() => hideSecrets(value), [value]);
  const has = safe !== value;
  return (
    <>
      {has || lead ? (
        <div className={cn("flex items-center gap-inline-sm text-body-1 text-fg-muted", barClassName)}>
          <span className="flex min-w-0 flex-1 flex-wrap gap-x-inline-md wrap-anywhere">
            {lead ? <span>{lead}</span> : null}
            {has ? <span role="status">{shown ? t(($) => $.resources.valuesShown) : t(($) => $.resources.valuesHidden)}</span> : null}
          </span>
          {has ? (
            <Button appearance="subtle" size="small" className="shrink-0" onClick={() => setShown(!shown)}>
              <Icon icon={shown ? EyeOff : Eye} /> {shown ? t(($) => $.resources.hideValues) : t(($) => $.resources.showValues)}
            </Button>
          ) : null}
        </div>
      ) : null}
      <JsonView modeKey={modeKey} value={shown ? value : safe} aria-label={command} defaultExpandDepth={1} className="min-h-0 flex-1" />
    </>
  );
}

/** What `docker inspect` of an item shows in the sheet. */
export interface InspectTarget {
  /** `image`, `volume` or `network`. */
  what: string;
  name: string;
  load(): Promise<{ inspect: Record<string, unknown> }>;
}

/** `docker inspect` of an image, a volume or a network in a sheet, with Copy. */
export function InspectSheet({ target, host, note, onClose }: { target: InspectTarget | null; host: string; note(e: unknown): DescribedError; onClose(): void }) {
  const [value, setValue] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { t } = useTranslation("docker");

  useEffect(() => {
    setValue(null);
    setError(null);
    if (!target) return undefined;
    let stale = false;
    target.load().then(
      (out) => !stale && setValue(out.inspect),
      (e: unknown) => !stale && setError(note(e)),
    );
    return () => {
      stale = true;
    };
  }, [target, note, attempt]);

  const command = target ? `docker ${target.what} inspect ${target.name}` : "";
  return (
    <Sheet open={target !== null} onOpenChange={(o) => !o && onClose()} size="lg">
      <SheetContent className="flex flex-col">
        <SheetHeader>
          <SheetTitle>
            <span className="font-mono">{target?.name}</span>
          </SheetTitle>
          <SheetDescription>
            <Trans t={t} i18nKey={($) => $.resources.inspectCommand} values={{ command, host }} components={{ code: <span className="font-mono text-code" /> }} />
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="flex min-h-0 flex-1 flex-col gap-stack-sm">
          {error ? <ErrorState error={error} onRetry={() => setAttempt((n) => n + 1)} /> : null}
          {!value && !error ? <LoadingRows label={t(($) => $.resources.loading, { command })} /> : null}
          {value ? (
            <InspectJson modeKey="docker.resource.inspect" value={value} command={command} />
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The ⋯ menu of a row, which starts with Inspect, or of the thing's own page, which has a button for
 * Inspect and starts with Refresh; then `children` (more items of its own) and Remove…. While Remove is off its
 * reason is written in the item, so the arrow keys and a screen reader reach it.
 */
export function RowMenu({ name, onInspect, onRefresh, onRemove, refusal, denied = null, children }: { name: string; onRemove(): void; refusal: string | null; denied?: Refusal | null; children?: ReactNode } & ({ onInspect(): void; onRefresh?: never } | { onRefresh(): void; onInspect?: never })) {
  const { t } = useTranslation("docker");
  const reason = deniedItem(denied).title ?? refusal;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<IconButton size={onRefresh ? "medium" : "small"} appearance="subtle" aria-label={t(($) => $.images.actionsFor, { name })} />}>
        <Icon icon={MoreHorizontal} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" style={{ maxWidth: "min(var(--by-size-panel-sm), var(--available-width))" }}>
        <DropdownMenuItem onClick={onRefresh ?? onInspect}>
          <Icon icon={onRefresh ? ArrowClockwise : Code} /> {onRefresh ? t(($) => $.action.refresh) : t(($) => $.action.inspect)}
        </DropdownMenuItem>
        {children}
        <DropdownMenuSeparator />
        <DropdownMenuItem danger disabled={reason !== null} onClick={onRemove}>
          <Icon icon={Delete} />
          <MenuText reason={reason}>{t(($) => $.action.remove)}</MenuText>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
