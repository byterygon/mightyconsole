// Small parts the NATS screens share: a fact of a DescriptionList and a usage bar against a limit
// (the Server's JetStream account, a stream's limits), the time head of a newest-first table.
import type { ReactNode } from "react";
import { DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { Progress } from "@/components/ui/progress";
import { TableHead } from "@/components/ui/table";
import { ArrowSortDown } from "@/lib/icons";
import { useTranslation } from "react-i18next";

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

export function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails>{children}</DescriptionListDetails>
    </DescriptionListItem>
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
