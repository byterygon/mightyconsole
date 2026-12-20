// The account button at the end of the title area, its menu, and the person's sessions (TSK-135
// "The account menu", "Your sessions"). The menu shows who the person is, which roles they hold,
// where each applies and how it reached them, when the session started and when it ends; then
// the workspaces they take part in (DOC-27 §3.7); then Sessions, Settings and Sign out. The sessions dialog lists the person's own login sessions
// (`app.sessions.list`) and ends one or all the others (`app.sessions.revoke`): the ended session
// gets Goaway at once, so its live views stop and its tabs show the sign-in.
import { useEffect, useState } from "react";
import { isRpcError } from "@byterygon/ambidex";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Me, SessionRow } from "@/gen/api";
import { Globe, History, Person, Shield, SignOut, Settings as SettingsIcon } from "@/lib/icons";
import type { MightyClient } from "./client";
import { clock, initialsOf, methodText, nameOf, scopeText, viaText } from "./session";
import { InfoHint } from "@/components/ui/info-hint";
import { useTranslation } from "react-i18next";
import { useFormat } from "@/i18n/format";

export interface AccountMenuProps {
  me: Me;
  /** The IdP's name, to say how an OIDC session signed in. */
  idpName: string | null;
  /** When this session started (Unix ms), from the sessions list; unknown until it loads. */
  startedMs: number | null;
  /** The settings shortcut, shown beside the item. */
  settingsBinding?: string;
  onSessions(): void;
  /** "My access": the roles and the permissions they grant. */
  onMyAccess?(): void;
  /** Users and roles, for people who hold `admin.users.read` or `admin.secrets.manage` (`adminReach`). */
  onAdmin?(): void;
  /** The audit log, for people who hold `audit.read`. */
  onAudit?(): void;
  onSettings(): void;
  onSignOut(): void;
  /** One of "Your workspaces" was picked (its settings open there; DOC-27 §3.7). */
  onWorkspace?(id: string): void;
}

/** The initials button and its menu. The button is the first stop after the title area's tools. */
export function AccountMenu({ me, idpName, startedMs, settingsBinding, onSessions, onMyAccess, onAdmin, onAudit, onSettings, onSignOut, onWorkspace }: AccountMenuProps) {
  const { t } = useTranslation("shell");
  const name = nameOf(me);
  const method = methodText(me.method, idpName, t);
  const ends = clock(me.absoluteExpiresMs);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button appearance="subtle" aria-label={t(($) => $.account.button, { name })} data-testid="account-button" className="size-control-md rounded-full border-border bg-accent-subtle p-0 text-caption-1-strong text-accent-subtle-fg hover:bg-accent-subtle-hover" />}
      >
        <span aria-hidden="true">{initialsOf(name)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={t(($) => $.account.label)} className="w-panel-xs">
        <DropdownMenuGroup className="flex flex-col gap-stack-sm p-inset-xs" aria-label={t(($) => $.account.who)} data-testid="account-summary">
          <div className="flex flex-col">
            <span className="break-all text-body-1-strong">{name}</span>
            {me.email && me.email !== name ? <span className="break-all text-caption-1 text-fg-muted">{me.email}</span> : me.username && me.username !== name ? <span className="text-caption-1 text-fg-muted">{me.username}</span> : null}
          </div>
          <div className="flex flex-col gap-stack-xs">
            {me.roles.length === 0 ? <span className="text-caption-1 text-fg-muted">{t(($) => $.account.noRole)}</span> : null}
            {me.roles.map((grant) => (
              <div key={`${grant.role}|${grant.via}|${(grant.scope ?? []).join(",")}`} className="flex flex-wrap items-center gap-inline-sm">
                <Badge variant={grant.role === "admin" ? "info" : "neutral"}>{grant.role}</Badge>
                <span className="text-caption-1 text-fg-muted">
                  {scopeText(grant.scope, t)} · {viaText(grant.via, t)}
                </span>
              </div>
            ))}
          </div>
          <p className="text-caption-1 text-fg-muted">
            {startedMs !== null ? t(($) => $.account.signedInAt, { method, at: clock(startedMs), ends }) : t(($) => $.account.signedIn, { method, ends })}
          </p>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {me.workspaces.length > 0 ? (
          <>
            <DropdownMenuGroup data-testid="account-workspaces">
              <DropdownMenuLabel>{t(($) => $.account.workspaces)}</DropdownMenuLabel>
              {me.workspaces.map((w) => (
                <DropdownMenuItem key={w.id} data-workspace={w.id} onClick={() => onWorkspace?.(w.id)}>
                  <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  <span className="ms-auto ps-inline-lg text-caption-1 text-fg-subtle">{w.admin ? t(($) => $.account.workspaceAdmin) : t(($) => $.account.assigned)}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {onMyAccess ? (
          <DropdownMenuItem onClick={onMyAccess}>
            <Icon icon={Shield} />
            {t(($) => $.access.myAccess)}
          </DropdownMenuItem>
        ) : null}
        {onAdmin ? (
          <DropdownMenuItem onClick={onAdmin}>
            <Icon icon={Person} />
            {t(($) => $.palette.admin)}
          </DropdownMenuItem>
        ) : null}
        {onAudit ? (
          <DropdownMenuItem onClick={onAudit}>
            <Icon icon={History} />
            {t(($) => $.palette.audit)}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={onSessions}>
          <Icon icon={Globe} />
          {t(($) => $.palette.sessions)}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onSettings}>
          <Icon icon={SettingsIcon} />
          {t(($) => $.action.settings)}
          {settingsBinding ? <span className="ms-auto ps-inline-lg text-caption-1 text-fg-subtle">{settingsBinding}</span> : null}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onSignOut}>
          <Icon icon={SignOut} />
          {t(($) => $.palette.signOut)}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function message(error: unknown): string {
  return isRpcError(error) || error instanceof Error ? error.message : String(error);
}

export interface SessionsDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  client: Pick<MightyClient, "app">;
  /** The caller's own session id, from `app.me`. */
  currentId: string;
  /** Told when the list loads: the account menu shows when this session started. */
  onLoaded?(rows: readonly SessionRow[]): void;
}

/** Your sessions: each with its address, sign-in time and last activity; sign out of one or of all the others. */
export function SessionsDialog({ open, onOpenChange, client, currentId, onLoaded }: SessionsDialogProps) {
  const { t } = useTranslation("shell");
  const fmt = useFormat();
  // "28 Nov 2026, 14:05": a date and a time without seconds, in the format locale.
  const when = (ms: number) => new Intl.DateTimeFormat(fmt.locale, { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }).format(new Date(ms));
  const [rows, setRows] = useState<readonly SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    try {
      const out = await client.app.sessions.list({});
      setRows(out.sessions);
      onLoaded?.(out.sessions);
      setError(null);
    } catch (e) {
      setError(message(e));
    }
  };

  useEffect(() => {
    if (!open) return;
    setRows(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const revoke = async (ids: readonly string[], key: string) => {
    setBusy(key);
    try {
      for (const sessionId of ids) await client.app.sessions.revoke({ sessionId });
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  const others = (rows ?? []).filter((r) => r.id !== currentId);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.sessions.title)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.sessions.lead)} <InfoHint label={t(($) => $.sessions.hintLabel)}>{t(($) => $.sessions.hint)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          {error ? (
            <Alert intent="danger">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {rows === null && error === null ? (
            <div aria-busy="true" aria-label={t(($) => $.sessions.loading)} className="flex flex-col gap-stack-sm">
              <Skeleton variant="text" />
              <Skeleton variant="text" />
            </div>
          ) : null}
          {rows !== null ? (
            <Table aria-label={t(($) => $.sessions.title)}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(($) => $.sessions.from)}</TableHead>
                  <TableHead>{t(($) => $.sessions.method)}</TableHead>
                  <TableHead>{t(($) => $.sessions.started)}</TableHead>
                  <TableHead>{t(($) => $.sessions.lastActive)}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t(($) => $.palette.group.actions)}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id} data-session={row.id}>
                    <TableCell>
                      <span className="font-mono">{row.client ?? t(($) => $.sessions.unknownAddress)}</span>
                      {row.id === currentId ? (
                        <Badge variant="success" className="ms-inline-sm">
                          {t(($) => $.sessions.thisBrowser)}
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>{methodText(row.method, null, t)}</TableCell>
                    <TableCell>{when(row.createdMs)}</TableCell>
                    <TableCell>{when(row.lastActivityMs)}</TableCell>
                    <TableCell align="end">
                      {row.id === currentId ? null : (
                        <Button appearance="secondary" size="small" loading={busy === row.id} onClick={() => void revoke([row.id], row.id)}>
                          {t(($) => $.palette.signOut)}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
          <p className="text-caption-1 text-fg-muted">
            {t(($) => $.sessions.endOwn)} <InfoHint label={t(($) => $.sessions.endHintLabel)}>{t(($) => $.sessions.endHint)}</InfoHint>
          </p>
        </DialogBody>
        <DialogFooter>
          <Button appearance="danger" disabled={others.length === 0} loading={busy === "others"} onClick={() => void revoke(others.map((r) => r.id), "others")}>
            {t(($) => $.sessions.signOutOthers)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
