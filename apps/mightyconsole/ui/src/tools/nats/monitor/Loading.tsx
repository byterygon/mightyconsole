// The Monitor before its first snapshot (mockup frame st-loading): five skeleton tiles where the
// totals will be, the grid's columns over skeleton rows, and a line saying what it waits for. No
// number is drawn before the first good tick (TSK-287): a skeleton says "not known yet".
import { useTranslation } from "react-i18next";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/cn";

export function KpiSkeleton() {
  const { t } = useTranslation("nats");
  return (
    <div role="group" aria-busy="true" aria-label={t(($) => $.monitor.kpis)} className="grid grid-cols-5 gap-inline-md">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-stack-xs rounded-lg border border-border-subtle px-inset-md py-inset-sm">
          <Skeleton variant="text" className="w-3/5" />
          <Skeleton variant="text" className="h-control-xs w-2/5" />
        </div>
      ))}
    </div>
  );
}

const WIDTHS = ["w-24", "w-16", "w-28", "w-20", "w-14", "w-24"] as const;

export function LoadingGrid({ profile }: { profile: string }) {
  const { t } = useTranslation("nats");
  // [key, heading, right-aligned]
  const heads = [
    ["status", t(($) => $.monitor.col.status), false],
    ["stream", t(($) => $.term.streamTitle), false],
    ["messages", t(($) => $.term.messagesTitle), true],
    ["bytes", t(($) => $.term.bytesTitle), true],
    ["inflow", t(($) => $.monitor.col.inflow), true],
    ["limit", t(($) => $.monitor.col.highestLimit), false],
    ["last", t(($) => $.monitor.col.lastMessage), false],
    ["replicas", t(($) => $.monitor.col.replicas), true],
  ] as const;
  return (
    <>
      <Table size="small" aria-busy="true" aria-label={t(($) => $.monitor.loading)} className="min-h-0 flex-1" tableClassName="[&_td]:px-inline-sm [&_th]:px-inline-sm">
        <TableHeader>
          <TableRow>
            {heads.map(([key, label, end]) => (
              <TableHead key={key} {...(end ? { align: "end" as const } : {})} className="text-caption-1 font-semibold text-fg-muted">
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {WIDTHS.map((w, i) => (
            <TableRow key={i}>
              {heads.map(([key, , end]) => (
                <TableCell key={key} {...(end ? { align: "end" as const } : {})}>
                  <Skeleton variant="text" className={cn(key === "stream" ? w : "w-12", end && "ms-auto")} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <footer className="flex shrink-0 items-center gap-inline-md border-t border-border-subtle px-inset-lg py-stack-sm text-caption-1 text-fg-muted">{t(($) => $.monitor.asking, { profile })}</footer>
    </>
  );
}
