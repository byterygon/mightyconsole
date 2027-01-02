// The messages of an open connection (DOC-41 §4; mockup api-protocols l-*): one list for event
// streams and answers of one JSON a line, and for the protocols that send too. Newest first; a row
// opens under itself in the viewer of bodies. Scrolling away, being on a row or Stop following holds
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
import { ArrowClockwise, ArrowDownload, ArrowUpload, ChevronDown, Clock, Delete, DismissCircle, ErrorCircle, Pause, Play, Save, Search, PlugConnected } from "@/lib/icons";
import { tokenPx } from "@/lib/theme-scope";
import type { ValueQuery } from "@/messaging/query";
import { download } from "../db/download";
import { BodyView } from "./BodyView";
import { type LiveAnswer, type LiveFeed, type LiveMessage, type LiveNote, type LiveRow, messageSource, useLiveView } from "./live";
import { textAs } from "./formats";
import { bytesOf, fileNameOf } from "./send";
import { closeOf, closeWords, closedWell } from "./websocket";

/** How often the server connects again (server/src/tools/api/live.rs). */
const MOST_ATTEMPTS = 10;
/** A row draws one line of at most this much; the rest shows when it is open. */
const START = 500;
const SEARCH_AFTER_MS = 250;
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

/** The bytes a binary message starts with, as hex; all of them without `most`. */
function hexOf(m: LiveMessage, most = Number.POSITIVE_INFINITY): string {
  try {
    return textAs("hex", bytesOf(m.text.slice(0, Math.min(m.text.length, 4 * Math.ceil(most / 3)))));
  } catch {
    // One message that is no Base64 after all must not take the page with it.
    return m.text.slice(0, most);
  }
}
/** Whether `hex` has the digits from the start of one of its bytes. */
function hasBytes(hex: string, digits: string): boolean {
  let at = hex.indexOf(digits);
  while (at % 2 === 1) at = hex.indexOf(digits, at + 1);
  return at >= 0;
}
/** What its row shows of a message, and the search looks in. */
const shownText = (m: LiveMessage, most?: number) => (m.file !== undefined ? m.file : m.binary ? hexOf(m, most) : m.text.slice(0, most));

/** What passes the filter. Whether a message has the text is found out once: a stream asks ten times a second. */
function useFiltered(rows: readonly LiveRow[], { text, kinds, direction }: Filter): LiveRow[] {
  const needle = text.trim().toLowerCase();
  // Bytes are found with and without the spaces between them.
  const bare = needle.replace(/\s+/g, "");
  const hexLike = /^[0-9a-f]+$/.test(bare);
  const known = useRef({ needle, has: new WeakMap<LiveRow, boolean>() });
  if (known.current.needle !== needle) known.current = { needle, has: new WeakMap() };
  const has = (m: LiveMessage) => {
    let yes = known.current.has.get(m);
    if (yes === undefined) known.current.has.set(m, (yes = (m.binary ? hexLike && hasBytes(hexOf(m).replace(/\s+/g, ""), bare) : shownText(m).toLowerCase().includes(needle)) || m.id?.toLowerCase().includes(needle) === true));
    return yes;
  };
  return rows.filter((r) => r.dir === "note" || ((direction === "all" || r.dir === direction) && (kinds.length === 0 || kinds.includes(r.kind ?? "")) && (needle === "" || has(r))));
}

/** Why a connection is over, in a sentence. */
export function useEndWords() {
  const { t } = useTranslation("api");
  return (closed: LiveClosed, answer?: LiveAnswer): string => {
    const { ended, why } = closed;
    const close = closeOf(closed, answer);
    if (close && ended === "ended") return closeWords(close.code, close.reason);
    const words = {
      ended: t(($) => $.live.end.ended),
      closed: t(($) => $.live.end.closed),
      page: t(($) => $.live.end.page),
      lost: close ? closeWords(close.code, close.reason) : t(($) => $.live.end.lost),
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
    // For the others, and a close of its own, `why` says the same again.
    return why && !close && (ended === "lost" || ended === "reconnect" || ended === "unreadable") ? `${words}: ${why}` : words;
  };
}

/** Whether it ended as it may, or something went wrong. */
export const endKind = (closed: LiveClosed, answer?: LiveAnswer): "ended" | "cut" | "error" => {
  const { ended } = closed;
  const close = closeOf(closed, answer);
  return ended === "ended" && close && !closedWell(close.code) ? "error" : ended === "lost" || ended === "reconnect" ? "cut" : ended === "tooLarge" || ended === "unreadable" ? "error" : "ended";
};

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
  // Looking through megabytes of bytes takes a while: it waits for a pause in typing.
  const [sought, setSought] = useState("");
  useEffect(() => {
    const wait = setTimeout(() => setSought(filter.text), filter.text === "" ? 0 : SEARCH_AFTER_MS);
    return () => clearTimeout(wait);
  }, [filter.text]);
  // The list as it was when following stopped, by the button or by reading in it.
  const [held, setHeld] = useState<{ rows: readonly LiveRow[]; count: number; left: number; asked: boolean } | null>(null);
  const [opened, setOpened] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ top: 0, height: 0, row: 28, detail: 320 });

  const { rows: all, left } = held ?? view;
  const rows = useFiltered(all, { ...filter, text: sought });
  const filtered = sought.trim() !== "" || filter.kinds.length > 0 || filter.direction !== "all";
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
    // In a low pane an open row takes what there is, down to a third of what it likes.
    const next = { top: el.scrollTop, height: el.clientHeight, row, detail: el.clientHeight ? Math.min(most, Math.max(most / 3, el.clientHeight - row)) : most };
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
    // Back at the newest with nothing open: it follows again, unless the person stopped it or is on a row with the keyboard.
    else if (top === 0 && held && !held.asked && opened === null && !scroller.current?.querySelector("button[data-place]:focus-visible")) setHeld(null);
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
    if (held && !held.asked && (el?.scrollTop ?? 0) === 0) {
      setHeld(null);
      // The row goes with those that come: the arrows go on from the list.
      el?.focus({ preventScroll: true });
    }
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
    if (!button && e.target !== scroller.current) return;
    e.preventDefault();
    const next = scroller.current?.querySelectorAll<HTMLElement>("button[data-place]") ?? [];
    if (!button) return next[0]?.focus();
    [...next][[...next].indexOf(button) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  };

  const save = () => {
    const shown = rows.filter((r): r is LiveMessage => r.dir !== "note");
    // Lines of JSON stay as they came; an event also has its time, type and id.
    const plain = !sends && shown.every((m) => m.kind === undefined && m.id === undefined);
    const lines = shown.map((m) => (plain ? m.text : JSON.stringify({ at: new Date(m.at).toISOString(), ...(sends ? { direction: m.dir === "in" ? "received" : "sent" } : {}), type: m.kind, id: m.id, ...(m.file === undefined ? {} : { file: m.file }), ...(m.binary ? { format: "base64" } : {}), ...(m.asWritten ? { asWritten: true, format: m.asWritten } : {}), text: m.text })));
    download([lines.map((l) => `${l}\n`).join("")], fileNameOf(from.url, []).replace(/\.[^.]*$/, ".jsonl"), "application/x-ndjson");
  };

  const typesLabel = filter.kinds.length === 0 ? t(($) => $.live.types) : filter.kinds.map((k) => k || t(($) => $.live.noType)).join(", ");
  const following = held === null;
  const followLabel = following ? t(($) => $.live.pause) : t(($) => $.live.resume);
  // A held list does not get the rows that say what became of the connection: they show below it.
  const last = held?.rows.at(-1)?.n ?? 0;
  const news = !held || view.state === "open" || view.state === "connecting" ? [] : view.rows.slice(view.state === "over" ? -1 : -2).filter((r): r is LiveNote => r.dir === "note" && r.n > last);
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
        {fresh > 0 ? (
          <Button
            size="small"
            appearance="secondary"
            onClick={() => {
              followAgain();
              // The button goes with the click.
              scroller.current?.focus({ preventScroll: true });
            }}
          >
            {t(($) => $.live.new, { count: fresh, n: fmt.count(fresh) })}
          </Button>
        ) : null}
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
      <div className="-mx-inset-lg flex min-h-0 flex-1 flex-col">
        {empty}
        <div ref={scroller} tabIndex={-1} role="log" aria-live="off" aria-label={t(($) => $.live.messages)} hidden={empty !== null} onScroll={onScroll} onKeyDown={onKeyDown} onFocus={(e) => e.target.matches("button[data-place]") && hold(false)} className={cn("min-h-0 flex-1 overflow-x-hidden overflow-y-auto", focusRing, "-outline-offset-2")} style={{ overflowAnchor: "none" }}>
          <div className="relative" style={{ height: topOf(rows.length) }}>
            {drawn.map((i) => {
              const r = at(i);
              return (
                <div key={r.n} className="absolute inset-x-0" style={{ top: topOf(i) }}>
                  {r.dir === "note" ? <Note row={r} height={size.row} /> : <Message row={r} height={size.row} open={r.n === opened} onToggle={() => toggle(r.n)} />}
                  {r.dir !== "note" && r.n === opened ? (
                    <div className="flex flex-col gap-stack-xs overflow-auto border-b border-border-subtle bg-layer-alt px-inset-lg py-stack-sm" style={{ height: size.detail }} data-testid="message-open">
                      <Opened row={r} client={client} connId={connId} query={query} from={from} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {news.length > 0 ? (
        <div className="-mx-inset-lg shrink-0 border-t border-border-subtle" data-testid="live-news">
          {news.toReversed().map((r) => (
            <Note key={r.n} row={r} height={size.row} />
          ))}
        </div>
      ) : null}
      {/* The sentence of a lost WebSocket is ours: the server's own words stand here. */}
      {view.closed?.ended === "lost" && view.closed.why && view.answer?.closeCode !== undefined ? (
        <p className="shrink-0 text-caption-1 wrap-anywhere text-fg-muted" data-testid="lost-why">
          {view.closed.why}
        </p>
      ) : null}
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
  const start = shownText(row, START);
  const kind = row.binary || row.file !== undefined ? t(($) => $.websocket.binary) : row.kind?.slice(0, START);
  return (
    <button type="button" data-place aria-expanded={open} style={{ height }} className={cn(ROW, focusRing, "-outline-offset-2", open ? "bg-selected" : "hover:bg-hover")} onClick={onToggle}>
      <Icon icon={row.dir === "in" ? ArrowDownload : ArrowUpload} size="sm" tone={row.dir === "in" ? "inherit" : "accent"} label={row.dir === "in" ? t(($) => $.live.received) : t(($) => $.live.sent)} />
      <span className="shrink-0 font-mono text-caption-1 text-fg-muted">{clock(row.at)}</span>
      {kind ? (
        <span className="max-w-panel-xs shrink-0 truncate" title={kind}>
          <Badge variant="neutral">{kind}</Badge>
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate font-mono text-caption-1" title={start}>
        {start}
      </span>
      {row.asWritten ? null : <span className="shrink-0 font-mono text-caption-1 text-fg-muted">{fmt.bytes(row.bytes)}</span>}
    </button>
  );
}

function Note({ row, height }: { row: LiveNote; height: number }) {
  const { t } = useTranslation("api");
  const words = useEndWords();
  const { what } = row;
  const bad = what.kind === "broke" || what.kind === "failed" || (what.kind === "closed" && endKind(what.closed, what.answer) !== "ended");
  const text =
    what.kind === "closed"
      ? words(what.closed, what.answer)
      : what.kind === "failed"
        ? what.error.title
        : what.kind === "broke"
          ? t(($) => $.live.broke, { why: what.why })
          : what.kind === "opened"
            ? what.subprotocol
              ? t(($) => $.websocket.connectedWith, { url: what.url, subprotocol: what.subprotocol })
              : t(($) => $.live.connectedTo, { url: what.url })
          : what.after === undefined
            ? t(($) => $.live.attempt, { attempt: what.attempt, most: MOST_ATTEMPTS })
            : t(($) => $.live.attemptAfter, { attempt: what.attempt, most: MOST_ATTEMPTS, id: what.after });
  return (
    <div style={{ height }} className={ROW} data-testid="live-note">
      <Icon icon={what.kind === "opened" ? PlugConnected : what.kind === "reconnecting" ? ArrowClockwise : bad ? ErrorCircle : DismissCircle} size="sm" tone={bad ? "danger" : "inherit"} />
      <span className="shrink-0 font-mono text-caption-1 text-fg-muted">{clock(row.at)}</span>
      <span className={`min-w-0 flex-1 truncate text-body-1 ${bad ? "text-danger-fg" : "text-fg-muted"}`} title={text}>
        {text}
      </span>
    </div>
  );
}

/** BodyView reads its source again whenever the object changes, so it is made once for each message. */
function Opened({ row, from, ...rest }: { row: LiveMessage; from: { url: string; environment: string }; client: MightyClient; connId: string; query: ValueQuery }) {
  const { t } = useTranslation("api");
  const [out] = useState(() => messageSource(row, from));
  const id = row.id ? t(($) => $.live.eventId, { id: row.id }) : row.asWritten ? t(($) => $.websocket.asWritten) : null;
  if (row.file !== undefined) return <p className="text-body-1 wrap-anywhere">{t(($) => $.websocket.fileSent, { name: row.file })}</p>;
  return <BodyView fits out={out} about={id ? <span title={id}>{id}</span> : null} {...rest} />;
}
