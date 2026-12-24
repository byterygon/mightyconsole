// Small parts the Docker screens share: an action whose failure stays on the page or in the dialog
// that sent it (guidelines §4.9), a time (§4.12) and a text that may be cut (§4.4).
import { useCallback, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AccessNotice, useRefusals } from "@/app/access-ui";
import { approvalIdOf } from "@/app/confirmations";
import { gutterTable } from "@/app/page";
import { ErrorReference, ErrorState } from "@/app/states";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RelativeTime } from "@/components/ui/relative-time";
import { TableBody, TableVirtualBody } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormat } from "@/i18n/format";
import { i18n } from "@/i18n/i18n";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import type { DescribedError } from "../types";
import { type ContainerVerb, fmt, imageLabel, verbDone, verbFailed } from "./format";

/** What a verb is sent for: the id the server takes, and the name a person knows. */
export interface ActionTarget {
  id: string;
  name: string;
}

export interface Failure {
  title: string;
  /** Each object that failed with Docker's reason; the name is left out where the title says it. */
  items: readonly { name?: string; error: string }[];
  /** The call itself failed: no object has a result. */
  cause?: DescribedError;
}

/** Several targets are always containers: the other kinds are removed one at a time. */
const nameOf = (targets: readonly ActionTarget[]) => (targets.length === 1 ? targets[0]!.name : i18n.t(($) => $.count.container, { ns: "docker", count: targets.length }));

/**
 * Runs a verb on Docker objects: which one runs, and the last failure until the next try or
 * `clear`. A page and a dialog on it take one each, so a failure shows where it happened.
 */
export function useDockerAction(note: (e: unknown) => DescribedError) {
  const [busy, setBusy] = useState<ContainerVerb | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  /** The results and the targets that failed, or `null` when the call itself failed. */
  const run = async <R extends { error?: string }>(verb: ContainerVerb, targets: readonly ActionTarget[], call: () => Promise<readonly R[]>): Promise<{ results: readonly R[]; failed: ActionTarget[] } | null> => {
    setBusy(verb);
    setFailure(null);
    try {
      const results = await call();
      // The server answers in the order of the request.
      const failed = targets.flatMap((target, i) => (results[i]?.error === undefined ? [] : [{ target, error: results[i].error }]));
      const done = targets.length - failed.length;
      if (failed.length > 0) {
        setFailure({
          title: done > 0 ? i18n.t(($) => $.toast.partly, { ns: "docker", done: verbDone(verb, i18n.t(($) => $.count.container, { ns: "docker", count: done })), failed: failed.length }) : verbFailed(verb, nameOf(targets)),
          items: failed.map((f) => (targets.length === 1 ? { error: f.error } : { name: f.target.name, error: f.error })),
        });
      }
      return { results, failed: failed.map((f) => f.target) };
    } catch (e) {
      // The person closed the server's own question: nothing was sent.
      if (approvalIdOf(e) !== null) return null;
      const cause = note(e);
      setFailure({
        title: verbFailed(verb, nameOf(targets)),
        items: [{ ...(targets.length === 1 ? {} : { name: fmt().list(targets.map((x) => x.name)) }), error: [cause.title, cause.description].filter(Boolean).join(" ") }],
        cause,
      });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const clear = useCallback(() => setFailure(null), []);
  return { busy, failure, run, clear };
}

/** Failures listed before the list scrolls inside the alert. */
const UNSCROLLED = 6;

/** Which objects an action failed on, and why, with a way to dismiss it. */
export function FailureAlert({ failure, onClose }: { failure: Failure | null; onClose(): void }) {
  const { t } = useTranslation("errors");
  const refuse = useRefusals();
  if (failure === null) return null;
  const refusal = failure.cause?.denied ? refuse(failure.cause.denied) : null;
  if (refusal) return <AccessNotice refusal={refusal} onClose={onClose} />;
  const unreachable = failure.cause?.code === "Unavailable" && !failure.cause.kind;
  const scrolls = failure.items.length > UNSCROLLED;
  return (
    <Alert intent="danger" onDismiss={onClose}>
      <AlertTitle>{failure.title}</AlertTitle>
      <AlertDescription>
        <ul className={cn("m-0 flex list-none flex-col gap-stack-xs p-0", scrolls && ["max-h-panel-xs overflow-y-auto", focusRing])} {...(scrolls ? { tabIndex: 0, "aria-label": failure.title } : {})}>
          {failure.items.map((item, i) => (
            <li key={item.name ?? i} className="wrap-anywhere">
              {item.name ? <span className="font-mono text-code">{item.name}: </span> : null}
              {unreachable ? t(($) => $.unreachable) : <span {...(failure.cause && failure.cause.code === undefined ? {} : { lang: "en" })}>{item.error}</span>}
            </li>
          ))}
        </ul>
        {failure.cause ? <ErrorReference error={failure.cause} /> : null}
      </AlertDescription>
    </Alert>
  );
}

/** What to do about a failed read, for the causes that have an answer; the others keep the server's own message as the headline. */
export function readAdvice(error: DescribedError, host: string): string | null {
  if (error.hop || error.denied) return null;
  if (error.kind === "Forbidden") return i18n.t(($) => $.advice.forbidden, { ns: "docker", host });
  if (error.kind !== "Connect") return null;
  // The server has no kind for a timeout: its messages end in "within 30 s".
  return /within \d+ s$/.test(error.title) ? i18n.t(($) => $.advice.slow, { ns: "docker", host }) : i18n.t(($) => $.advice.connect, { ns: "docker", host });
}

/**
 * A list that could not be read: what failed and what to do (guidelines §4.10), or, over the rows of
 * the last good read (`at`), from when they are.
 */
export function ReadError({ error, title, host, at, onRetry }: { error: DescribedError; title: string; host: string; at: number | null; onRetry(): void }) {
  const { t } = useTranslation("common");
  const { t: te } = useTranslation("errors");
  const f = useFormat();
  const advice = readAdvice(error, host);
  const box = useRef<HTMLDivElement>(null);
  // Retry worked and is gone: the focus goes to the screen's selected tab, or to the panel this stood in.
  useLayoutEffect(() => {
    const own = box.current!;
    return () => {
      if (!own.contains(document.activeElement)) return;
      const around: HTMLElement[] = [];
      for (let e = own.parentElement; e; e = e.matches("[role=tabpanel]") ? null : e.parentElement) around.push(e);
      queueMicrotask(() => {
        if (document.activeElement !== document.body || !around.at(-1)?.isConnected) return;
        const tab = around.filter((e) => e.isConnected).map((e) => e.querySelector<HTMLElement>("[role=tab][aria-selected=true]")).find((e) => e !== null);
        (tab ?? around.at(-1))?.focus();
      });
    };
  }, []);
  return (
    <div ref={box} className="shrink-0 px-inset-lg pt-stack-md">
      {at === null || error.denied ? (
        <ErrorState error={error} onRetry={onRetry} {...(advice === null ? {} : { title, advice })} />
      ) : (
        <Alert intent="danger">
          <AlertTitle>{t(($) => $.autoRefresh.failed, { time: f.time(new Date(at)) })}</AlertTitle>
          <AlertDescription>
            {error.code === "Unavailable" && !error.kind ? te(($) => $.unreachable) : <span {...(error.code === undefined ? {} : { lang: "en" })}>{error.title}</span>}
            <ErrorReference error={error} />
          </AlertDescription>
          <AlertActions>
            <Button appearance="secondary" size="small" onClick={onRetry}>
              {t(($) => $.action.retry)}
            </Button>
          </AlertActions>
        </Alert>
      )}
    </div>
  );
}

/** Rows past which a list draws only the ones in view. */
const VIRTUAL_FROM = 200;

/** Whether a list draws only the rows in view: its times are then without a tooltip each. */
export const isLong = (rows: readonly unknown[]) => rows.length > VIRTUAL_FROM;

/** `12 of 48 containers`, at the end of a filtered list's footer. */
export function Matched({ children }: { children: ReactNode }) {
  return <span className="ms-auto tabular-nums">{children}</span>;
}

/** A list's rows; a `long` list has only the ones in view in the page. `render` gives a keyed TableRow. */
export function ListBody<T>({ rows, long = isLong(rows), render }: { rows: readonly T[]; long?: boolean; render(row: T): ReactElement }) {
  return long ? <TableVirtualBody count={rows.length} renderRow={(i) => render(rows[i]!)} /> : <TableBody>{rows.map(render)}</TableBody>;
}

/**
 * The Table of a list whose columns keep their widths while rows come into view (`listWidths`): the
 * widths follow the Table's own, without its scrollbar.
 */
export const listTable = { className: cn("@container min-h-0 flex-1", gutterTable), tableClassName: "table-fixed" } as const;

/** A cell whose text may be cut: it runs up to the next column, which has a gap of its own. */
export const cutCell = "pe-[var(--by-border-width-0)]";

// The list's width beside the tree in a 1280 and in a 1920 px window.
const NARROW_LIST = 918;
const WIDE_LIST = 1558;

/** The least width of the name column, about 12 characters: a list narrower than that scrolls. */
const NAME_MIN = 134;

/**
 * Props for each TableHead of a `listTable`, from its width in px in a narrow and in a wide list; it
 * grows with the list between the two. `name` takes the rest. It has a width too, because the
 * spacer rows of TableVirtualBody span columns that would share a width left over.
 */
export function listWidths<K extends string>(columns: Record<K, readonly [narrow: number, wide: number]>): Record<K | "name", { style: { width: string } }> {
  const width = ([narrow, wide]: readonly [number, number]) => `clamp(${narrow}px, ${narrow}px + (100cqi - ${NARROW_LIST}px) * ${(wide - narrow) / (WIDE_LIST - NARROW_LIST)}, ${wide}px)`;
  const all = Object.values<readonly [number, number]>(columns);
  const sum = all.reduce(([n, w], c) => [n + c[0], w + c[1]] as const, [0, 0] as const);
  const heads = Object.entries<readonly [number, number]>(columns).map(([key, c]) => [key, { style: { width: width(c) } }]);
  return { ...Object.fromEntries(heads), name: { style: { width: `max(${NAME_MIN}px, 100cqi - ${width(sum)})` } } };
}

/** Whether a list's Table (the ref goes on it) is narrower than halfway from the narrow to the wide list. */
export function useNarrowList(): [(element: HTMLElement | null) => (() => void) | undefined, boolean] {
  const [narrow, setNarrow] = useState(false);
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      // 0 is a hidden tab: it keeps what it showed.
      if (element.clientWidth > 0) setNarrow(element.clientWidth < (NARROW_LIST + WIDE_LIST) / 2);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, narrow];
}

/** A menu item's words, with the reason under them while it is off: the arrow keys and a screen reader reach it. */
export function MenuText({ children, reason }: { children: ReactNode; reason: string | null }) {
  if (reason === null) return <>{children}</>;
  return (
    <span className="flex flex-col gap-stack-xs py-stack-xs">
      {children}
      <span className="text-caption-1 text-fg-muted">{reason}</span>
    </span>
  );
}

const TIME_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * "3 days ago", the date, year and zone in its tooltip; a dash without a time (Docker's zero time is
 * the year 1). A tooltip and a timer per row are slow in thousands of rows: `many` puts the absolute
 * time in the browser's own title instead.
 */
export function When({ ms, many = false }: { ms: number; many?: boolean }) {
  if (!(ms > 0)) return <>—</>;
  const now = Date.now();
  // A host whose clock is ahead: "now", never "in 5 s".
  if (!many) return <RelativeTime date={ms} timeZone={TIME_ZONE} {...(ms > now ? { now: ms } : {})} />;
  return (
    <span title={new Intl.DateTimeFormat(fmt().locale, { dateStyle: "medium", timeStyle: "long" }).format(ms)}>
      <RelativeTime date={ms} timeZone={TIME_ZONE} tooltip={false} now={Math.max(ms, now)} />
    </span>
  );
}

/**
 * A text on one line: when it is cut (or `children` say less than `text`), the whole text is in a
 * tooltip on hover and focus. A link inside takes the focus itself (`link`). `more`: `text` says more
 * than `children` even when nothing is cut, so the tooltip is there on hover, or on focus too.
 */
export function FullText({ text, children = text, link = false, more, className }: { text: string; children?: ReactNode; link?: boolean; more?: "hover" | "focus"; className?: string }) {
  const [cut, setCut] = useState(false);
  const measure = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return undefined;
      const check = () => setCut([element, ...element.querySelectorAll("*")].some((e) => e.scrollWidth > e.clientWidth));
      check();
      if (typeof ResizeObserver === "undefined") return undefined;
      const observer = new ResizeObserver(check);
      observer.observe(element);
      return () => observer.disconnect();
    },
    [text], // eslint-disable-line react-hooks/exhaustive-deps -- another text is measured again
  );
  const hidden = cut || more === "focus" || (typeof children === "string" && children !== text);
  return (
    <Tooltip disabled={!hidden && more === undefined}>
      <TooltipTrigger render={<span ref={measure} className={cn("block min-w-0 truncate", hidden && !link && focusRing, className)} {...(hidden && !link ? { tabIndex: 0 } : {})} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent className="whitespace-pre-line wrap-anywhere">{text}</TooltipContent>
    </Tooltip>
  );
}

/** An image reference on one line: the registry and path are cut first, then the name, never the tag. The whole one, with its digest, is in the tooltip. */
export function ImageText({ image, link }: { image: string; /** Makes the text a link. */ link?: (text: ReactNode) => ReactNode }) {
  const label = imageLabel(image);
  const name = label.lastIndexOf("/") + 1;
  const colon = label.lastIndexOf(":");
  const tag = colon > name ? colon : label.length;
  const text = (
    <>
      {name > 0 ? <span className="min-w-[var(--by-border-width-0)] shrink-10000 truncate">{label.slice(0, name)}</span> : null}
      <span className="min-w-inline-lg truncate">{label.slice(name, tag)}</span>
      {tag < label.length ? <span className="max-w-full shrink-0 truncate">{label.slice(tag)}</span> : null}
    </>
  );
  return (
    <FullText text={image} link={link !== undefined} {...(label === image ? {} : { more: "focus" })} className="flex">
      {link ? link(text) : text}
    </FullText>
  );
}
