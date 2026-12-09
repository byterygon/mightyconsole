// Groups (DOC-27 §3.1, §3.7; DOC-25 §3.3.5): a group is a list of people. Local groups
// (`local:<name>`) are kept here by tenant administrators; IdP groups (`idp:<name>`) come from the
// groups claim at sign-in and take a description only. Each row shows the members, the roles the
// group maps to (pinned ones come from `[[auth.group_roles]]` and are read-only) and where
// workspaces gave it access (read-only: the workspace's admins change that). Mappings are replaced
// together with the etag they were read at (`admin.groups.set`), so a change someone else made is
// a conflict, not a silent overwrite. Deleting a local group takes its editable mappings; the
// server refuses it while a pinned mapping or a workspace assignment names the group.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useToast } from "@/components/ui/toast";
import type { MappingRow, RoleInfo } from "@/gen/api";
import { Add, Delete, Edit, LockClosed } from "@/lib/icons";
import type { MightyClient } from "../client";
import { describeError } from "../messages";
import { type GroupRow, type WorkspaceGrant, groupRows, roleName, whereText } from "./admin";
import { EVERYWHERE, Failure, GroupKind, PeoplePicker, type PersonChoice, type ProfileChoice, type WhereValue, WhereField, scopeFrom, useLoad, usePeople } from "./parts";
import { InfoHint } from "@/components/ui/info-hint";

const groupName = (g: string) => g.replace(/^(idp|local):/, "");

/** "payments: viewer, whole workspace" for a workspace assignment. */
function useGrantText(profiles: readonly ProfileChoice[]) {
  const { t } = useTranslation("admin");
  const profileName = (id: string) => profiles.find((p) => p.id === id)?.name;
  const where = (w: string) => (w === "workspace" ? t(($) => $.workspaces.whole) : whereText([w], profileName));
  return (g: WorkspaceGrant) => t(($) => $.groups.grant, { workspace: g.workspace, role: g.role, where: where(g.where) });
}

export function GroupsPane({ client, profiles }: { client: MightyClient; profiles: readonly ProfileChoice[] }) {
  const { t } = useTranslation("admin");
  const toast = useToast();
  const groups = useLoad(() => client.admin.groups.list({}), [client]);
  const workspaces = useLoad(() => client.admin.workspaces.list({}), [client]);
  const roles = useLoad(() => client.admin.roles.list({}), [client]);
  const people = usePeople(client);
  const grantText = useGrantText(profiles);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<GroupRow | null>(null);
  const [mapping, setMapping] = useState<{ index: number | null; group: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const profileName = (id: string) => profiles.find((p) => p.id === id)?.name;
  const data = groups.data;
  const sort = useTableSort<GroupRow>(null, "groups", {
    group: (r) => r.name,
    members: (r) => r.members?.length,
    roles: (r) => r.mappings.map((m) => m.mapping.role).join(", "),
    access: (r) => r.access.map(grantText).join("; "),
  });
  const rows = sort.rows(data ? groupRows(data, workspaces.data?.workspaces ?? []) : []);
  const current = editing === null || editing === "" ? null : (rows.find((r) => r.group === editing) ?? null);

  const reload = () => {
    groups.reload();
    workspaces.reload();
  };

  const saveMappings = async (mappings: MappingRow[], done: string) => {
    if (!data) return false;
    setBusy(true);
    try {
      await client.admin.groups.set({ etag: data.etag, mappings });
      toast.add({ title: done, type: "success" });
      groups.reload();
      return true;
    } catch (error) {
      toast.add({ title: t(($) => $.groups.mappingFailed), description: describeError(error).title, type: "danger" });
      groups.reload();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const removeMapping = (index: number) => void saveMappings((data?.mappings ?? []).filter((_, i) => i !== index), t(($) => $.groups.mappingRemoved));

  /** Why a local group cannot be deleted now, or null. */
  const deleteBlock = (r: GroupRow): string | null => {
    if (r.mappings.some((m) => m.pinned)) return t(($) => $.groups.deletePinned);
    if (r.access.length > 0) return t(($) => $.groups.deleteAssigned, { workspaces: [...new Set(r.access.map((a) => a.workspace))].join(", ") });
    return null;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-md" data-testid="admin-groups">
      <div className="flex flex-wrap items-center gap-inline-md">
        <p className="min-w-0 flex-1 text-caption-1 text-fg-muted">
          {t(($) => $.groups.lead)} <InfoHint label={t(($) => $.groups.hintLabel)}>{t(($) => $.groups.hint)}</InfoHint>
        </p>
        <Button appearance="secondary" disabled={!data} onClick={() => setMapping({ index: null, group: null })}>
          {t(($) => $.groups.mapRole)}
        </Button>
        <Button appearance="primary" disabled={!data} onClick={() => setEditing("")}>
          <Icon icon={Add} /> {t(($) => $.groups.new)}
        </Button>
      </div>
      {groups.error ? <Failure error={groups.error} onRetry={groups.reload} /> : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <Table aria-label={t(($) => $.groups.table)} {...columnWidths("admin.groups")}>
          <TableHeader>
            <TableRow>
              <TableHead {...sort.head("group")}>{t(($) => $.groups.column.group)}</TableHead>
              <TableHead {...sort.head("members")}>{t(($) => $.groups.column.members)}</TableHead>
              <TableHead {...sort.head("roles")}>{t(($) => $.groups.column.roles)}</TableHead>
              <TableHead {...sort.head("access")}>{t(($) => $.groups.column.access)}</TableHead>
              <TableHead align="end" resizable={false}>
                <span className="sr-only">{t(($) => $.actions)}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const block = r.kind === "local" && r.members !== null ? deleteBlock(r) : null;
              return (
                <TableRow key={r.group} data-group={r.group}>
                  <TableCell>
                    <span className="flex min-w-0 flex-col">
                      <span className="flex items-center gap-inline-sm">
                        <span className="font-mono">{r.name}</span>
                        <GroupKind group={r.group} />
                      </span>
                      {r.description ? <span className="truncate text-caption-1 text-fg-muted">{r.description}</span> : null}
                    </span>
                  </TableCell>
                  <TableCell>
                    {r.members === null ? (
                      <Badge variant="warning" title={t(($) => $.groups.notCreatedHint, { group: r.group })}>
                        {t(($) => $.groups.notCreated)}
                      </Badge>
                    ) : r.kind === "idp" ? (
                      t(($) => $.groups.membersAtSignIn, { count: r.members.length })
                    ) : (
                      t(($) => $.groups.members, { count: r.members.length })
                    )}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {r.mappings.length === 0 ? (
                      <span className="text-fg-muted">{t(($) => $.groups.noRole)}</span>
                    ) : (
                      <span className="flex flex-wrap gap-inline-xs">
                        {r.mappings.map((m) => (
                          <span key={`${m.pinned ? "p" : "e"}${m.index}`} data-mapping={m.mapping.group} data-pinned={m.pinned ? "" : undefined} className="inline-flex items-center gap-inline-xs text-caption-1" title={m.pinned ? t(($) => $.groups.pinned) : undefined}>
                            {m.pinned ? <Icon icon={LockClosed} size="sm" aria-label={t(($) => $.groups.pinned)} /> : null}
                            <Badge variant={m.mapping.role === "admin" ? "info" : "neutral"}>{m.mapping.role}</Badge>
                            <span className="text-fg-muted">{whereText(m.mapping.scope ?? null, profileName)}</span>
                          </span>
                        ))}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-normal text-caption-1 text-fg-muted">{r.access.length === 0 ? "—" : r.access.map(grantText).join("; ")}</TableCell>
                  <TableCell align="end">
                    <span className="inline-flex gap-inline-xs">
                      {r.members !== null ? (
                        <Button size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.groups.edit, { name: r.name })} onClick={() => setEditing(r.group)}>
                          <Icon icon={Edit} />
                        </Button>
                      ) : null}
                      {r.kind === "local" && r.members !== null ? (
                        <Button size="small" appearance="subtle" disabled={busy || block !== null} aria-label={t(($) => $.groups.delete, { name: r.name })} title={block ?? undefined} onClick={() => setDeleting(r)}>
                          <Icon icon={Delete} />
                        </Button>
                      ) : null}
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
            {data && rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-fg-muted">
                  {t(($) => $.groups.empty)}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
        <p className="inline-flex items-center gap-inline-xs px-inset-sm py-stack-md text-caption-1 text-fg-muted">
          <Icon icon={LockClosed} size="sm" /> {t(($) => $.groups.pinnedNote)}
        </p>
      </div>
      <GroupDialog
        key={editing === null ? "group" : `group:${editing}`}
        open={editing !== null}
        row={current}
        client={client}
        people={people}
        profiles={profiles}
        grantText={grantText}
        busy={busy}
        onMap={(group, index) => setMapping({ index, group })}
        onRemoveMapping={removeMapping}
        onClose={() => setEditing(null)}
        onChanged={reload}
      />
      <MappingDialog
        key={mapping === null ? "mapping" : `mapping:${mapping.group}|${mapping.index}`}
        open={mapping !== null}
        initial={mapping?.index != null ? (data?.mappings[mapping.index] ?? null) : null}
        fixedGroup={mapping?.group ?? null}
        roles={(roles.data?.roles ?? []).filter((r) => r.id !== "member")}
        profiles={profiles}
        onClose={() => setMapping(null)}
        onSave={async (m) => {
          const all = data?.mappings ?? [];
          const next = mapping?.index != null ? all.map((x, i) => (i === mapping.index ? m : x)) : [...all, m];
          if (await saveMappings(next, mapping?.index != null ? t(($) => $.groups.mappingChanged) : t(($) => $.groups.mappingAdded))) setMapping(null);
        }}
      />
      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent data-testid="delete-group">
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.groups.deleteTitle, { name: deleting?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.groups.deleteLead, { count: deleting?.members?.length ?? 0 })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogBody className="flex flex-col gap-stack-sm">
            {deleting && deleting.mappings.length > 0 ? (
              <>
                <p className="text-body-1">{t(($) => $.groups.deleteMappings, { count: deleting.mappings.length })}</p>
                <ul className="flex flex-col gap-stack-xs" aria-label={t(($) => $.groups.deleteMappingsLabel)}>
                  {deleting.mappings.map((m) => (
                    <li key={m.index} className="flex items-center gap-inline-sm text-caption-1">
                      <Badge variant={m.mapping.role === "admin" ? "info" : "neutral"}>{m.mapping.role}</Badge>
                      <span className="text-fg-muted">{whereText(m.mapping.scope ?? null, profileName)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-body-1 text-fg-muted">{t(($) => $.groups.deleteNoMappings)}</p>
            )}
            <p className="text-caption-1 text-fg-muted">{t(($) => $.typedName)}</p>
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.cancel)}</AlertDialogCancel>
            <AlertDialogAction
              appearance="danger"
              onClick={() => {
                const row = deleting;
                setDeleting(null);
                if (!row) return;
                void (async () => {
                  setBusy(true);
                  try {
                    await client.admin.groups.delete({ name: row.name });
                    toast.add({ title: t(($) => $.groups.deleted, { name: row.name }), type: "success" });
                  } catch (error) {
                    toast.add({ title: t(($) => $.groups.deleteFailed), description: describeError(error).title, type: "danger" });
                  } finally {
                    setBusy(false);
                    reload();
                  }
                })();
              }}
            >
              {t(($) => $.groups.deleteButton)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

interface GroupDialogProps {
  open: boolean;
  /** The group to edit; null makes a new local group. */
  row: GroupRow | null;
  client: MightyClient;
  people: readonly PersonChoice[];
  profiles: readonly ProfileChoice[];
  grantText(g: WorkspaceGrant): string;
  busy: boolean;
  onMap(group: string, index: number | null): void;
  onRemoveMapping(index: number): void;
  onClose(): void;
  onChanged(): void;
}

/** New group, or a group's name, description, members and roles (adm-group-edit). */
function GroupDialog({ open, row, client, people, profiles, grantText, busy, onMap, onRemoveMapping, onClose, onChanged }: GroupDialogProps) {
  const { t } = useTranslation("admin");
  const toast = useToast();
  const local = row === null || row.kind === "local";
  const [name, setName] = useState(row?.name ?? "");
  const [description, setDescription] = useState(row?.description ?? "");
  const [members, setMembers] = useState<string[]>(row?.members ?? []);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const profileName = (id: string) => profiles.find((p) => p.id === id)?.name;
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? id;

  const save = async () => {
    setSaving(true);
    setProblem(null);
    const trimmed = name.trim();
    try {
      if (row === null) {
        await client.admin.groups.create({ name: trimmed, description: description.trim() || null, members });
        toast.add({ title: t(($) => $.groups.created, { name: trimmed }), type: "success" });
      } else {
        const renamed = local && trimmed !== row.name;
        const described = description.trim() !== (row.description ?? "");
        if (renamed || described) await client.admin.groups.update({ group: row.group, ...(renamed ? { newName: trimmed } : {}), ...(described ? { description: description.trim() } : {}) });
        if (local) {
          const before = row.members ?? [];
          const added = members.filter((m) => !before.includes(m));
          const removed = before.filter((m) => !members.includes(m));
          if (added.length > 0) await client.admin.groups.addMembers({ name: trimmed, members: added });
          if (removed.length > 0) await client.admin.groups.removeMembers({ name: trimmed, members: removed });
        }
        toast.add({ title: t(($) => $.groups.saved, { name: trimmed }), type: "success" });
      }
      onChanged();
      onClose();
    } catch (error) {
      // A refusal (a pinned mapping, a name taken) is the server's to explain; what went through stays.
      setProblem(error);
      onChanged();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} size="md">
      <DialogContent data-testid="group-dialog">
        <DialogHeader>
          <DialogTitle>{row === null ? t(($) => $.groups.newTitle) : row.name}</DialogTitle>
          <DialogDescription>{local ? t(($) => $.groups.localLead) : t(($) => $.groups.idpLead)}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-lg">
          {problem ? <Failure error={problem} /> : null}
          {local ? (
            <Field>
              <FieldLabel>{t(($) => $.groups.name)}</FieldLabel>
              <Input value={name} onValueChange={setName} className="font-mono" autoComplete="off" spellCheck={false} placeholder="payments-dev" />
              <FieldDescription>{row === null ? t(($) => $.groups.nameNew) : t(($) => $.groups.nameRename)}</FieldDescription>
            </Field>
          ) : null}
          <Field>
            <FieldLabel>{t(($) => $.groups.description)}</FieldLabel>
            <Input value={description} onValueChange={setDescription} autoComplete="off" maxLength={500} />
          </Field>
          {local ? (
            <Field>
              <FieldLabel>{t(($) => $.groups.membersLabel)}</FieldLabel>
              <PeoplePicker people={people} value={members} onChange={setMembers} />
            </Field>
          ) : (
            <section className="flex flex-col gap-stack-xs" aria-label={t(($) => $.groups.membersLabel)}>
              <h3 className="text-body-1-strong">{t(($) => $.groups.membersLabel)}</h3>
              <p className="text-body-1">{members.length === 0 ? t(($) => $.groups.nobodyYet) : members.map(nameOf).join(", ")}</p>
              <p className="text-caption-1 text-fg-muted">{t(($) => $.groups.idpMembers)}</p>
            </section>
          )}
          {row !== null ? (
            <section className="flex flex-col gap-stack-sm" aria-label={t(($) => $.groups.rolesLabel)}>
              <h3 className="flex items-center gap-inline-xs text-body-1-strong">
                {t(($) => $.groups.rolesLabel)} <InfoHint label={t(($) => $.groups.rolesHintLabel)}>{t(($) => $.groups.rolesHint)}</InfoHint>
              </h3>
              {row.mappings.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.groups.noRole)}</p> : null}
              {row.mappings.map((m) => (
                <div key={`${m.pinned ? "p" : "e"}${m.index}`} className="flex items-center gap-inline-sm" data-mapping={m.mapping.group} data-pinned={m.pinned ? "" : undefined}>
                  <Badge variant={m.mapping.role === "admin" ? "info" : "neutral"}>{m.mapping.role}</Badge>
                  <span className="min-w-0 flex-1 text-caption-1 text-fg-muted">{whereText(m.mapping.scope ?? null, profileName)}</span>
                  {m.pinned ? (
                    <span className="inline-flex items-center gap-inline-xs text-caption-1 text-fg-muted">
                      <Icon icon={LockClosed} size="sm" /> {t(($) => $.groups.pinned)}
                    </span>
                  ) : (
                    <span className="inline-flex gap-inline-xs">
                      <Button size="small" appearance="subtle" disabled={busy} onClick={() => onMap(row.group, m.index)}>
                        {t(($) => $.groups.changeMapping)}
                      </Button>
                      <Button size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.groups.removeMapping, { role: m.mapping.role })} onClick={() => onRemoveMapping(m.index)}>
                        {t(($) => $.remove)}
                      </Button>
                    </span>
                  )}
                </div>
              ))}
              <div>
                <Button size="small" appearance="secondary" disabled={busy} onClick={() => onMap(row.group, null)}>
                  <Icon icon={Add} /> {t(($) => $.groups.mapRole)}
                </Button>
              </div>
            </section>
          ) : null}
          {row !== null && row.access.length > 0 ? (
            <Alert intent="info">
              <AlertTitle>{t(($) => $.groups.usedTitle)}</AlertTitle>
              <AlertDescription>{t(($) => $.groups.usedDetail, { grants: row.access.map(grantText).join("; ") })}</AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={onClose}>
            {t(($) => $.cancel)}
          </Button>
          <Button appearance="primary" disabled={local && name.trim() === ""} loading={saving} onClick={() => void save()}>
            {row === null ? t(($) => $.groups.create) : t(($) => $.save)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MappingDialog({ open, initial, fixedGroup, roles, profiles, onClose, onSave }: { open: boolean; initial: MappingRow | null; fixedGroup: string | null; roles: readonly RoleInfo[]; profiles: readonly ProfileChoice[]; onClose(): void; onSave(m: MappingRow): Promise<void> }) {
  const { t } = useTranslation("admin");
  const [group, setGroup] = useState(initial ? groupName(initial.group) : "");
  const [local, setLocal] = useState(initial?.group.startsWith("local:") ?? false);
  const [role, setRole] = useState(initial?.role ?? "");
  const [where, setWhere] = useState<WhereValue>(() => {
    const scope = initial?.scope ?? null;
    const first = scope?.[0] ? /^profile:([^/]+)(?:\/ns:(.+))?$/.exec(scope[0]) : null;
    return scope && first ? { profiles: scope.map((s) => /^profile:([^/]+)/.exec(s)?.[1] ?? "").filter(Boolean), namespace: scope.length === 1 ? (first[2] ?? "") : "" } : EVERYWHERE;
  });
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} size="md">
      <DialogContent data-testid="mapping-dialog">
        <DialogHeader>
          <DialogTitle>{initial ? t(($) => $.mapping.changeTitle) : t(($) => $.mapping.addTitle)}</DialogTitle>
          <DialogDescription>{fixedGroup ? t(($) => $.mapping.leadGroup, { group: groupName(fixedGroup) }) : t(($) => $.mapping.lead)}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-lg">
          {fixedGroup ? null : (
            <Field>
              <FieldLabel>{t(($) => $.mapping.group)}</FieldLabel>
              <Input value={group} onValueChange={setGroup} className="font-mono" autoComplete="off" spellCheck={false} placeholder="platform-oncall" />
              <FieldDescription>
                {local ? t(($) => $.mapping.localHint) : t(($) => $.mapping.idpHint)}{" "}
                <button type="button" className="underline" onClick={() => setLocal(!local)}>
                  {local ? t(($) => $.mapping.useIdp) : t(($) => $.mapping.useLocal)}
                </button>
              </FieldDescription>
            </Field>
          )}
          <Field>
            <FieldLabel>{t(($) => $.mapping.role)}</FieldLabel>
            <Select aria-label={t(($) => $.mapping.role)} items={Object.fromEntries(roles.map((r) => [r.id, roleName(r, t)]))} value={role || null} onValueChange={(v) => setRole(v ?? "")} placeholder={t(($) => $.mapping.pick)}>
              {roles.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {roleName(r, t)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <WhereField profiles={profiles} value={where} onChange={setWhere} />
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={onClose}>{t(($) => $.cancel)}</Button>
          <Button
            appearance="primary"
            disabled={(fixedGroup === null && group.trim() === "") || role === ""}
            loading={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                await onSave({ group: fixedGroup ?? `${local ? "local" : "idp"}:${group.trim()}`, role, scope: scopeFrom(where) });
                setBusy(false);
              })()
            }
          >
            {initial ? t(($) => $.save) : t(($) => $.mapping.add)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
