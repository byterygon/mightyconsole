// Trash (mockup t-delete, a-page): the requests and folders I deleted, the latest first, to put back
// or to delete for good. The server deletes each for good 30 days after I did.
import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { NoticeContext, PageRegion, gutterTable } from "@/app/page";
import { EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import { columnWidths } from "@/app/table-prefs";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { RelativeTime } from "@/components/ui/relative-time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiTrashEntry } from "@/gen/api";
import { ArrowUndo, Delete, Folder } from "@/lib/icons";
import type { TabProps } from "../types";
import { PartBar } from "./page-parts";
import { reloadItems, useApiState } from "./state";
import { Method } from "./tree";

export function TrashTab({ connId, client, note }: TabProps) {
  const { t, i18n } = useTranslation("api");
  const notify = useContext(NoticeContext);
  const { items } = useApiState(connId);
  const [entries, setEntries] = useState<ApiTrashEntry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** What is asked to be deleted for good: one entry, or all of them. */
  const [asking, setAsking] = useState<ApiTrashEntry | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const day = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" });
  // Read again when my requests change: a delete in the tree, or an Undo, shows here at once.
  useEffect(() => {
    if (connId === null) return;
    let gone = false;
    client.api.trash
      .list({ connId })
      .then((list) => !gone && (setEntries(list.entries), setError(null)))
      .catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [client, connId, items]);
  if (connId === null) return null;
  const change = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await reloadItems(client, connId);
    } catch (e) {
      setError(e);
    } finally {
      setAsking(null);
      setBusy(false);
    }
  };
  const restore = (e: ApiTrashEntry) =>
    change(async () => {
      await client.api.trash.restore({ connId, ids: [e.id] });
      notify({ type: "success", title: t(($) => $.trash.restored, { name: e.name }) });
    });
  const what = (e: ApiTrashEntry) => (e.kind === "folder" ? t(($) => $.trash.folderHolds, { count: e.requests }) : e.path);

  return (
    <>
      <PartBar line={t(($) => $.trash.line)}>
        <Button appearance="subtle" disabled={busy || !entries || entries.length === 0} onClick={() => setAsking("all")}>
          <Icon icon={Delete} /> {t(($) => $.trash.empty)}
        </Button>
      </PartBar>
      <PageRegion className="overflow-auto">
        {error ? <ErrorState error={note(error)} /> : null}
        {!entries && !error ? <LoadingRows label={t(($) => $.trash.loading)} /> : null}
        {entries && entries.length === 0 ? <EmptyPart icon={Delete} title={t(($) => $.trash.none)} /> : null}
        {entries && entries.length > 0 ? (
          <Table aria-label={t(($) => $.trash.tab)} className={gutterTable} {...columnWidths("api.trash")}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.tree.name)}</TableHead>
                <TableHead>{t(($) => $.trash.holds)}</TableHead>
                <TableHead>{t(($) => $.tree.folder)}</TableHead>
                <TableHead>{t(($) => $.trash.deleted)}</TableHead>
                <TableHead>{t(($) => $.trash.until)}</TableHead>
                <TableHead resizable={false}>
                  <span className="sr-only">{t(($) => $.history.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((e) => (
                <TableRow key={e.id}>
                  <TableCell>
                    <span className="flex min-w-0 items-center gap-inline-sm">
                      {e.kind === "folder" ? <Icon icon={Folder} /> : <Method method={e.method ?? ""} />}
                      <span className="truncate" title={e.name}>
                        {e.name}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className={e.kind === "folder" ? "" : "font-mono text-caption-1"}>{what(e)}</TableCell>
                  <TableCell>{e.folder ?? "—"}</TableCell>
                  <TableCell className="text-fg-muted">
                    <RelativeTime date={e.deletedAt} />
                  </TableCell>
                  <TableCell className="text-fg-muted">{day.format(e.expiresAt)}</TableCell>
                  <TableCell>
                    <span className="flex justify-end gap-inline-sm">
                      <IconButton size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.trash.restoreName, { name: e.name })} title={t(($) => $.trash.restore)} onClick={() => void restore(e)}>
                        <Icon icon={ArrowUndo} />
                      </IconButton>
                      <IconButton size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.trash.deleteName, { name: e.name })} title={t(($) => $.trash.delete)} onClick={() => setAsking(e)}>
                        <Icon icon={Delete} />
                      </IconButton>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && !busy && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking === "all" ? t(($) => $.trash.emptyTitle) : t(($) => $.trash.deleteTitle, { name: asking?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.trash.deleteLine)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" loading={busy} onClick={() => void change(() => client.api.trash.delete({ connId, ids: asking === "all" || asking === null ? (entries ?? []).map((e) => e.id) : [asking.id] }))}>
              {asking === "all" ? t(($) => $.trash.empty) : t(($) => $.trash.delete)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
