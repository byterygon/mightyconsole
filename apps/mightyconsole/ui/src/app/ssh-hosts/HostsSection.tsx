// Settings → SSH hosts (DOC-23 §10, TSK-114 frames routes-hosts and routes-host-in-use; TSK-144):
// every saved login the person sees, with its address, user, authentication, trusted host key and
// who uses it; New SSH host and Edit open the host editor. A host that a profile names is not
// deleted: Delete explains why and lists them, with Open; a host nobody uses is deleted after the
// server's confirmation (typing its name).
import { useMemo, useState } from "react";
import { AlertDialog, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import type { SshHostView } from "@/gen/api";
import { Add, ArrowExport, Delete, Edit } from "@/lib/icons";
import { authLabel, addressOf, authOf, deleteHost, useSshHosts } from "@/profiles/ssh-hosts";
import type { MightyClient } from "../client";
import { keyTypeLabel } from "../dialogs/HostKeyDialog";
import { describeError } from "../messages";
import { ErrorState } from "../states";
import type { DescribedError } from "@/tools/types";
import { HostEditor } from "./HostEditor";
import { isProfile, toolLabel } from "./tool-label";
import { useFormat } from "@/i18n/format";
import type { TFunction } from "i18next";
import { InfoHint } from "@/components/ui/info-hint";
import { useTranslation } from "react-i18next";
import { ALL_OWNERS, OwnerCell, OwnerFilter, ownerMatches } from "../workspaces/OwnerChoice";
import { type OwnerKey, ownerKey, ownerLabel, workspaceNames } from "../workspaces/owners";
import { useAccess } from "../access-ui";
import { OwnerMoveDialog, movable } from "../dialogs/OwnerMoveDialog";

export interface HostsSectionProps {
  client: MightyClient;
  /** Opens a profile that uses a host (its editor). */
  onOpenProfile?: (profileId: string, tool: string) => void;
  /** Only this owner's hosts, and new ones are its (a workspace's settings); every owner, with a filter, without it. */
  owner?: OwnerKey;
  /** Whether New SSH host is offered (not to a workspace's assigned people or tenant administrators). */
  canAdd?: boolean;
}

const shortKey = (fingerprint: string) => (fingerprint.length > 22 ? `${fingerprint.slice(0, 13)}…${fingerprint.slice(-5)}` : fingerprint);

function usedBy(t: TFunction<"sshHosts">, host: SshHostView): string[] {
  const names = host.usedBy.map((u) => `${toolLabel(t, u.tool)} ${u.name}`);
  if (host.usedByHidden > 0) names.push(t(($) => $.hidden, { count: host.usedByHidden }));
  return names;
}

export function HostsSection({ client, onOpenProfile, owner, canAdd = true }: HostsSectionProps) {
  const { t } = useTranslation("workspaces");
  const { t: th } = useTranslation("sshHosts");
  const fmt = useFormat();
  const { me } = useAccess();
  const [moving, setMoving] = useState<SshHostView | null>(null);
  const every = useSshHosts();
  const hosts = useMemo(() => (owner === undefined ? every : every.filter((h) => ownerKey(h.owner) === owner)), [every, owner]);
  const [ownerFilter, setOwnerFilter] = useState(ALL_OWNERS);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<{ host?: SshHostView } | null>(null);
  const [inUse, setInUse] = useState<SshHostView | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const owned = hosts.filter((h) => ownerMatches(ownerFilter, ownerKey(h.owner)));
    if (f === "") return owned;
    return owned.filter((h) => [h.name, addressOf(h.fields), h.fields.username].some((s) => s.toLowerCase().includes(f)));
  }, [hosts, filter, ownerFilter]);
  const names = workspaceNames(me);
  const sort = useTableSort<SshHostView>(null, "sshHosts", {
    name: (h) => h.name,
    owner: (h) => ownerLabel(ownerKey(h.owner), names),
    address: (h) => addressOf(h.fields),
    user: (h) => h.fields.username,
    auth: (h) => authLabel(th, authOf(h.fields)),
    hostKey: (h) => (h.fields.hostKey ? `${keyTypeLabel(h.fields.hostKey.algorithm)} · ${h.fields.hostKey.fingerprintSha256}` : undefined),
    usedBy: (h) => h.usedBy.length + h.usedByHidden,
  });

  const remove = async (host: SshHostView) => {
    setError(null);
    if (host.usedBy.length + host.usedByHidden > 0) return setInUse(host);
    try {
      await deleteHost(client, host);
    } catch (e) {
      setError(describeError(e));
    }
  };

  return (
    <div className="flex flex-col gap-stack-sm">
      <div className="flex items-start gap-inline-md">
        <div className="flex min-w-0 flex-1 flex-col gap-stack-xs">
          <h3 className="text-subtitle-2">{th(($) => $.title)}</h3>
          <p className="text-body-1 text-fg-muted">
            {th(($) => $.count, { count: hosts.length })}
          </p>
        </div>
        {canAdd ? (
          <Button appearance="primary" onClick={() => setEditing({})}>
            <Icon icon={Add} /> {th(($) => $.new)}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-inline-sm">
        <Input aria-label={th(($) => $.filter)} value={filter} onValueChange={setFilter} placeholder={th(($) => $.filterPlaceholder)} className="w-panel-xs" />
        {owner === undefined ? <OwnerFilter value={ownerFilter} onChange={setOwnerFilter} present={hosts.map((h) => ownerKey(h.owner))} /> : null}
      </div>
      {error ? <ErrorState error={error} /> : null}
      <Table aria-label={th(($) => $.title)} size="small" {...columnWidths(owner === undefined ? "sshHosts.owner" : "sshHosts")}>
        <TableHeader>
          <TableRow>
            <TableHead {...sort.head("name")}>{th(($) => $.column.name)}</TableHead>
            {owner === undefined ? <TableHead {...sort.head("owner")}>{t(($) => $.owner.column)}</TableHead> : null}
            <TableHead {...sort.head("address")}>{th(($) => $.column.address)}</TableHead>
            <TableHead {...sort.head("user")}>{th(($) => $.column.user)}</TableHead>
            <TableHead {...sort.head("auth")}>{th(($) => $.column.auth)}</TableHead>
            <TableHead {...sort.head("hostKey")}>{th(($) => $.column.hostKey)}</TableHead>
            <TableHead {...sort.head("usedBy")}>{th(($) => $.column.usedBy)}</TableHead>
            <TableHead align="end" resizable={false}>
              <span className="sr-only">{th(($) => $.column.actions)}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.length === 0 ? (
            <TableRow>
              <TableCell colSpan={owner === undefined ? 8 : 7} className="text-fg-muted">
                {hosts.length === 0 ? th(($) => $.empty) : th(($) => $.noMatch)}
              </TableCell>
            </TableRow>
          ) : (
            sort.rows(shown).map((h) => {
              const editable = h.access === "owner" || h.access === "edit";
              const used = h.usedBy.length + h.usedByHidden > 0;
              return (
                <TableRow key={h.id}>
                  <TableCell>
                    <b>{h.name}</b>
                  </TableCell>
                  {owner === undefined ? (
                    <TableCell>
                      <OwnerCell owner={ownerKey(h.owner)} />
                    </TableCell>
                  ) : null}
                  <TableCell className="font-mono">{addressOf(h.fields)}</TableCell>
                  <TableCell className="font-mono">{h.fields.username}</TableCell>
                  <TableCell>{authLabel(th, authOf(h.fields))}</TableCell>
                  <TableCell className="font-mono">{h.fields.hostKey ? `${keyTypeLabel(h.fields.hostKey.algorithm)} · ${shortKey(h.fields.hostKey.fingerprintSha256)}` : <span className="text-fg-muted">{th(($) => $.notTrusted)}</span>}</TableCell>
                  <TableCell className="text-fg-muted">{used ? fmt.list(usedBy(th, h)) : th(($) => $.notUsed)}</TableCell>
                  <TableCell align="end">
                    <span className="inline-flex gap-inline-xs">
                      <IconButton aria-label={th(($) => $.editName, { name: h.name })} title={th(($) => $.edit)} size="small" appearance="subtle" onClick={() => setEditing({ host: h })}>
                        <Icon icon={Edit} />
                      </IconButton>
                      {movable(me, h) ? (
                        <IconButton aria-label={t(($) => $.conns.move, { name: h.name })} title={t(($) => $.conns.move, { name: h.name })} size="small" appearance="subtle" onClick={() => setMoving(h)}>
                          <Icon icon={ArrowExport} />
                        </IconButton>
                      ) : null}
                      <IconButton aria-label={th(($) => $.deleteName, { name: h.name })} title={used ? th(($) => $.inUseSee) : th(($) => $.deleteTitle)} size="small" appearance="subtle" disabled={!editable} onClick={() => void remove(h)}>
                        <Icon icon={Delete} />
                      </IconButton>
                    </span>
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>
      <p className="text-caption-1 text-fg-muted">
        {th(($) => $.writeOnly)}{" "}
        <InfoHint label={th(($) => $.about)}>{th(($) => $.aboutDetail)}</InfoHint>
      </p>
      {moving ? <OwnerMoveDialog open onOpenChange={(o) => !o && setMoving(null)} client={client} host={moving} /> : null}
      {editing ? (
        <HostEditor
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          client={client}
          host={editing.host}
          {...(owner !== undefined ? { ownerByDefault: owner } : {})}
          {...(onOpenProfile
            ? {
                onOpenUser: (id: string) => {
                  const user = editing.host?.usedBy.find((u) => u.id === id);
                  setEditing(null);
                  if (user) onOpenProfile(user.id, user.tool);
                },
              }
            : {})}
        />
      ) : null}
      <AlertDialog open={inUse !== null} onOpenChange={(open) => !open && setInUse(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{th(($) => $.inUse.title, { name: inUse?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {th(($) => $.inUse.lead)}{" "}
              <InfoHint label={th(($) => $.inUse.about)}>{th(($) => $.inUse.aboutDetail)}</InfoHint>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogBody>
            <ul className="flex flex-col gap-stack-xs" aria-label={th(($) => $.column.usedBy)}>
              {inUse?.usedBy.map((u) => (
                <li key={u.id} className="flex items-center gap-inline-sm text-body-1">
                  <span>
                    {toolLabel(th, u.tool)} <b>{u.name}</b>
                  </span>
                  {onOpenProfile && isProfile(u.tool) ? (
                    <Button
                      size="small"
                      appearance="subtle"
                      className="ms-auto"
                      onClick={() => {
                        setInUse(null);
                        onOpenProfile(u.id, u.tool);
                      }}
                    >
                      {th(($) => $.inUse.open)}
                    </Button>
                  ) : null}
                </li>
              ))}
              {inUse && inUse.usedByHidden > 0 ? <li className="text-caption-1 text-fg-muted">{th(($) => $.andHidden, { count: inUse.usedByHidden })}</li> : null}
            </ul>
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel>{th(($) => $.action.close, { ns: "common" })}</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
