// Move to… (DOC-27 §3.4; mockup move-menu, move-to-ws, move-refused, move-shared, decisions 11
// and 12): a connection changes owner with `profiles.move`. Personal → a workspace only by its
// owner when they are a workspace admin there; a workspace → Shared with `profiles.manage`; a
// workspace → another workspace with admin rights in both; never back to Personal (Duplicate as
// personal copies the settings, never the secrets). A route or SSH host the new owner does not own
// is replaced first. The server decides each case again; this dialog only says what it would.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import type { Me } from "@/gen/api";
import { Copy } from "@/lib/icons";
import { useRoutes } from "@/profiles/routes";
import type { ProfileRecord } from "@/profiles/record";
import { useSshHosts } from "@/profiles/ssh-hosts";
import { holdsAnywhere } from "../access";
import { useAccess } from "../access-ui";
import type { MightyClient } from "../client";
import { describeError } from "../messages";
import { ErrorState } from "../states";
import type { DescribedError } from "@/tools/types";
import { HintLabel } from "../form-parts";
import { OwnerIcon } from "../workspaces/OwnerChoice";
import { type OwnerKey, PERSONAL, SHARED, ownerKey, ownerLabel, ownerWire, workspaceNames, workspaceOf } from "../workspaces/owners";

/** Why the person cannot move `profile` to `to`, or `null` when they may (the server's rules, DOC-27 §3.4). */
export type MoveRefusal = "personal" | "notAdmin" | "notEditable" | "manage" | "personalToShared" | null;

export function moveRefusal(me: Pick<Me, "permissions" | "workspaces"> | null, profile: Pick<ProfileRecord, "owner" | "access">, to: OwnerKey): MoveRefusal {
  const from = ownerKey(profile.owner);
  if (to === PERSONAL) return "personal";
  const editable = profile.access === undefined || profile.access === "owner" || profile.access === "edit";
  const ws = workspaceOf(to);
  if (ws) {
    if (!me?.workspaces.some((w) => w.id === ws && w.admin)) return "notAdmin";
    return editable ? null : "notEditable";
  }
  if (from === PERSONAL) return "personalToShared";
  return me && holdsAnywhere(me, "profiles.manage") ? null : "manage";
}

export interface OwnerMoveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: MightyClient;
  profile: ProfileRecord;
  onMoved: () => Promise<void> | void;
  /** Opens Add connection with this one's settings, owned by the person (no secrets). */
  onDuplicatePersonal?: (profile: ProfileRecord) => void;
}

const DIRECT = "__direct__";

export function OwnerMoveDialog({ open, onOpenChange, client, profile, onMoved, onDuplicatePersonal }: OwnerMoveDialogProps) {
  const { t } = useTranslation("workspaces");
  const { me } = useAccess();
  const names = workspaceNames(me);
  const routes = useRoutes();
  const hosts = useSshHosts();
  const from = ownerKey(profile.owner);
  const targets = useMemo(() => [PERSONAL, ...(me?.workspaces ?? []).map((w) => `workspace:${w.id}`), SHARED].filter((o) => o !== from), [me, from]);
  const firstAllowed = targets.find((o) => moveRefusal(me, profile, o) === null) ?? null;
  const [to, setTo] = useState<OwnerKey | null>(firstAllowed);
  const [route, setRoute] = useState<string | null>(null);
  const [host, setHost] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  useEffect(() => {
    if (!open) return;
    setTo(firstAllowed);
    setRoute(null);
    setHost(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, profile.id]);

  const reasonText = (r: MoveRefusal, target: OwnerKey): string => {
    switch (r) {
      case "personal":
        return t(($) => $.move.refusedPersonal);
      case "notAdmin":
        return t(($) => $.move.refusedNotAdmin);
      case "notEditable":
        return t(($) => $.move.refusedNotEditable);
      case "manage":
        return t(($) => $.move.refusedManage);
      case "personalToShared":
        return t(($) => $.move.refusedPersonalToShared);
      default:
        return target === SHARED ? t(($) => $.move.toShared) : t(($) => $.move.toWorkspace);
    }
  };

  // What cannot follow: a route or SSH host of the old owner (DOC-27 §3.4).
  const routeId = typeof profile.fields["routeId"] === "string" && profile.fields["routeId"] !== "" ? profile.fields["routeId"] : null;
  const hostId = typeof profile.fields["sshHostId"] === "string" && profile.fields["sshHostId"] !== "" ? profile.fields["sshHostId"] : null;
  const currentRoute = routeId ? routes.find((r) => r.id === routeId) : undefined;
  const currentHost = hostId ? hosts.find((h) => h.id === hostId) : undefined;
  const routeStays = to !== null && routeId !== null && (currentRoute === undefined || ownerKey(currentRoute.owner) !== to);
  const hostStays = to !== null && hostId !== null && (currentHost === undefined || ownerKey(currentHost.owner) !== to);
  const routeChoices = to ? routes.filter((r) => ownerKey(r.owner) === to && r.confirmed) : [];
  const hostChoices = to ? hosts.filter((h) => ownerKey(h.owner) === to) : [];
  const ready = to !== null && (!routeStays || route !== null) && (!hostStays || host !== null);
  const fromLabel = ownerLabel(from, names);

  const move = async () => {
    if (!to) return;
    setBusy(true);
    setError(null);
    try {
      await client.profiles.move({
        id: profile.id,
        owner: ownerWire(to),
        ...(hostStays && host ? { sshHostId: host } : {}),
        ...(routeStays && route !== null ? { routeId: route === DIRECT ? "" : route } : {}),
      });
      await onMoved();
      onOpenChange(false);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const nowhere = firstAllowed === null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="md">
      <DialogContent data-testid="owner-move">
        <DialogHeader>
          <DialogTitle>{t(($) => $.move.title, { name: profile.name })}</DialogTitle>
          <DialogDescription>{from === PERSONAL ? t(($) => $.move.fromPersonal) : t(($) => $.move.from, { owner: fromLabel })}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          <RadioGroup aria-label={t(($) => $.move.to)} value={to ?? ""} onValueChange={(v) => setTo(String(v))}>
            {targets.map((o) => {
              const refusal = moveRefusal(me, profile, o);
              return (
                <label key={o} className="flex items-start gap-inline-sm" data-move-target={o} aria-disabled={refusal !== null || undefined}>
                  <RadioGroupItem value={o} disabled={refusal !== null} />
                  <span className="flex flex-col">
                    <span className={`flex items-center gap-inline-xs text-body-1 ${refusal ? "text-fg-disabled" : ""}`}>
                      <OwnerIcon owner={o} />
                      {ownerLabel(o, names)}
                      {refusal === "personal" && from !== PERSONAL ? <InfoHint label={t(($) => $.move.personalAbout)}>{t(($) => $.move.personalHint)}</InfoHint> : null}
                    </span>
                    <span className="text-caption-1 text-fg-muted">{reasonText(refusal, o)}</span>
                  </span>
                </label>
              );
            })}
          </RadioGroup>
          {nowhere ? (
            <Alert intent="info" data-testid="move-nowhere">
              <AlertTitle>{t(($) => $.move.nowhere)}</AlertTitle>
              <AlertDescription>{from === PERSONAL ? t(($) => $.move.nowherePersonal) : t(($) => $.move.nowhereLine)}</AlertDescription>
            </Alert>
          ) : null}
          {!nowhere && hostStays ? (
            <Field>
              <HintLabel hint={t(($) => $.move.hostHint, { owner: ownerLabel(to ?? from, names) })}>{t(($) => $.move.host)}</HintLabel>
              <Select aria-label={t(($) => $.move.host)} placeholder={t(($) => $.move.pickHost)} items={hostChoices.map((h) => ({ value: h.id, label: h.name }))} value={host} onValueChange={(v) => setHost(v ? String(v) : null)}>
                {hostChoices.map((h) => (
                  <SelectItem key={h.id} value={h.id}>
                    {h.name}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          ) : null}
          {!nowhere && routeStays ? (
            <Field>
              <HintLabel hint={t(($) => $.move.routeHint, { route: currentRoute?.name ?? routeId ?? "", owner: ownerLabel(to ?? from, names) })}>{t(($) => $.move.route)}</HintLabel>
              <Select
                aria-label={t(($) => $.move.route)}
                placeholder={t(($) => $.move.pickRoute, { owner: ownerLabel(to ?? from, names) })}
                items={[{ value: DIRECT, label: t(($) => $.conns.direct) }, ...routeChoices.map((r) => ({ value: r.id, label: r.name }))]}
                value={route}
                onValueChange={(v) => setRoute(v ? String(v) : null)}
              >
                {routeChoices.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name}
                  </SelectItem>
                ))}
                <SelectItem value={DIRECT}>{t(($) => $.conns.direct)}</SelectItem>
              </Select>
            </Field>
          ) : null}
          {!nowhere && to !== null && from === PERSONAL ? (
            <Alert intent="warning">
              <AlertTitle>{t(($) => $.move.noWayBack)}</AlertTitle>
              <AlertDescription>{t(($) => $.move.secretsMove)}</AlertDescription>
            </Alert>
          ) : null}
          {!nowhere && to !== null && from !== PERSONAL ? (
            <Alert intent="warning">
              <AlertTitle>{t(($) => $.move.assignmentsGo)}</AlertTitle>
              <AlertDescription>{t(($) => $.move.assignmentsGoLine, { name: profile.name, owner: fromLabel })}</AlertDescription>
            </Alert>
          ) : null}
          {error ? <ErrorState error={error} /> : null}
        </DialogBody>
        <DialogFooter>
          {nowhere && from !== PERSONAL && onDuplicatePersonal && me && holdsAnywhere(me, "profiles.personal") ? (
            <Button
              appearance="secondary"
              className="me-auto"
              onClick={() => {
                onOpenChange(false);
                onDuplicatePersonal(profile);
              }}
            >
              <Icon icon={Copy} /> {t(($) => $.move.duplicatePersonal)}
            </Button>
          ) : null}
          {nowhere ? (
            <Button appearance="primary" onClick={() => onOpenChange(false)}>
              {t(($) => $.action.close, { ns: "common" })}
            </Button>
          ) : (
            <>
              <Button appearance="secondary" onClick={() => onOpenChange(false)}>
                {t(($) => $.action.cancel, { ns: "common" })}
              </Button>
              <Button appearance="primary" loading={busy} disabled={!ready} onClick={() => void move()}>
                {t(($) => $.move.button, { owner: ownerLabel(to ?? from, names) })}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
