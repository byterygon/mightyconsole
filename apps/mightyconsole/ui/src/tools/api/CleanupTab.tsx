// Clean up (DOC-30 §3.17.4; mockup o-cleanup): my requests that are not in the spec any more, or
// that I have not touched for 90 days, to delete in bulk. Only mine: samples and other people's
// requests are never listed. The server keeps no "last opened" time (DOC-30 OQ 164), so the age
// is when a request was last changed.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Page, PageFooter, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState } from "@/app/states";
import { type SortTab, columnWidths, useTableSort } from "@/app/table-prefs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { RelativeTime } from "@/components/ui/relative-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiItemSummary } from "@/gen/api";
import { Delete } from "@/lib/icons";
import type { TabProps } from "../types";
import { reloadItems, useApiState } from "./state";

/** Not changed for this long. */
export const STALE_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

export type Why = "notInSpec" | "stale";

/** My requests worth a look, and why; not in the spec wins over age. */
export function candidates(items: readonly ApiItemSummary[], now: number): { item: ApiItemSummary; why: Why }[] {
  return items.flatMap((item): { item: ApiItemSummary; why: Why }[] => {
    if (item.kind !== "request") return [];
    if (item.endpoint && item.fit.match.state === "notInSpec") return [{ item, why: "notInSpec" }];
    return now - item.updatedAt > STALE_DAYS * DAY ? [{ item, why: "stale" }] : [];
  });
}

export function CleanupTab({ profile, connId, client, tab, note, navigate }: TabProps) {
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const rows = useMemo(() => candidates(state.items, Date.now()), [state.items]);
  const sort = useTableSort<{ item: ApiItemSummary; why: Why }>({ tab, navigate } satisfies SortTab, "cleanup", {
    name: (r) => r.item.name,
    endpoint: (r) => [r.item.method, r.item.path].filter(Boolean).join(" "),
    why: (r) => (r.why === "notInSpec" ? 0 : 1),
    changed: (r) => r.item.updatedAt,
  });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const picked = rows.filter((r) => chosen.includes(r.item.id));
  const toggle = (id: string, on: boolean) => setChosen(on ? [...chosen, id] : chosen.filter((c) => c !== id));
  const remove = async () => {
    setBusy(true);
    setFailed(null);
    try {
      for (const r of picked) await client.api.requests.delete({ connId, id: r.item.id });
      setChosen([]);
    } catch (e) {
      setFailed(note(e).title);
    } finally {
      await reloadItems(client, connId).catch(() => undefined);
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title={t(($) => $.cleanup.title, { name: profile.name })}
        subtitle={t(($) => $.cleanup.subtitle, { days: STALE_DAYS })}
        actions={
          <Button appearance="subtle" disabled={picked.length === 0} onClick={() => setConfirming(true)}>
            <Icon icon={Delete} /> {t(($) => $.cleanup.delete, { count: picked.length })}
          </Button>
        }
      />
      <PageRegion className="overflow-auto">
        {failed ? (
          <p role="alert" className="p-inset-lg text-body-1 text-danger-fg">
            {failed}
          </p>
        ) : null}
        {rows.length === 0 ? <p className="p-inset-lg text-body-1 text-fg-muted">{t(($) => $.cleanup.none)}</p> : null}
        {rows.length > 0 ? (
          <Table aria-label={t(($) => $.cleanup.table)} {...columnWidths("api.cleanup")}>
            <TableHeader>
              <TableRow>
                <TableHead resizable={false} className="w-control-sm">
                  <Checkbox
                    aria-label={t(($) => $.cleanup.all)}
                    checked={picked.length === rows.length}
                    indeterminate={picked.length > 0 && picked.length < rows.length}
                    onCheckedChange={(on) => setChosen(on === true ? rows.map((r) => r.item.id) : [])}
                  />
                </TableHead>
                <TableHead {...sort.head("name")}>{t(($) => $.cleanup.name)}</TableHead>
                <TableHead {...sort.head("endpoint")}>{t(($) => $.cleanup.endpoint)}</TableHead>
                <TableHead {...sort.head("why")}>{t(($) => $.cleanup.why)}</TableHead>
                <TableHead {...sort.head("changed")}>{t(($) => $.cleanup.changed)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sort.rows(rows).map(({ item, why }) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <Checkbox aria-label={t(($) => $.cleanup.pick, { name: item.name })} checked={chosen.includes(item.id)} onCheckedChange={(on) => toggle(item.id, on === true)} />
                  </TableCell>
                  <TableCell>{item.name}</TableCell>
                  <TableCell className="font-mono text-caption-1">{[item.method, item.path].filter(Boolean).join(" ")}</TableCell>
                  <TableCell>
                    <Badge variant={why === "notInSpec" ? "warning" : "neutral"} appearance="tint">
                      {why === "notInSpec" ? t(($) => $.cleanup.notInSpec) : t(($) => $.cleanup.stale, { days: STALE_DAYS })}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-fg-muted">
                    <RelativeTime date={item.updatedAt} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
      <PageFooter>{t(($) => $.cleanup.footer)}</PageFooter>
      <AlertDialog open={confirming} onOpenChange={(o) => !o && !busy && setConfirming(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.cleanup.confirmTitle, { count: picked.length })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.cleanup.confirmLine)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" loading={busy} onClick={() => void remove()}>
              {t(($) => $.cleanup.delete, { count: picked.length })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
