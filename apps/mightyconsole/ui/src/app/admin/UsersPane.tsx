// Users (DOC-25 §3.3, TSK-135 §5): every person who has signed in, with their roles and where
// each comes from, the last sign-in and the live sessions; a detail with each assignment and where
// it applies (take a direct one away, add one), their groups (local ones joined and left here, IdP
// ones read-only) and what workspaces give them (read-only, DOC-27 §3.7), the sessions (end one),
// and the account (turn it off, unlock it, a new password link, delete it, first giving its personal
// connections to another account). Every change goes through `admin.*`; the server
// refuses what it must ("this would remove the last administrator") and the screen says so.
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { ComboboxItem } from "@/components/ui/combobox";
import { MultiSelect } from "@/components/ui/multi-select";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useToast } from "@/components/ui/toast";
import type { MightyClient } from "../client";
import type { RoleGrant, RoleInfo, SessionRow, SetupLinkOutput, UserSummary } from "@/gen/api";
import { Add, ArrowClockwise, Delete } from "@/lib/icons";
import { describeError } from "../messages";
import { methodText, viaText } from "../session";
import { badgeRole, byName, dayText, directOf, fromText, groupsOfUser, hasNoRole, roleName, seenText, whereText, withoutDirect, workspaceAccessOf } from "./admin";
import { EVERYWHERE, Failure, GroupKind, type ProfileChoice, type WhereValue, WhereField, scopeFrom, useLoad } from "./parts";
import { InfoHint } from "@/components/ui/info-hint";
import { useFormat } from "@/i18n/format";

const initials = (name: string) =>
  name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

function nameOf(u: UserSummary): string {
  return u.displayName || u.username || u.email || u.id;
}

function message(error: unknown): string {
  return describeError(error).title;
}

export interface UsersPaneProps {
  client: MightyClient;
  profiles: readonly ProfileChoice[];
  /** The caller's own user id: nobody turns their own account off here. */
  selfId: string;
}

export function UsersPane({ client, profiles, selfId }: UsersPaneProps) {
  const { t } = useTranslation("admin");
  const format = useFormat();
  const toast = useToast();
  const [text, setText] = useState("");
  const [role, setRole] = useState("any");
  const [group, setGroup] = useState("any");
  const [status, setStatus] = useState<"on" | "off" | "any">("on");
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"addRole" | "addGroup" | "create" | "off" | "delete" | null>(null);
  /** The delete dialog shows its Give step (DOC-25 OQ 38 (a)). */
  const [giving, setGiving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [link, setLink] = useState<SetupLinkOutput | null>(null);

  const roles = useLoad(() => client.admin.roles.list({}), [client]);
  const groupList = useLoad(() => client.admin.groups.list({}), [client]);
  const workspaces = useLoad(() => client.admin.workspaces.list({}), [client]);
  const users = useLoad(
    () => client.admin.users.list({ text: text.trim() || null, role: role === "any" ? null : role, group: group === "any" ? null : group, disabled: status === "any" ? null : status === "off", offset: null }),
    [client, text, role, group, status],
  );
  const localGroups = (groupList.data?.localGroups ?? []).map((g) => g.name).sort(byName);
  const bare = (g: string) => g.replace(/^(idp|local):/, "");
  const allGroups = [...new Set([...localGroups.map((g) => `local:${g}`), ...(groupList.data?.idpGroups ?? []).map((g) => `idp:${g.name}`)])].sort((a, b) => byName(bare(a), bare(b)) || a.localeCompare(b));
  // What the Status filter shows, chosen or in its list.
  const statusLabels = { on: t(($) => $.users.statusOn), off: t(($) => $.users.statusOff), any: t(($) => $.users.statusAny) };
  const roleOptions = (roles.data?.roles ?? []).map((r) => ({ id: r.id, label: t(($) => $.users.roleIs, { role: roleName(r, t) }) }));
  const sessions = useLoad(() => client.admin.sessions.list({}), [client]);
  const sort = useTableSort<UserSummary>(null, "users", {
    person: nameOf,
    roles: (u) => (u.disabled ? undefined : badgeRole(u.roles)?.role),
    from: (u) => fromText(u.roles.filter((r) => r.via !== "default")),
    lastSignIn: (u) => u.lastSeenMs,
    sessions: (u) => u.sessions,
  });
  const rows = sort.rows(users.data?.users ?? []);
  const user = rows.find((u) => u.id === selected) ?? null;
  const mine: SessionRow[] = useMemo(() => (sessions.data?.sessions ?? []).filter((s) => s.user === user?.id), [sessions.data, user?.id]);
  const waiting = rows.filter(hasNoRole).length;
  const table = useRef<HTMLTableSectionElement>(null);
  const profileName = (id: string) => profiles.find((p) => p.id === id)?.name;
  const access = user ? workspaceAccessOf(user, workspaces.data?.workspaces ?? []) : [];

  const act = async (failed: string, run: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await run();
      if (done) toast.add({ title: done, type: "success" });
      users.reload();
      sessions.reload();
      groupList.reload();
      return true;
    } catch (error) {
      setProblem(error);
      toast.add({ title: failed, description: message(error), type: "danger" });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...(table.current?.querySelectorAll<HTMLElement>("[data-person]") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    event.preventDefault();
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, i + (event.key === "ArrowDown" ? 1 : -1)))];
    next?.focus();
    if (next?.dataset["person"]) setSelected(next.dataset["person"]);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-stack-md" data-testid="admin-users">
      <div className="flex flex-wrap items-center gap-inline-md">
        <SearchInput aria-label={t(($) => $.users.search)} placeholder={t(($) => $.users.search)} value={text} onValueChange={setText} className="w-panel-xs" />
        <Select aria-label={t(($) => $.users.roleFilter)} items={{ any: t(($) => $.users.roleAny), ...Object.fromEntries(roleOptions.map((r) => [r.id, r.label])) }} value={role} onValueChange={(v) => setRole(v ?? "any")} className="w-auto shrink-0">
          <SelectItem value="any">{t(($) => $.users.roleAny)}</SelectItem>
          {roleOptions.map((r) => (
            <SelectItem key={r.id} value={r.id}>
              {r.label}
            </SelectItem>
          ))}
        </Select>
        <Select aria-label={t(($) => $.users.groupFilter)} items={{ any: t(($) => $.users.groupAny), ...Object.fromEntries(allGroups.map((g) => [g, t(($) => $.users.groupIs, { group: bare(g) })])) }} value={group} onValueChange={(v) => setGroup(v ?? "any")} className="w-auto shrink-0">
          <SelectItem value="any">{t(($) => $.users.groupAny)}</SelectItem>
          {allGroups.map((g) => (
            <SelectItem key={g} value={g}>
              {t(($) => $.users.groupIs, { group: bare(g) })}
            </SelectItem>
          ))}
        </Select>
        <Select aria-label={t(($) => $.users.statusFilter)} items={statusLabels} value={status} onValueChange={(v) => setStatus((v as "on" | "off" | "any") ?? "on")} className="w-auto shrink-0">
          {Object.entries(statusLabels).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </Select>
        <span className="flex-1" />
        <span className="text-caption-1 text-fg-muted">{t(($) => $.users.appear)}</span>
        <Button appearance="subtle" onClick={() => { users.reload(); sessions.reload(); }} loading={users.loading}>
          <Icon icon={ArrowClockwise} /> {t(($) => $.users.refresh)}
        </Button>
        <Button appearance="primary" onClick={() => setDialog("create")}>
          <Icon icon={Add} /> {t(($) => $.users.new)}
        </Button>
      </div>
      {users.error ? <Failure error={users.error} onRetry={users.reload} /> : null}
      <div className="flex min-h-0 flex-1 gap-inline-lg overflow-hidden">
        <div className="min-h-0 w-3/5 shrink-0 overflow-auto">
          {users.loading && !users.data ? (
            <div aria-busy="true" aria-label={t(($) => $.users.loading)} className="flex flex-col gap-stack-sm p-inset-sm">
              <Skeleton variant="text" />
              <Skeleton variant="text" />
              <Skeleton variant="text" />
            </div>
          ) : (
            <Table aria-label={t(($) => $.users.table)} {...columnWidths("admin.users")}>
              <TableHeader>
                <TableRow>
                  <TableHead {...sort.head("person")}>{t(($) => $.users.column.person)}</TableHead>
                  <TableHead {...sort.head("roles")}>{t(($) => $.users.column.roles)}</TableHead>
                  <TableHead {...sort.head("from")}>{t(($) => $.users.column.from)}</TableHead>
                  <TableHead {...sort.head("lastSignIn")}>{t(($) => $.users.column.lastSignIn)}</TableHead>
                  <TableHead align="end" {...sort.head("sessions")}>{t(($) => $.users.column.sessions)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody ref={table} onKeyDown={onKey}>
                {rows.map((u) => {
                  const badge = badgeRole(u.roles);
                  return (
                    <TableRow key={u.id} selected={u.id === selected} data-user={u.id}>
                      <TableCell>
                        <button type="button" data-person={u.id} onClick={() => setSelected(u.id)} className="flex min-w-0 items-center gap-inline-md text-start outline-none focus-visible:underline">
                          <span aria-hidden="true" className="flex size-control-md shrink-0 items-center justify-center rounded-full bg-accent-subtle text-caption-1-strong text-accent-subtle-fg">
                            {initials(nameOf(u))}
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate">{nameOf(u)}</span>
                            <span className="truncate text-caption-1 text-fg-muted">{u.email ?? u.username ?? u.id}</span>
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        {u.disabled ? <Badge variant="neutral">{t(($) => $.users.off)}</Badge> : badge ? <Badge variant={badge.role === "admin" ? "info" : "neutral"}>{badge.limits > 0 ? t(($) => $.users.limits, { role: badge.role, count: badge.limits }) : badge.role}</Badge> : <Badge variant="warning">{t(($) => $.users.noRole)}</Badge>}
                      </TableCell>
                      <TableCell className="text-caption-1 text-fg-muted">{fromText(u.roles.filter((r) => r.via !== "default"))}</TableCell>
                      <TableCell>{seenText(u.lastSeenMs)}</TableCell>
                      <TableCell align="end">{u.sessions}</TableCell>
                    </TableRow>
                  );
                })}
                {rows.length === 0 && !users.loading ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-fg-muted">
                      {t(($) => $.users.nobody)}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          )}
          <p className="px-inset-sm py-stack-sm text-caption-1 text-fg-muted" data-testid="admin-users-count">
            {users.data ? t(($) => $.users.count, { count: users.data!.total }) : ""}
            {waiting > 0 ? ` · ${t(($) => $.users.waiting, { count: waiting })}` : ""}
            {users.data && users.data.total > users.data.users.length && sort.active ? ` · ${t(($) => $.table.sortedLoadedOnly, { ns: "common" })}` : ""}
          </p>
        </div>
        <section aria-label={t(($) => $.users.person)} className="min-h-0 min-w-0 flex-1 overflow-auto border-s border-border-subtle ps-inset-lg" data-testid="admin-user-detail">
          {user === null ? (
            <p className="text-body-1 text-fg-muted">{t(($) => $.users.pick)}</p>
          ) : (
            <div className="flex flex-col gap-stack-lg">
              <div className="flex items-center gap-inline-md">
                <span aria-hidden="true" className="flex size-control-lg items-center justify-center rounded-full bg-accent-subtle text-body-1-strong text-accent-subtle-fg">
                  {initials(nameOf(user))}
                </span>
                <div className="flex min-w-0 flex-col">
                  <h3 className="truncate text-subtitle-2">{nameOf(user)}</h3>
                  <span className="break-all text-caption-1 text-fg-muted">
                    {user.email ?? user.username ?? user.id}
                    {user.createdMs ? ` · ${t(($) => $.users.firstSignIn, { date: dayText(new Date(user.createdMs!)) })}` : ""}
                  </span>
                </div>
              </div>
              {problem ? <Failure error={problem} /> : null}
              <section className="flex flex-col gap-stack-sm" aria-label={t(($) => $.users.groups)} data-testid="user-groups">
                <div className="flex items-center gap-inline-md">
                  <h4 className="flex-1 text-body-1-strong">{t(($) => $.users.groups)}</h4>
                  <Button appearance="secondary" size="small" disabled={busy || !localGroups.some((g) => !user.localGroups.includes(g))} onClick={() => setDialog("addGroup")}>
                    <Icon icon={Add} /> {t(($) => $.users.addToGroup)}
                  </Button>
                </div>
                {groupsOfUser(user).length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.users.noGroups)}</p> : null}
                {groupsOfUser(user).map((g) => (
                  <div key={g} className="flex items-center gap-inline-md rounded-md border border-border-subtle px-inset-sm py-inset-xs" data-user-group={g}>
                    <span className="min-w-0 truncate font-mono">{bare(g)}</span>
                    <span className="shrink-0"><GroupKind group={g} /></span>
                    <span className="flex-1" />
                    {g.startsWith("local:") ? (
                      <Button size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.users.leaveGroup, { group: bare(g) })} onClick={() => void act(t(($) => $.users.failed.leaveGroup), () => client.admin.groups.removeMembers({ name: bare(g), members: [user.id] }), t(($) => $.users.leftGroup, { group: bare(g) }))}>
                        {t(($) => $.remove)}
                      </Button>
                    ) : (
                      <span className="text-caption-1 text-fg-muted">{t(($) => $.users.fromIdp)}</span>
                    )}
                  </div>
                ))}
              </section>
              <section className="flex flex-col gap-stack-sm" aria-label={t(($) => $.users.workspaces)} data-testid="user-workspaces">
                <h4 className="flex items-center gap-inline-xs text-body-1-strong">
                  {t(($) => $.users.workspaces)} <InfoHint label={t(($) => $.users.workspacesHintLabel)}>{t(($) => $.users.workspacesHint)}</InfoHint>
                </h4>
                {access.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.users.noWorkspaces)}</p> : null}
                {access.map((w) => (
                  <div key={w.id} className="flex flex-col rounded-md border border-border-subtle px-inset-sm py-inset-xs" data-user-workspace={w.name}>
                    <span className="text-body-1-strong">{w.name}</span>
                    {w.admin ? <span className="text-caption-1 text-fg-muted">{t(($) => $.users.workspaceAdmin)}</span> : null}
                    {w.grants.map((g, i) => (
                      <span key={i} className="text-caption-1 text-fg-muted">
                        {t(($) => $.users.grant, { role: g.role, where: g.where === "workspace" ? t(($) => $.workspaces.whole) : whereText([g.where], profileName), from: g.who.startsWith("user:") ? t(($) => $.via.direct) : t(($) => $.via.group, { group: g.who.replace(/^group:(idp|local):/, "") }) })}
                      </span>
                    ))}
                  </div>
                ))}
              </section>
              <section className="flex flex-col gap-stack-sm" aria-label={t(($) => $.users.roles)}>
                <h4 className="text-body-1-strong">{t(($) => $.users.roles)}</h4>
                {user.roles.filter((r) => r.via !== "default").length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.users.noRoleDetail)}</p> : null}
                {user.roles
                  .filter((r) => r.via !== "default")
                  .map((r, i) => (
                    <AssignmentRow key={`${r.role}|${r.via}|${(r.scope ?? []).join(",")}|${i}`} grant={r} where={whereText(r.scope, profileName)} onRemove={() => {
                      const index = user.roles.filter((x) => x.via === "direct").indexOf(r);
                      void act(t(($) => $.users.failed.takeRole), () => client.admin.users.setRoles({ userId: user.id, assignments: withoutDirect(user, index) }), t(($) => $.users.done.roleTaken));
                    }} busy={busy} />
                  ))}
                <div>
                  <Button appearance="secondary" size="small" onClick={() => setDialog("addRole")} disabled={busy}>
                    <Icon icon={Add} /> {t(($) => $.users.addRole)}
                  </Button>
                </div>
                <p className="text-caption-1 text-fg-muted">
                  {t(($) => $.users.takeAway)} <InfoHint label={t(($) => $.users.fromGroupsHintLabel)}>{t(($) => $.users.fromGroupsHint)}</InfoHint>
                </p>
              </section>
              <section className="flex flex-col gap-stack-sm" aria-label={t(($) => $.users.sessions)}>
                <h4 className="text-body-1-strong">{t(($) => $.users.sessions)}</h4>
                {mine.length === 0 ? <p className="text-body-1 text-fg-muted">{t(($) => $.users.noSession)}</p> : null}
                {mine.map((s) => (
                  <div key={s.id} className="flex items-center gap-inline-md rounded-md border border-border-subtle px-inset-sm py-inset-xs" data-session={s.id}>
                    <span className="min-w-0 flex-1 text-body-1">
                      {t(($) => $.users.sessionLine, { client: s.client ?? t(($) => $.users.unknownAddress), method: methodText(s.method, null), time: seenText(s.lastActivityMs) })}
                    </span>
                    <Button appearance="secondary" size="small" disabled={busy} onClick={() => void act(t(($) => $.users.failed.signOut), () => client.admin.sessions.revoke({ sessionId: s.id }), t(($) => $.users.done.sessionEnded))}>
                      {t(($) => $.users.signOut)}
                    </Button>
                  </div>
                ))}
              </section>
              <section className="flex flex-wrap items-center gap-inline-sm" aria-label={t(($) => $.users.account)}>
                {user.disabled ? (
                  <Button appearance="secondary" size="small" disabled={busy} onClick={() => void act(t(($) => $.users.failed.turnOn), () => client.admin.users.enable({ userId: user.id }), t(($) => $.users.done.turnedOn))}>
                    {t(($) => $.users.turnOn)}
                  </Button>
                ) : (
                  <Button size="small" appearance="outline" disabled={busy || user.id === selfId} title={user.id === selfId ? t(($) => $.users.turnOffSelf) : undefined} onClick={() => setDialog("off")}>
                    {t(($) => $.users.turnOff)}
                  </Button>
                )}
                {user.locked ? (
                  <Button appearance="secondary" size="small" disabled={busy} onClick={() => void act(t(($) => $.users.failed.unlock), () => client.admin.users.unlock({ userId: user.id }), t(($) => $.users.done.unlocked))}>
                    {t(($) => $.users.unlock)}
                  </Button>
                ) : null}
                {user.kind === "account" ? (
                  <Button appearance="secondary"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void (async () => {
                        setBusy(true);
                        try {
                          setLink(await client.admin.users.resetPassword({ userId: user.id, removeTotp: false }));
                        } catch (error) {
                          setProblem(error);
                        } finally {
                          setBusy(false);
                        }
                      })()
                    }
                  >
                    {t(($) => $.users.newLink)}
                  </Button>
                ) : null}
                {user.kind === "account" && !user.defaultAdmin && user.id !== selfId ? (
                  <Button size="small" appearance="subtle" disabled={busy} onClick={() => { setGiving(false); setDialog("delete"); }}>
                    <Icon icon={Delete} /> {t(($) => $.users.delete)}
                  </Button>
                ) : null}
              </section>
            </div>
          )}
        </section>
      </div>
      {user ? (
        <AlertDialog open={dialog === "off"} onOpenChange={(o) => !o && setDialog(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => $.users.turnOffTitle, { name: nameOf(user) })}</AlertDialogTitle>
              <AlertDialogDescription>{t(($) => $.users.turnOffLead)}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t(($) => $.cancel)}</AlertDialogCancel>
              <AlertDialogAction
                appearance="danger"
                onClick={() => {
                  setDialog(null);
                  void act(t(($) => $.users.failed.turnOff), () => client.admin.users.disable({ userId: user.id }), t(($) => $.users.done.turnedOff));
                }}
              >
                {t(($) => $.users.turnOff)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {user ? (
        <AlertDialog open={dialog === "delete"} onOpenChange={(o) => !o && setDialog(null)}>
          <AlertDialogContent>
            {giving ? (
              <GiveConnections
                client={client}
                user={user}
                busy={busy}
                onGive={(profileIds, to) =>
                  void (async () => {
                    // The transfer goes one connection at a time: after a failure some may be moved, so the
                    // dialog closes and `act` reads the person's count again.
                    const given = await act(t(($) => $.users.failed.give), () => client.admin.profiles.transfer({ profileIds, toUserId: to.id }), t(($) => $.users.done.given, { name: nameOf(to) }));
                    setDialog(null);
                    if (!given) return;
                    await act(t(($) => $.users.failed.delete), async () => {
                      // A connection the person added after the list was read is not deleted unseen.
                      const added = (await client.admin.profiles.personal({ userId: user.id })).profiles.length;
                      if (added > 0) throw new Error(t(($) => $.users.addedSince, { count: added }));
                      await client.admin.users.delete({ userId: user.id, username: user.username ?? "" });
                      setSelected(null);
                    }, t(($) => $.users.done.deleted));
                  })()
                }
              />
            ) : (
            <>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => $.users.deleteTitle, { name: user.username ?? nameOf(user) })}</AlertDialogTitle>
              <AlertDialogDescription>{t(($) => $.users.deleteLead)}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogBody>
              {user.personalProfiles > 0 ? (
                <>
                  <p className="text-body-1">{t(($) => $.users.deleteProfiles, { count: user.personalProfiles })}</p>
                  <div>
                    <Button appearance="secondary" size="small" onClick={() => setGiving(true)}>
                      {t(($) => $.users.give)}
                    </Button>
                  </div>
                </>
              ) : (
                <p className="text-body-1 text-fg-muted">{t(($) => $.users.deleteNoProfiles)}</p>
              )}
            </AlertDialogBody>
            <AlertDialogFooter>
              <AlertDialogCancel>{t(($) => $.cancel)}</AlertDialogCancel>
              <AlertDialogAction
                appearance="danger"
                onClick={() => {
                  setDialog(null);
                  void act(t(($) => $.users.failed.delete), async () => {
                    await client.admin.users.delete({ userId: user.id, username: user.username ?? "" });
                    setSelected(null);
                  }, t(($) => $.users.done.deleted));
                }}
              >
                {t(($) => $.users.deleteButton)}
              </AlertDialogAction>
            </AlertDialogFooter>
            </>
            )}
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {user ? (
        <AddGroupDialog
          open={dialog === "addGroup"}
          onOpenChange={(o) => !o && setDialog(null)}
          person={nameOf(user)}
          groups={localGroups.filter((g) => !user.localGroups.includes(g))}
          onAdd={async (name) => {
            const ok = await act(t(($) => $.users.failed.joinGroup), () => client.admin.groups.addMembers({ name, members: [user.id] }), t(($) => $.users.joinedGroup, { group: name }));
            if (ok) setDialog(null);
          }}
        />
      ) : null}
      {user ? <AddRoleDialog open={dialog === "addRole"} onOpenChange={(o) => !o && setDialog(null)} roles={roles.data?.roles ?? []} profiles={profiles} person={nameOf(user)} onAdd={async (assignment) => {
        const ok = await act(t(($) => $.users.failed.addRole), () => client.admin.users.setRoles({ userId: user.id, assignments: [...directOf(user), assignment] }), t(($) => $.users.done.roleAdded));
        if (ok) setDialog(null);
      }} /> : null}
      <NewAccountDialog open={dialog === "create"} onOpenChange={(o) => !o && setDialog(null)} roles={roles.data?.roles ?? []} groups={localGroups} onCreate={async (input) => {
        try {
          const out = await client.admin.users.create(input);
          setDialog(null);
          users.reload();
          setLink(out);
        } catch (error) {
          toast.add({ title: t(($) => $.users.failed.create), description: message(error), type: "danger" });
        }
      }} />
      <Dialog open={link !== null} onOpenChange={(o) => !o && setLink(null)} size="md">
        <DialogContent data-testid="setup-link">
          <DialogHeader>
            <DialogTitle>{t(($) => $.link.title)}</DialogTitle>
            <DialogDescription>
              {t(($) => $.link.lead, { time: link ? new Intl.DateTimeFormat(format.locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(link.expiresMs)) : "" })} <InfoHint label={t(($) => $.link.hintLabel)}>{t(($) => $.link.hint)}</InfoHint>
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Code className="break-all">{link?.url}</Code>
          </DialogBody>
          <DialogFooter>
            <Button appearance="secondary" onClick={() => void navigator.clipboard?.writeText(link?.url ?? "").then(() => toast.add({ title: t(($) => $.link.copied), type: "success" }), () => undefined)}>{t(($) => $.link.copy)}</Button>
            <Button appearance="primary" onClick={() => setLink(null)}>
              {t(($) => $.link.done)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AssignmentRow({ grant, where, onRemove, busy }: { grant: RoleGrant; where: string; onRemove(): void; busy: boolean }) {
  // An administrator reads someone else's roles: "given directly", never "assigned to you".
  const { t } = useTranslation("admin");
  return (
    <div className="flex items-center gap-inline-md rounded-md border border-border-subtle px-inset-sm py-inset-xs" data-assignment={grant.role} data-via={grant.via}>
      <Badge variant={grant.role === "admin" ? "info" : "neutral"}>{grant.role}</Badge>
      <span className="min-w-0 flex-1 text-caption-1 text-fg-muted">
        <b className="text-fg">{where}</b> · {grant.via === "direct" ? t(($) => $.via.direct) : viaText(grant.via)}
      </span>
      {grant.via === "direct" ? (
        <Button size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.users.removeAssignment, { role: grant.role, where })} onClick={onRemove}>
          {t(($) => $.remove)}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The delete dialog's Give step (DOC-25 OQ 38 (a)): the person's personal connections by name, the
 * account they go to, then the delete. Only connections move: their SSH hosts and proxies go with
 * the account, and the step says so.
 */
function GiveConnections({ client, user, busy, onGive }: { client: MightyClient; user: UserSummary; busy: boolean; onGive(profileIds: string[], to: UserSummary): void }) {
  const { t } = useTranslation("admin");
  const owned = useLoad(() => client.admin.profiles.personal({ userId: user.id }), [client, user.id]);
  // shortcut: the first 500 accounts that are on; a server with more needs a search here.
  const people = useLoad(() => client.admin.users.list({ disabled: false }), [client]);
  const others = (people.data?.users ?? []).filter((u) => u.id !== user.id);
  const [to, setTo] = useState("");
  const receiver = others.find((u) => u.id === to);
  const ids = owned.data?.profiles.map((p) => p.id) ?? [];
  const failed = owned.error ?? people.error;
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{t(($) => $.give.title, { name: user.username ?? nameOf(user) })}</AlertDialogTitle>
        <AlertDialogDescription>{t(($) => $.give.lead)}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogBody className="flex flex-col gap-stack-lg">
        {failed ? (
          <Failure error={failed} onRetry={() => { owned.reload(); people.reload(); }} />
        ) : owned.loading ? (
          <Skeleton variant="text" />
        ) : (
          <ul aria-label={t(($) => $.give.connections)} data-testid="give-connections" className="flex flex-col gap-stack-xs">
            {owned.data?.profiles.map((p) => (
              <li key={p.id} className="flex min-w-0 items-baseline gap-inline-sm">
                <span className="truncate text-body-1">{p.name}</span>
                <span className="text-caption-1 text-fg-muted">{p.tool}</span>
              </li>
            ))}
          </ul>
        )}
        <Field>
          <FieldLabel>{t(($) => $.give.to)}</FieldLabel>
          <Select aria-label={t(($) => $.give.to)} items={Object.fromEntries(others.map((u) => [u.id, nameOf(u)]))} value={to || null} onValueChange={(v) => setTo(v ?? "")} placeholder={t(($) => $.give.pick)}>
            {others.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {nameOf(u)} <span className="text-caption-1 text-fg-muted">{u.username ?? u.email ?? u.id}</span>
              </SelectItem>
            ))}
          </Select>
        </Field>
        <p className="text-caption-1 text-fg-muted">{t(($) => $.give.keep)}</p>
      </AlertDialogBody>
      <AlertDialogFooter>
        <AlertDialogCancel>{t(($) => $.cancel)}</AlertDialogCancel>
        <Button appearance="danger" disabled={!receiver || ids.length === 0} loading={busy} onClick={() => receiver && onGive(ids, receiver)}>
          {t(($) => $.give.submit)}
        </Button>
      </AlertDialogFooter>
    </>
  );
}

function AddRoleDialog({ open, onOpenChange, roles, profiles, person, onAdd }: { open: boolean; onOpenChange(open: boolean): void; roles: readonly RoleInfo[]; profiles: readonly ProfileChoice[]; person: string; onAdd(a: { role: string; scope: string[] | null }): Promise<void> }) {
  const { t } = useTranslation("admin");
  const [role, setRole] = useState("");
  const [where, setWhere] = useState<WhereValue>(EVERYWHERE);
  const [busy, setBusy] = useState(false);
  const grantable = roles.filter((r) => r.id !== "member");
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { setRole(""); setWhere(EVERYWHERE); } }} size="md">
      <DialogContent data-testid="add-role">
        <DialogHeader>
          <DialogTitle>{t(($) => $.addRole.title, { name: person })}</DialogTitle>
          <DialogDescription>{t(($) => $.addRole.lead)}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-lg">
          <Field>
            <FieldLabel>{t(($) => $.addRole.role)}</FieldLabel>
            <Select aria-label={t(($) => $.addRole.role)} items={Object.fromEntries(grantable.map((r) => [r.id, roleName(r, t)]))} value={role || null} onValueChange={(v) => setRole(v ?? "")} placeholder={t(($) => $.addRole.pick)}>
              {grantable.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {roleName(r, t)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <WhereField profiles={profiles} value={where} onChange={setWhere} />
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.cancel)}</Button>
          <Button
            appearance="primary"
            disabled={role === ""}
            loading={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                await onAdd({ role, scope: scopeFrom(where) });
                setBusy(false);
              })()
            }
          >
            {t(($) => $.addRole.submit)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewAccountDialog({ open, onOpenChange, roles, groups, onCreate }: { open: boolean; onOpenChange(open: boolean): void; roles: readonly RoleInfo[]; groups: readonly string[]; onCreate(input: { username: string; displayName: string | null; roles: { role: string; scope: null }[] | null; groups: string[] | null }): Promise<void> }) {
  const { t } = useTranslation("admin");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const grantable = roles.filter((r) => r.id !== "member");
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { setUsername(""); setDisplayName(""); setRole(""); setChosen([]); } }} size="md">
      <DialogContent data-testid="new-account">
        <DialogHeader>
          <DialogTitle>{t(($) => $.newAccount.title)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.newAccount.lead)} <InfoHint label={t(($) => $.newAccount.hintLabel)}>{t(($) => $.newAccount.hint)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          <Field>
            <FieldLabel>{t(($) => $.newAccount.username)}</FieldLabel>
            <Input value={username} onValueChange={setUsername} autoComplete="off" spellCheck={false} />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.newAccount.displayName)}</FieldLabel>
            <Input value={displayName} onValueChange={setDisplayName} autoComplete="off" />
          </Field>
          <Field>
            <FieldLabel>{t(($) => $.newAccount.role)}</FieldLabel>
            <Select aria-label={t(($) => $.addRole.role)} items={Object.fromEntries(grantable.map((r) => [r.id, roleName(r, t)]))} value={role || null} onValueChange={(v) => setRole(v ?? "")} placeholder={t(($) => $.newAccount.noRole)}>
              {grantable.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {roleName(r, t)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          {groups.length > 0 ? (
            <Field>
              <FieldLabel>{t(($) => $.users.newGroups)}</FieldLabel>
              <MultiSelect<string> items={[...groups]} value={chosen} onValueChange={setChosen} placeholder={t(($) => $.users.newGroupsPlaceholder)} emptyMessage={t(($) => $.users.noSuchGroup)} clearLabel={t(($) => $.people.clear)} removeLabel={(name) => t(($) => $.people.remove, { name })}>
                {(g: string) => (
                  <ComboboxItem key={g} value={g}>
                    {g}
                  </ComboboxItem>
                )}
              </MultiSelect>
            </Field>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.cancel)}</Button>
          <Button
            appearance="primary"
            disabled={username.trim() === ""}
            loading={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                await onCreate({ username: username.trim(), displayName: displayName.trim() || null, roles: role ? [{ role, scope: null }] : null, groups: chosen.length > 0 ? chosen : null });
                setBusy(false);
              })()
            }
          >
            {t(($) => $.newAccount.submit)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


/** Add a person to one of the local groups they are not in yet. */
function AddGroupDialog({ open, onOpenChange, person, groups, onAdd }: { open: boolean; onOpenChange(open: boolean): void; person: string; groups: readonly string[]; onAdd(name: string): Promise<void> }) {
  const { t } = useTranslation("admin");
  const [group, setGroup] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setGroup(""); }} size="sm">
      <DialogContent data-testid="add-group">
        <DialogHeader>
          <DialogTitle>{t(($) => $.users.addToGroupTitle, { name: person })}</DialogTitle>
          <DialogDescription>{t(($) => $.users.addToGroupLead)}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel>{t(($) => $.users.group)}</FieldLabel>
            <Select aria-label={t(($) => $.users.group)} items={Object.fromEntries(groups.map((g) => [g, g]))} value={group || null} onValueChange={(v) => setGroup(v ?? "")} placeholder={t(($) => $.users.pickGroup)}>
              {groups.map((g) => (
                <SelectItem key={g} value={g}>
                  {g}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.cancel)}
          </Button>
          <Button
            appearance="primary"
            disabled={group === ""}
            loading={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                await onAdd(group);
                setBusy(false);
              })()
            }
          >
            {t(($) => $.users.addToGroup)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
