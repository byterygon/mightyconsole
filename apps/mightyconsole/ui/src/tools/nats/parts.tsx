// Small parts the NATS screens share: a fact of a DescriptionList, a usage meter against a limit
// (the Server's JetStream account, a stream's limits), the time head of a newest-first table, a
// JetStream time as a relative one, the empty states (nothing yet, nothing found, no longer exists; the
// inline one is EmptyPart in app/states), the width under which a table leaves columns out, and a form
// sheet's warning that what it edits changed meanwhile.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Meter } from "@/components/ui/meter";
import { RelativeTime } from "@/components/ui/relative-time";
import { Stat, StatDescription, StatLabel, StatValue } from "@/components/ui/stat";
import { TableHead } from "@/components/ui/table";
import { LinkButton } from "@/app/page";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ArrowSortDown, ChevronRight, ErrorCircle, type IconDefinition, Search, Warning } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import type { DescribedError, LinkEvent, TabPlace } from "@/tools/types";
import { formatPercent, formatUs } from "./format";
import type { NearLimit } from "./monitor/rules";

/** The time column of a table whose rows only come newest first: the arrow without a sort button. */
export function NewestFirstHead({ className, children }: { className: string; children: ReactNode }) {
  return (
    <TableHead className={className} sort="descending">
      <span className="inline-flex max-w-full items-center gap-inline-xs">
        <span className="truncate">{children}</span>
        <Icon icon={ArrowSortDown} size="sm" className="shrink-0 text-fg" />
      </span>
    </TableHead>
  );
}

/** Above a form sheet's body: what it edits changed after it opened. Reload takes the new values. */
export function ChangedMeanwhile({ title, onReload }: { title: string; onReload(): void }) {
  const { t } = useTranslation("nats");
  return (
    <Alert intent="warning" layout="banner">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{t(($) => $.streamForm.changedDetail)}</AlertDescription>
      <AlertActions>
        <Button appearance="secondary" size="small" onClick={onReload}>
          {t(($) => $.streamForm.reload)}
        </Button>
      </AlertActions>
    </Alert>
  );
}

export function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children}</DescriptionListDetails>
    </DescriptionListItem>
  );
}

/**
 * "3 days ago" for a JetStream time (microseconds since the epoch), the absolute time in its tooltip;
 * nothing without one. A past time never reads "in 5 s" when the server's clock is ahead of this
 * one: it is "now" until this clock reaches it. `future` is for a time that may lie ahead (an
 * expiry). `many` is for a list that can hold thousands of rows: a tooltip and a timer per row make
 * those ten times slower to draw, so the absolute time is the browser's own title.
 */
export function Ago({ us, many = false, future = false }: { us: number | undefined; many?: boolean; future?: boolean }) {
  const ms = us === undefined || us <= 0 ? null : us / 1000;
  const wait = ms === null || future ? 0 : ms - Date.now();
  const [checks, setChecks] = useState(0);
  useEffect(() => {
    if (many || wait <= 0) return undefined;
    const timer = setTimeout(() => setChecks((n) => n + 1), Math.min(wait, 60_000));
    return () => clearTimeout(timer);
  }, [many, ms, wait > 0, checks]); // eslint-disable-line react-hooks/exhaustive-deps
  if (us === undefined || ms === null) return null;
  if (!many) return <RelativeTime date={ms} {...(wait > 0 ? { now: ms } : {})} />;
  return (
    <span title={formatUs(us)}>
      <RelativeTime date={ms} now={wait > 0 ? ms : Date.now()} tooltip={false} />
    </span>
  );
}

/** Whether the server said one of `resources` does not exist; a closed connection is `NotFound` too. */
export function isMissing(error: DescribedError | null, ...resources: string[]): boolean {
  return error?.kind === "NotFound" && error.resource !== undefined && resources.includes(error.resource);
}

/** Reads again when a tab in the gone state is shown: its object may have been created again. */
export function useReloadWhenShown(gone: boolean, active: boolean, load: () => Promise<void>): void {
  const was = useRef(active);
  useEffect(() => {
    const shown = active && !was.current;
    was.current = active;
    if (shown && gone) void load();
  }, [active, gone, load]);
}

/** The object of a tab was deleted, here or elsewhere (guidelines §4.10, "Gone"): its name and the way back. */
export function Gone({ name, back: label, onBack }: { name: string; back?: string; onBack(event: LinkEvent): void }) {
  const { t } = useTranslation("nats");
  const back = useRef<HTMLButtonElement>(null);
  // Deleted from here: the menu that opened the dialog is off now, so the closed dialog has nothing
  // to give the focus back to, and it would be lost.
  useEffect(() => {
    if (!document.querySelector("[role=alertdialog]")) return undefined;
    let left = 20;
    const timer = setInterval(() => {
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (lost && !document.querySelector("[role=alertdialog]") && back.current?.checkVisibility?.() !== false) back.current?.focus();
      else if (left-- > 0) return;
      clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <EmptyState className="m-auto" role="status">
      <EmptyStateTitle render={<p />}>{t(($) => $.gone.title, { name })}</EmptyStateTitle>
      <EmptyStateActions>
        <Button ref={back} appearance="primary" onClick={onBack}>
          {label ?? t(($) => $.gone.back)}
        </Button>
      </EmptyStateActions>
    </EmptyState>
  );
}

/** A list with nothing in it yet (guidelines §4.10): its icon, one line, and the action that fills it. */
export function FirstUse({ icon, title, hint, children }: { icon: IconDefinition; title: string; hint?: string; children?: ReactNode }) {
  return (
    <EmptyState className="m-auto">
      <EmptyStateIcon>
        <Icon icon={icon} />
      </EmptyStateIcon>
      <EmptyStateTitle render={<p />}>{title}</EmptyStateTitle>
      {hint ? <EmptyStateDescription>{hint}</EmptyStateDescription> : null}
      {children ? <EmptyStateActions>{children}</EmptyStateActions> : null}
    </EmptyState>
  );
}

/** Filters that match nothing: the way back is to clear them, never to create. */
export function NothingFound({ title, onClear }: { title: string; onClear(): void }) {
  const { t } = useTranslation("nats");
  return (
    <FirstUse icon={Search} title={title}>
      <Button appearance="secondary" onClick={onClear}>
        {t(($) => $.action.clearFilters)}
      </Button>
    </FirstUse>
  );
}

/** A table narrower than this (the tool list and the resource panel open) leaves its less used columns out. */
const NARROW_REM = 64;

/** Whether the element the ref is on is narrower than `rem`. */
export function useNarrow(rem = NARROW_REM): [(element: HTMLElement | null) => void, boolean] {
  const [narrow, setNarrow] = useState(false);
  const ref = useCallback((element: HTMLElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      // 0 is a hidden tab: it keeps what it showed.
      if (element.clientWidth > 0) setNarrow(element.clientWidth < rem * Number.parseFloat(getComputedStyle(document.documentElement).fontSize || "16"));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, narrow];
}

const TONE = { ok: "accent", warning: "warning", critical: "danger" } as const;

/** Where a percentage stands against the Monitor's Near a limit thresholds; `near` null: the rule is off. */
export function limitTone(percent: number, near: NearLimit | null): keyof typeof TONE {
  if (!near) return "ok";
  return percent >= near.critical ? "critical" : percent >= near.warning ? "warning" : "ok";
}

/** A usage's bar alone, for a card or a cell that writes the numbers itself. */
export function LimitMeter({ label, percent, tone, text, className }: { label: string; percent: number; tone: keyof typeof TONE; text: string; className?: string }) {
  return <Meter size="small" aria-label={label} value={Math.min(100, Math.max(0, percent))} getAriaValueText={() => text} intent={TONE[tone]} {...(className ? { className } : {})} />;
}

/**
 * One usage against its limit: "Storage 1.9 GiB / 10 GiB", the bar, "19 %"; without a limit the use
 * alone and no bar. `near` colours it and says "Near the limit". `aging` is a stream's Max age: at
 * its limit the stream does what it is set to do, so it is never coloured.
 */
export function Usage({ label, used, limit, format, near, aging = false }: { label: string; used: number | null; limit: number | undefined; format: (n: number) => string; near: NearLimit | null; aging?: boolean }) {
  const { t } = useTranslation("nats");
  const limited = limit !== undefined && limit > 0;
  const percent = limited ? ((used ?? 0) / limit) * 100 : 0;
  const tone = aging ? "ok" : limitTone(percent, near);
  const value = used === null ? "—" : format(used);
  const numbers = limited ? `${value} / ${format(limit)}` : t(($) => $.value.usedNoLimit, { used: value });
  const word = percent >= 100 ? (aging ? t(($) => $.usage.aging) : t(($) => $.usage.at)) : tone !== "ok" ? t(($) => $.usage.near) : null;
  return (
    <div className="flex min-w-0 flex-col gap-stack-xs">
      <div className="flex items-baseline justify-between gap-inline-md text-body-1">
        <span className="text-fg">{label}</span>
        <span className="min-w-0 truncate text-caption-1 tabular-nums text-fg-muted" title={numbers}>
          {numbers}
        </span>
      </div>
      {limited ? (
        <>
          <Meter aria-label={label} value={Math.min(100, percent)} getAriaValueText={() => (word ? `${numbers}, ${word}` : numbers)} intent={TONE[tone]} />
          <span className={cn("flex items-center gap-inline-xs text-caption-1 tabular-nums", tone === "critical" ? "text-danger-fg" : tone === "warning" ? "text-warning-fg" : "text-fg-muted")}>
            {tone !== "ok" ? <Icon icon={tone === "critical" ? ErrorCircle : Warning} size="xs" /> : null}
            {[formatPercent(percent), word].filter(Boolean).join(" · ")}
          </span>
        </>
      ) : null}
    </div>
  );
}

/** One number of a thing; with `open` the card is the way to the list of them: a tab of this page, or a `place`. */
export function SummaryCard({ label, value, full, caption, captionFull, open }: { label: string; value: ReactNode; full?: string | undefined; caption?: string | undefined; captionFull?: string | undefined; open?: { title: string; run(event: LinkEvent): void; place?: TabPlace } }) {
  return (
    <Stat
      size="sm"
      className={cn("rounded-lg border border-border-subtle bg-surface px-inset-sm py-inset-sm text-start", open && cn("cursor-pointer hover:bg-layer-alt", focusRing), open?.place && "flex text-fg hover:no-underline")}
      {...(open ? { render: open.place ? <LinkButton place={open.place} onOpen={open.run} title={open.title} /> : <button type="button" onClick={open.run} title={open.title} /> } : {})}
    >
      <StatLabel render={<span />} className="flex items-center gap-inline-xs text-caption-1">
        <span className="min-w-0 truncate">{label}</span>
        {open ? <Icon icon={ChevronRight} size="xs" className="ms-auto shrink-0" /> : null}
      </StatLabel>
      <StatValue render={<span />} title={full}>
        {value}
      </StatValue>
      {caption ? (
        <StatDescription render={<span />} className="truncate" title={captionFull ?? caption}>
          {caption}
        </StatDescription>
      ) : null}
    </Stat>
  );
}

/** A titled part of a stream's Info or Configuration: the title, a muted line beside it, an action at the end. */
export function Section({ title, note, action, className, children }: { title: string; note?: string | undefined; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn("flex min-w-0 flex-col gap-stack-sm", className)}>
      <div className="flex min-h-control-sm min-w-0 items-center gap-inline-md">
        <h3 className="shrink-0 text-body-1-strong text-fg">{title}</h3>
        {note ? (
          <span className="min-w-0 truncate text-body-1 text-fg-muted" title={note}>
            {note}
          </span>
        ) : null}
        {action ? <span className="ms-auto shrink-0">{action}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** One line of a list under a Section's title. */
export function SectionRow({ children }: { children: ReactNode }) {
  return <li className="flex min-h-control-md min-w-0 items-center gap-inline-md border-b border-border-subtle text-body-1 last:border-b-0">{children}</li>;
}
