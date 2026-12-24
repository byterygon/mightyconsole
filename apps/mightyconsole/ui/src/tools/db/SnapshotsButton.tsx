// My snapshots (DOC-33 OQ 10 and 44; mockup k-snapshots, k-full): a Popover with those of the
// connections I may read, each with Rename and Delete, and Save snapshot, which names it itself.
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { NoticeContext } from "@/app/page";
import { ResourceActionDialog } from "@/app/sidebar/ResourceActionDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DbSnapshotInfo, DbSnapshotList } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ChevronDown, Delete, Edit, MoreHorizontal, Save, Stack } from "@/lib/icons";
import type { DescribedError, ResourceAction } from "../types";
import { saveSnapshot } from "./state";

export interface SnapshotsButtonProps {
  client: MightyClient;
  connId: string;
  /** The schema Save snapshot saves. */
  schema: string;
  list: DbSnapshotList | null;
  error: DescribedError | null;
  placeOf(snapshot: DbSnapshotInfo): string;
  /** Reads the list again. */
  onChanged(): Promise<void>;
}

export function SnapshotsButton({ client, connId, schema, list, error, placeOf, onChanged }: SnapshotsButtonProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const notify = useContext(NoticeContext);
  const [asked, setAsked] = useState<ResourceAction | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const full = list !== null && list.kept >= list.max;
  const problem = failed ?? error?.title ?? null;
  const save = async () => {
    setSaving(true);
    setFailed(null);
    try {
      await saveSnapshot(client, connId, schema);
      await onChanged();
    } catch (e) {
      setFailed(describeError(e).title);
    } finally {
      setSaving(false);
    }
  };
  const rename = (s: DbSnapshotInfo): ResourceAction => ({
    label: "",
    prompt: {
      title: t(($) => $.snapshots.renameTitle),
      label: t(($) => $.snapshots.name),
      value: s.name,
      submit: t(($) => $.snapshots.rename),
      validate: (value) => ([...value].length > 100 ? t(($) => $.snapshots.nameTooLong) : null),
    },
    run: async ({ value }) => {
      await client.db.snapshots.rename({ connId, id: s.id, name: value });
      await onChanged();
    },
  });
  const remove = (s: DbSnapshotInfo): ResourceAction => ({
    label: "",
    danger: true,
    confirm: { title: t(($) => $.snapshots.deleteTitle, { name: s.name }), description: t(($) => $.snapshots.deleteText), submit: t(($) => $.snapshots.deleteSubmit) },
    run: async () => {
      await client.db.snapshots.delete({ connId, id: s.id });
      await onChanged();
    },
  });
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) void onChanged();
        else setFailed(null);
      }}
    >
      <PopoverTrigger render={<Button appearance="secondary" />}>
        <Icon icon={Stack} /> {t(($) => $.compare.snapshots)} <Icon icon={ChevronDown} size="xs" />
      </PopoverTrigger>
      <PopoverContent align="end" className="max-w-panel-xl" data-testid="db-snapshots">
        <PopoverTitle>{t(($) => $.compare.snapshots)}</PopoverTitle>
        {problem ? (
          <Alert intent="danger">
            <AlertTitle>{t(($) => $.snapshots.failed)}</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        ) : null}
        {list && list.snapshots.length > 0 ? (
          <Table aria-label={t(($) => $.compare.snapshots)} size="small" className="max-h-panel-sm">
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.snapshots.name)}</TableHead>
                <TableHead>{t(($) => $.snapshots.of)}</TableHead>
                <TableHead>{t(($) => $.snapshots.taken)}</TableHead>
                <TableHead>
                  <span className="sr-only">{t(($) => $.snapshots.actions)}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.snapshots.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="max-w-panel-xs truncate" title={s.name}>
                    {s.name}
                  </TableCell>
                  <TableCell className="max-w-panel-xs truncate" title={placeOf(s)}>
                    {placeOf(s)}
                  </TableCell>
                  <TableCell>{f.dateTime(new Date(s.takenAt))}</TableCell>
                  <TableCell align="end">
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.snapshots.actionsOf, { name: s.name })} />}>
                        <Icon icon={MoreHorizontal} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setAsked(rename(s))}>
                          <Icon icon={Edit} /> {t(($) => $.snapshots.renameItem)}
                        </DropdownMenuItem>
                        <DropdownMenuItem danger onClick={() => setAsked(remove(s))}>
                          <Icon icon={Delete} /> {t(($) => $.snapshots.deleteItem)}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : list ? (
          <p className="text-body-1 text-fg-muted">{t(($) => $.snapshots.empty)}</p>
        ) : null}
        {full ? (
          <Alert intent="warning">
            <AlertTitle>{t(($) => $.snapshots.full, { max: list.max })}</AlertTitle>
            <AlertDescription>{t(($) => $.snapshots.fullHint)}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-inline-md">
          {list ? <span className="flex-1 text-caption-1 text-fg-muted">{t(($) => $.snapshots.kept, { kept: list.kept, max: list.max })}</span> : null}
          <Button appearance="secondary" loading={saving} disabled={full} onClick={() => void save()}>
            <Icon icon={Save} /> {t(($) => $.snapshots.saveOf, { schema })}
          </Button>
        </div>
        {/* Inside the popover, so that it stays open under the question. */}
        <ResourceActionDialog action={asked} onClose={() => setAsked(null)} onRun={async (action, value) => action.run({ value, updateProfile: async () => undefined, openTab: () => undefined, notify })} />
      </PopoverContent>
    </Popover>
  );
}
