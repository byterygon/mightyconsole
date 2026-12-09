// Workspaces (DOC-27 §3.1, §3.2, §3.7): a workspace holds one team's connections. Tenant
// administrators create, rename and describe workspaces, appoint and remove their admins
// (`admin.workspaces.*`), and delete one once it holds nothing (the server refuses while it owns
// connections, SSH hosts or routes, and asks for the typed name). Who uses a workspace's
// connections is the workspace's own business: its admins assign people and groups in its settings.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useToast } from "@/components/ui/toast";
import type { WorkspaceConnections, WorkspaceView } from "@/gen/api";
import { Add, Delete, Edit, Settings } from "@/lib/icons";
import { openWorkspaceSettings } from "../workspaces/WorkspaceSettingsDialog";
import type { MightyClient } from "../client";
import { describeError } from "../messages";
import { byName } from "./admin";
import { Failure, PeoplePicker, type PersonChoice, useLoad, usePeople } from "./parts";

/** Whether a workspace still holds anything (a delete is refused until it does not). */
const holdsAnything = (c: WorkspaceConnections) => c.profiles + c.sshHosts + c.routes > 0;

export function WorkspacesPane({ client }: { client: MightyClient }) {
  const { t } = useTranslation("admin");
  const toast = useToast();
  const workspaces = useLoad(() => client.admin.workspaces.list({}), [client]);
  const people = usePeople(client);
  const [editing, setEditing] = useState<WorkspaceView | "new" | null>(null);
  const [deleting, setDeleting] = useState<WorkspaceView | null>(null);
  const [busy, setBusy] = useState(false);
  const sort = useTableSort<WorkspaceView>(null, "workspaces", {
    workspace: (w) => w.name,
    admins: (w) => w.admins.map((a) => a.displayName || a.id).join(", "),
    holds: (w) => w.connections.profiles + w.connections.sshHosts + w.connections.routes,
    assignments: (w) => w.assignments.length,
  });
  const rows = sort.rows([...(workspaces.data?.workspaces ?? [])].sort((a, b) => byName(a.name, b.name)));

  /** "4 connections · 1 SSH host · 1 route", the parts that are not zero; "None" when all are. */
  const holds = (c: WorkspaceConnections) =>
    holdsAnything(c)
      ? [
          c.profiles > 0 ? t(($) => $.workspaces.connections, { count: c.profiles }) : null,
          c.sshHosts > 0 ? t(($) => $.workspaces.sshHosts, { count: c.sshHosts }) : null,
          c.routes > 0 ? t(($) => $.workspaces.routes, { count: c.routes }) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : t(($) => $.workspaces.holdsNothing);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-md" data-testid="admin-workspaces">
      <div className="flex flex-wrap items-center gap-inline-md">
        <p className="min-w-0 flex-1 text-caption-1 text-fg-muted">
          {t(($) => $.workspaces.lead)} <InfoHint label={t(($) => $.workspaces.hintLabel)}>{t(($) => $.workspaces.hint)}</InfoHint>
        </p>
        <Button appearance="primary" disabled={!workspaces.data} onClick={() => setEditing("new")}>
          <Icon icon={Add} /> {t(($) => $.workspaces.new)}
        </Button>
      </div>
      {workspaces.error ? <Failure error={workspaces.error} onRetry={workspaces.reload} /> : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <Table aria-label={t(($) => $.workspaces.table)} {...columnWidths("admin.workspaces")}>
          <TableHeader>
            <TableRow>
              <TableHead {...sort.head("workspace")}>{t(($) => $.workspaces.column.workspace)}</TableHead>
              <TableHead {...sort.head("admins")}>{t(($) => $.workspaces.column.admins)}</TableHead>
              <TableHead {...sort.head("holds")}>{t(($) => $.workspaces.column.holds)}</TableHead>
              <TableHead align="end" {...sort.head("assignments")}>{t(($) => $.workspaces.column.assignments)}</TableHead>
              <TableHead align="end" resizable={false}>
                <span className="sr-only">{t(($) => $.actions)}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((w) => (
              <TableRow key={w.id} data-workspace={w.id}>
                <TableCell>
                  <span className="flex min-w-0 flex-col">
                    <span className="text-body-1-strong">{w.name}</span>
                    {w.description ? <span className="truncate text-caption-1 text-fg-muted">{w.description}</span> : null}
                  </span>
                </TableCell>
                <TableCell className="whitespace-normal">{w.admins.length === 0 ? <span className="text-fg-muted">{t(($) => $.workspaces.noAdmins)}</span> : w.admins.map((a) => a.displayName || a.id).join(", ")}</TableCell>
                <TableCell className="whitespace-normal text-caption-1 text-fg-muted">{holds(w.connections)}</TableCell>
                <TableCell align="end">{w.assignments.length}</TableCell>
                <TableCell align="end">
                  <span className="inline-flex gap-inline-xs">
                    <Button size="small" appearance="subtle" aria-label={t(($) => $.workspaces.settings, { name: w.name })} title={t(($) => $.workspaces.settings, { name: w.name })} onClick={() => openWorkspaceSettings(w.id)}>
                      <Icon icon={Settings} />
                    </Button>
                    <Button size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.workspaces.edit, { name: w.name })} onClick={() => setEditing(w)}>
                      <Icon icon={Edit} />
                    </Button>
                    <Button size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.workspaces.delete, { name: w.name })} onClick={() => setDeleting(w)}>
                      <Icon icon={Delete} />
                    </Button>
                  </span>
                </TableCell>
              </TableRow>
            ))}
            {workspaces.data && rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-fg-muted">
                  {t(($) => $.workspaces.empty)}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
        <p className="px-inset-sm py-stack-md text-caption-1 text-fg-muted">
          {t(($) => $.workspaces.reach)} <InfoHint label={t(($) => $.workspaces.reachHintLabel)}>{t(($) => $.workspaces.reachHint)}</InfoHint>
        </p>
      </div>
      <WorkspaceDialog key={editing === null ? "none" : editing === "new" ? "new" : editing.id} open={editing !== null} workspace={editing === "new" ? null : editing} client={client} people={people} onClose={() => setEditing(null)} onChanged={workspaces.reload} />
      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent data-testid="delete-workspace">
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.workspaces.deleteTitle, { name: deleting?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{deleting && holdsAnything(deleting.connections) ? t(($) => $.workspaces.deleteHolds, { name: deleting.name, holds: holds(deleting.connections) }) : t(($) => $.workspaces.deleteLead, { count: deleting?.assignments.length ?? 0 })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogBody>
            <p className="text-caption-1 text-fg-muted">{deleting && holdsAnything(deleting.connections) ? t(($) => $.workspaces.deleteMoveFirst) : t(($) => $.typedName)}</p>
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.cancel)}</AlertDialogCancel>
            <AlertDialogAction
              appearance="danger"
              disabled={deleting === null || holdsAnything(deleting.connections)}
              onClick={() => {
                const w = deleting;
                setDeleting(null);
                if (!w) return;
                void (async () => {
                  setBusy(true);
                  try {
                    await client.admin.workspaces.delete({ id: w.id, name: w.name });
                    toast.add({ title: t(($) => $.workspaces.deleted, { name: w.name }), type: "success" });
                  } catch (error) {
                    toast.add({ title: t(($) => $.workspaces.deleteFailed), description: describeError(error).title, type: "danger" });
                  } finally {
                    setBusy(false);
                    workspaces.reload();
                  }
                })();
              }}
            >
              {t(($) => $.workspaces.deleteButton)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** New workspace (adm-ws-new), or a workspace's name, description and admins. */
function WorkspaceDialog({ open, workspace, client, people, onClose, onChanged }: { open: boolean; workspace: WorkspaceView | null; client: MightyClient; people: readonly PersonChoice[]; onClose(): void; onChanged(): void }) {
  const { t } = useTranslation("admin");
  const toast = useToast();
  const [name, setName] = useState(workspace?.name ?? "");
  const [description, setDescription] = useState(workspace?.description ?? "");
  const [admins, setAdmins] = useState<string[]>(workspace?.admins.map((a) => a.id) ?? []);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  // An admin who is not among the people listed (disabled, say) still shows by name.
  const choices = [...people, ...(workspace?.admins ?? []).filter((a) => !people.some((p) => p.id === a.id)).map((a) => ({ id: a.id, name: a.displayName || a.id }))];

  const save = async () => {
    setSaving(true);
    setProblem(null);
    const trimmed = name.trim();
    try {
      if (workspace === null) {
        await client.admin.workspaces.create({ name: trimmed, description: description.trim() || null, admins });
        toast.add({ title: t(($) => $.workspaces.created, { name: trimmed }), type: "success" });
      } else {
        const before = workspace.admins.map((a) => a.id);
        const sameAdmins = before.length === admins.length && before.every((a) => admins.includes(a));
        await client.admin.workspaces.update({
          id: workspace.id,
          ...(trimmed !== workspace.name ? { name: trimmed } : {}),
          ...(description.trim() !== (workspace.description ?? "") ? { description: description.trim() } : {}),
          ...(sameAdmins ? {} : { admins }),
        });
        toast.add({ title: t(($) => $.workspaces.saved, { name: trimmed }), type: "success" });
      }
      onChanged();
      onClose();
    } catch (error) {
      setProblem(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} size="md">
      <DialogContent data-testid="workspace-dialog">
        <DialogHeader>
          <DialogTitle>{workspace === null ? t(($) => $.workspaces.newTitle) : workspace.name}</DialogTitle>
          <DialogDescription>{t(($) => $.workspaces.dialogLead)}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-lg">
          {problem ? <Failure error={problem} /> : null}
          <Field>
            <FieldLabel>{t(($) => $.workspaces.name)}</FieldLabel>
            <Input value={name} onValueChange={setName} autoComplete="off" spellCheck={false} maxLength={64} placeholder="data-lab" />
            <FieldDescription>{t(($) => $.workspaces.nameHint)}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.workspaces.description)}</FieldLabel>
            <Input value={description} onValueChange={setDescription} autoComplete="off" maxLength={500} />
          </Field>
          <Field>
            <FieldLabel>
              {t(($) => $.workspaces.admins)} <InfoHint label={t(($) => $.workspaces.adminsHintLabel)}>{t(($) => $.workspaces.adminsHint)}</InfoHint>
            </FieldLabel>
            <PeoplePicker people={choices} value={admins} onChange={setAdmins} />
            <FieldDescription>{admins.length === 0 ? t(($) => $.workspaces.adminsNone) : t(($) => $.workspaces.adminsSome)}</FieldDescription>
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={onClose}>
            {t(($) => $.cancel)}
          </Button>
          <Button appearance="primary" disabled={name.trim() === ""} loading={saving} onClick={() => void save()}>
            {workspace === null ? t(($) => $.workspaces.create) : t(($) => $.save)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
