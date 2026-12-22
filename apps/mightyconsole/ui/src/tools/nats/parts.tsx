// Small parts the NATS screens share: a fact of a DescriptionList and a usage bar against a limit
// (the Server's JetStream account, a stream's limits), the time head of a newest-first table, a
// JetStream time as a relative one, what a tab shows when its object no longer exists,
// and a form sheet's warning that what it edits changed meanwhile.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { EmptyState, EmptyStateActions, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Progress } from "@/components/ui/progress";
import { RelativeTime } from "@/components/ui/relative-time";
import { TableHead } from "@/components/ui/table";
import { ArrowSortDown } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import type { DescribedError } from "@/tools/types";
import { formatUs } from "./format";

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
export function Gone({ name, onBack }: { name: string; onBack(): void }) {
  const { t } = useTranslation("nats");
  return (
    <EmptyState className="m-auto" role="status">
      <EmptyStateTitle render={<p />}>{t(($) => $.gone.title, { name })}</EmptyStateTitle>
      <EmptyStateActions>
        <Button appearance="primary" onClick={onBack}>
          {t(($) => $.gone.back)}
        </Button>
      </EmptyStateActions>
    </EmptyState>
  );
}

/** One usage bar: "Storage 1.9 GiB / 10 GiB"; unlimited shows the use alone. */
export function Usage({ label, used, limit, format }: { label: string; used: number; limit: number | undefined; format: (n: number) => string }) {
  const { t } = useTranslation("nats");
  const limited = limit !== undefined && limit > 0;
  const pct = limited ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div className="flex flex-col gap-stack-xs">
      <div className="flex items-baseline justify-between gap-inline-md text-body-1">
        <span className="text-fg">{label}</span>
        <span className="tabular-nums text-fg-muted">{limited ? `${format(used)} / ${format(limit)}` : t(($) => $.value.usedNoLimit, { used: format(used) })}</span>
      </div>
      <Progress aria-label={label} value={limited ? pct : 0} variant={pct >= 90 ? "danger" : pct >= 75 ? "warning" : "accent"} />
    </div>
  );
}
