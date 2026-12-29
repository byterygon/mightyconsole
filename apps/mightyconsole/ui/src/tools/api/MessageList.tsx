// The messages of an open connection (DOC-41 §4; mockup api-protocols l-*): one list for event
// streams and answers of one JSON a line, and for the protocols that send too. Newest first; a row
// opens under itself in the viewer of bodies. Scrolling away, opening a row or Stop following holds
// the list as it is, and a button says how many came since. Only the rows in view are drawn.
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateActions, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { SearchInput } from "@/components/ui/search-input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { LiveClosed } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ArrowClockwise, ArrowDownload, ArrowUpload, ChevronDown, Clock, Delete, DismissCircle, ErrorCircle, Pause, Play, Save, Search } from "@/lib/icons";
import { tokenPx } from "@/lib/theme-scope";
import type { ValueQuery } from "@/messaging/query";
import { download } from "../db/download";
import { BodyView } from "./BodyView";
import { type LiveFeed, type LiveMessage, type LiveNote, type LiveRow, messageSource, useLiveView } from "./live";
import { fileNameOf } from "./send";

/** How often the server connects again (server/src/tools/api/live.rs). */
const MOST_ATTEMPTS = 10;
/** A row draws one line of at most this much; the rest shows when it is open. */
const START = 500;
/** Rows drawn above and below those in view. */
const AROUND = 8;

const pad = (n: number, to = 2) => String(n).padStart(to, "0");
const clock = (at: number) => {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

type Direction = "all" | "in" | "out";
interface Filter {
  text: string;
  kinds: readonly string[];
  direction: Direction;
}
const NO_FILTER: Filter = { text: "", kinds: [], direction: "all" };

/** What passes the filter. Whether a message has the text is found out once: a stream asks ten times a second. */
function useFiltered(rows: readonly LiveRow[], { text, kinds, direction }: Filter): LiveRow[] {
  const needle = text.trim().toLowerCase();
  const known = useRef({ needle, has: new WeakMap<LiveRow, boolean>() });
  if (known.current.needle !== needle) known.current = { needle, has: new WeakMap() };
  const has = (m: LiveMessage) => {
    let yes = known.current.has.get(m);
    if (yes === undefined) known.current.has.set(m, (yes = m.text.toLowerCase().includes(needle) || m.id?.toLowerCase().includes(needle) === true));
    return yes;
  };
  return rows.filter((r) => r.dir === "note" || ((direction === "all" || r.dir === direction) && (kinds.length === 0 || kinds.includes(r.kind ?? "")) && (needle === "" || has(r))));
}

/** Why a connection is over, in a sentence. */
export function useEndWords() {
  const { t } = useTranslation("api");
  return ({ ended, why }: LiveClosed): string => {
    const words = {
      ended: t(($) => $.live.end.ended),
      closed: t(($) => $.live.end.closed),
      page: t(($) => $.live.end.page),
      lost: t(($) => $.live.end.lost),
      tooLarge: t(($) => $.live.end.tooLarge),
      unreadable: t(($) => $.live.end.unreadable),
      idle: t(($) => $.live.end.idle),
      length: t(($) => $.live.end.length),
      access: t(($) => $.live.end.access),
      changed: t(($) => $.live.end.changed),
      disconnected: t(($) => $.live.end.disconnected),
      reconnect: t(($) => $.live.end.reconnect),
      stopping: t(($) => $.live.end.stopping),
      unclaimed: t(($) => $.live.end.unclaimed),
      limit: t(($) => $.live.end.limit),
    }[ended];
    return why ? `${words}: ${why}` : words;
  };
}

/** Whether it ended as it may, or something went wrong. */
export const endKind = ({ ended }: LiveClosed): "ended" | "cut" | "error" => (ended === "lost" || ended === "reconnect" ? "cut" : ended === "tooLarge" || ended === "unreadable" ? "error" : "ended");

export function MessageList({ feed, client, connId, query, from, sends = false, active, actions }: {
  feed: LiveFeed;
  client: MightyClient;
  connId: string;
  query: ValueQuery;
  /** Where the messages came from, for the viewer and the names of files. */
  from: { url: string; environment: string };
  /** Messages go both ways: they can be told apart by direction. */
  sends?: boolean;
  /** The tab is shown. */
  active: boolean;
  /** More tools beside the list's own. */
  actions?: ReactNode;
}) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const view = useLiveView(feed, active);
  const [filter, setFilter] = useState(NO_FILTER);
  // The list as it was when following stopped, by the button or by reading in it.
  const [held, setHeld] = useState<{ rows: readonly LiveRow[]; count: number; left: number; asked: boolean } | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ top: 0, height: 0, row: 28, detail: 320 });

  const { rows: all, left } = held ?? view;
  const rows = useFiltered(all, filter);
  const filtered = filter.text.trim() !== "" || filter.kinds.length > 0 || filter.direction !== "all";
  const messages = rows.reduce((n, r) => (r.dir === "note" ? n : n + 1), 0);
  const inList = filtered ? all.reduce((n, r) => (r.dir === "note" ? n : n + 1), 0) : messages;
  const fresh = held ? view.count - held.count : 0;
  const hold = (asked: boolean) => setHeld((h) => (h ? { ...h, asked: h.asked || asked } : { rows: view.rows, count: view.count, left: view.left, asked }));
  function followAgain() {
    setHeld(null);
    setOpened(null);
    if (scroller.current) scroller.current.scrollTop = 0;
    measure();
  }

  function measure() {
    const el = scroller.current;
    if (!el) return;
    const row = tokenPx(el, "--by-size-control-sm", 24) + 4;
    const most = tokenPx(el, "--by-size-panel-sm", 320);
    // In a low pane an open row takes what there is, down to half of what it likes.
    const next = { top: el.scrollTop, height: el.clientHeight, row, detail: el.clientHeight ? Math.min(most, Math.max(most / 2, el.clientHeight - row)) : most };
    setSize((was) => (was.top === next.top && was.height === next.height && was.row === next.row && was.detail === next.detail ? was : next));
  }
  useLayoutEffect(measure, []);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !scroller.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    measure();
    const top = scroller.current?.scrollTop ?? 0;
    if (top > 0 && !held) hold(false);
    // Back at the newest with nothing open: it follows again, unless the person stopped it.
    else if (top === 0 && held && !held.asked && opened === null) setHeld(null);
  };

  // Newest first: the row at place `i` is the i-th from the end.
  const at = (i: number) => rows[rows.length - 1 - i]!;
  const openAt = opened === null ? -1 : rows.length - 1 - rows.findIndex((r) => r.n === opened);
  const isOpen = openAt >= 0 && openAt < rows.length;
  const topOf = (i: number) => i * size.row + (isOpen && i > openAt ? size.detail : 0);
  const placeAt = (y: number) => {
    if (!isOpen || y < topOf(openAt + 1)) return Math.min(Math.floor(y / size.row), isOpen ? openAt : Number.POSITIVE_INFINITY);
    return Math.floor((y - size.detail) / size.row);
  };
  const start = Math.max(0, placeAt(size.top) - AROUND);
  const end = Math.min(rows.length, placeAt(size.top + (size.height || 600)) + 1 + AROUND);
  const drawn: number[] = [];
  for (let i = start; i < end; i++) drawn.push(i);

  const toggle = (n: number) => {
    if (opened !== n) {
      hold(false);
      setOpened(n);
      return;
    }
    setOpened(null);
    const el = scroller.current;
    if (el && moved.current && Math.abs(el.scrollTop - moved.current.to) < 2) el.scrollTop = moved.current.from;
    if (held && !held.asked && (scroller.current?.scrollTop ?? 0) === 0) setHeld(null);
  };
  // An opened row is brought into view with its message; closing it puts the list back.
  const moved = useRef<{ from: number; to: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    moved.current = null;
    if (!el?.clientHeight || opened === null || openAt < 0) return;
    const end = topOf(openAt) + size.row + size.detail;
    if (end <= el.scrollTop + el.clientHeight) return;
    const from = el.scrollTop;
    el.scrollTop = Math.min(topOf(openAt), end - el.clientHeight);
    moved.current = { from, to: el.scrollTop };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, [opened]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const button = (e.target as HTMLElement).closest<HTMLElement>("button[data-place]");
    if (!button) return;
    e.preventDefault();
    const next = scroller.current?.querySelectorAll<HTMLElement>("button[data-place]") ?? [];
    [...next][[...next].indexOf(button) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  };

  const save = () => {
    const shown = rows.filter((r): r is LiveMessage => r.dir !== "note");
    // Lines of JSON stay as they came; an event also has its time, type and id.
    const plain = !sends && shown.every((m) => m.kind === undefined && m.id === undefined);
    const lines = shown.map((m) => (plain ? m.text : JSON.stringify({ at: new Date(m.at).toISOString(), ...(sends ? { direction: m.dir === "in" ? "received" : "sent" } : {}), type: m.kind, id: m.id, text: m.text })));
    download([lines.map((l) => `${l}\n`).join("")], fileNameOf(from.url, []).replace(/\.[^.]*$/, ".jsonl"), "application/x-ndjson");
  };

  const typesLabel = filter.kinds.length === 0 ? t(($) => $.live.types) : filter.kinds.map((k) => k || t(($) => $.live.noType)).join(", ");
  const following = held === null;
  const followLabel = following ? t(($) => $.live.pause) : t(($) => $.live.resume);
  const empty =
    rows.length > 0 && (messages > 0 || !filtered) ? null : filtered && inList > 0 ? (
      <EmptyState className="flex-1">
        <EmptyStateIcon>
          <Icon icon={Search} />
        </EmptyStateIcon>
        <EmptyStateTitle>{t(($) => $.live.noMatch)}</EmptyStateTitle>
        <EmptyStateActions>
          <Button size="small" appearance="secondary" onClick={() => setFilter(NO_FILTER)}>
            {t(($) => $.live.clearFilters)}
          </Button>
        </EmptyStateActions>
      </EmptyState>
    ) : (
      <EmptyState className="flex-1">
        <EmptyStateIcon>
          <Icon icon={Clock} />
        </EmptyStateIcon>
        <EmptyStateTitle>{view.state === "connecting" ? t(($) => $.live.connecting) : view.count === 0 && view.state === "open" ? t(($) => $.live.empty) : t(($) => $.live.cleared)}</EmptyStateTitle>
      </EmptyState>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-sm" data-testid="message-list">
      <div className="flex shrink-0 flex-wrap items-center gap-inline-sm">
        {sends ? (
          <ToggleGroup size="small" aria-label={t(($) => $.live.direction)} value={[filter.direction]} onValueChange={([d]) => d && setFilter({ ...filter, direction: d as Direction })}>
            <ToggleGroupItem value="all">{t(($) => $.live.all)}</ToggleGroupItem>
            <ToggleGroupItem value="in">{t(($) => $.live.received)}</ToggleGroupItem>
            <ToggleGroupItem value="out">{t(($) => $.live.sent)}</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        {view.kinds.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="small" appearance="secondary" className="max-w-panel-xs" title={typesLabel} aria-label={`${t(($) => $.live.typesOf)}: ${typesLabel}`} />}>
              <span className="min-w-0 truncate">{typesLabel}</span> <Icon icon={ChevronDown} size="sm" />
            </DropdownMenuTrigger>
            <DropdownMenuContent aria-label={t(($) => $.live.typesOf)}>
              {[...view.kinds].sort(fmt.compare).map((k) => (
                <DropdownMenuCheckboxItem key={k} closeOnClick={false} checked={filter.kinds.includes(k)} onCheckedChange={(on) => setFilter((f) => ({ ...f, kinds: on ? [...f.kinds, k] : f.kinds.filter((x) => x !== k) }))}>
                  <span className="max-w-panel-sm truncate" title={k}>
                    {k}
                  </span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <SearchInput size="small" aria-label={t(($) => $.live.search)} placeholder={t(($) => $.live.search)} value={filter.text} onValueChange={(text) => setFilter({ ...filter, text })} className="min-w-field flex-1" />
        <span className="flex shrink-0 items-center">
          <IconButton size="small" appearance="subtle" aria-label={followLabel} title={followLabel} onClick={() => (following ? hold(true) : followAgain())}>
            <Icon icon={following ? Pause : Play} />
          </IconButton>
          {actions}
          <IconButton size="small" appearance="subtle" aria-label={t(($) => $.live.save)} title={t(($) => $.live.save)} disabled={messages === 0} onClick={save}>
            <Icon icon={Save} />
          </IconButton>
          <IconButton
            size="small"
            appearance="subtle"
            aria-label={t(($) => $.live.clear)}
            title={t(($) => $.live.clear)}
            disabled={all.length === 0}
            onClick={() => {
              feed.clear();
              followAgain();
            }}
          >
            <Icon icon={Delete} />
          </IconButton>
        </span>
      </div>
      <div className="relative -mx-inset-lg flex min-h-0 flex-1 flex-col">
        {fresh > 0 ? (
          <Button size="small" appearance="secondary" className="absolute inset-x-0 top-stack-xs z-10 mx-auto w-fit bg-surface shadow-raised" onClick={followAgain}>
            {t(($) => $.live.new, { count: fresh, n: fmt.count(fresh) })}
          </Button>
        ) : null}
        {empty}
        <div ref={scroller} role="log" aria-live="off" aria-label={t(($) => $.live.messages)} hidden={empty !== null} onScroll={onScroll} onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto" style={{ overflowAnchor: "none" }}>
          <div className="relative" style={{ height: topOf(rows.length) }}>
            {drawn.map((i) => {
              const r = at(i);
              return (
                <div key={r.n} className="absolute inset-x-0" style={{ top: topOf(i) }}>
                  {r.dir === "note" ? <Note row={r} height={size.row} /> : <Message row={r} height={size.row} open={r.n === opened} onToggle={() => toggle(r.n)} />}
                  {r.dir !== "note" && r.n === opened ? (
                    <div className="flex flex-col gap-stack-xs overflow-auto border-b border-border-subtle bg-layer-alt px-inset-lg py-stack-sm" style={{ height: size.detail }} data-testid="message-open">
                      {r.id ? <span className="truncate text-caption-1 text-fg-muted" title={r.id}>{t(($) => $.live.eventId, { id: r.id })}</span> : null}
                      <Opened row={r} client={client} connId={connId} query={query} from={from} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {(filtered || left > 0) && inList > 0 ? (
        <p className="shrink-0 text-caption-1 text-fg-muted" data-testid="list-line">
          {t(($) => $.live.showing, { shown: fmt.count(messages), all: fmt.count(inList) })}
          {left > 0 ? ` ${t(($) => $.live.left, { count: left, n: fmt.count(left) })}` : null}
        </p>
      ) : null}
    </div>
  );
}

const ROW = "flex w-full min-w-0 items-center gap-inline-md border-b border-border-subtle px-inset-lg text-start";

function Message({ row, height, open, onToggle }: { row: LiveMessage; height: number; open: boolean; onToggle(): void }) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const start = row.text.slice(0, START);
  return (
    <button type="button" data-place aria-expanded={open} style={{ height }} className={cn(ROW, focusRing, "-outline-offset-2", open ? "bg-selected" : "hover:bg-hover")} onClick={onToggle}>
      <Icon icon={row.dir === "in" ? ArrowDownload : ArrowUpload} size="sm" tone={row.dir === "in" ? "inherit" : "accent"} label={row.dir === "in" ? t(($) => $.live.received) : t(($) => $.live.sent)} />
      <span className="shrink-0 font-mono text-caption-1 text-fg-muted">{clock(row.at)}</span>
      {row.kind ? (
        <span className="max-w-panel-xs shrink-0 truncate" title={row.kind}>
          <Badge variant="neutral">{row.kind}</Badge>
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate font-mono text-caption-1" title={start}>
        {start}
      </span>
      <span className="shrink-0 font-mono text-caption-1 text-fg-muted">{fmt.bytes(row.bytes)}</span>
    </button>
  );
}

function Note({ row, height }: { row: LiveNote; height: number }) {
  const { t } = useTranslation("api");
  const words = useEndWords();
  const { what } = row;
  const bad = what.kind === "broke" || what.kind === "failed" || (what.kind === "closed" && endKind(what.closed) !== "ended");
  const text =
    what.kind === "closed"
      ? words(what.closed)
      : what.kind === "failed"
        ? what.error.title
        : what.kind === "broke"
          ? t(($) => $.live.broke, { why: what.why })
          : what.after === undefined
            ? t(($) => $.live.attempt, { attempt: what.attempt, most: MOST_ATTEMPTS })
            : t(($) => $.live.attemptAfter, { attempt: what.attempt, most: MOST_ATTEMPTS, id: what.after });
  return (
    <div style={{ height }} className={ROW} data-testid="live-note">
      <Icon icon={what.kind === "reconnecting" ? ArrowClockwise : bad ? ErrorCircle : DismissCircle} size="sm" tone={bad ? "danger" : "inherit"} />
      <span className="shrink-0 font-mono text-caption-1 text-fg-muted">{clock(row.at)}</span>
      <span className={`min-w-0 flex-1 truncate text-body-1 ${bad ? "text-danger-fg" : "text-fg-muted"}`} title={text}>
        {text}
      </span>
    </div>
  );
}

/** BodyView reads its source again whenever the object changes, so it is made once for each message. */
function Opened({ row, from, ...rest }: { row: LiveMessage; from: { url: string; environment: string }; client: MightyClient; connId: string; query: ValueQuery }) {
  const [out] = useState(() => messageSource(row, from));
  return <BodyView out={out} {...rest} />;
}
