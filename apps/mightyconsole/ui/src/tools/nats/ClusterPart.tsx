// The cluster part of a stream's Info and the dialogs of its actions (§6.4, DOC-21 Open question
// 145; TSK-259, mockup frames s-stepdown, s-peer-remove, s-r1; TSK-345, nats-info-tables i-*): the
// cluster's name and "Step down leader…" beside the title, the peers, and a menu on each peer with
// "Remove from the stream…". A stream on one replica has no other server to lead it, and removing its
// only peer loses every message (lab, NATS 2.12.15), so both are off there with the reason; on one
// server there is no cluster part.
import { useState } from "react";
import { EmptyPart } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import type { Refusal } from "@/app/access";
import { Gated, deniedItem } from "@/app/access-ui";
import type { NatsStreamInfo } from "@/gen/api";
import { cn } from "@/lib/cn";
import { Copy, Delete, MoreHorizontal, Server } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import type { DescribedError } from "../types";
import { ConfirmDialog } from "./JetStreamDialogs";
import { formatCount } from "./format";
import { Section, SectionRow } from "./parts";

/** Whether the stream has another server to move to or to lose: more than one replica. */
export const hasPeers = (info: NatsStreamInfo): boolean => (info.cluster?.replicas.length ?? 0) > 0;

export interface ClusterPartProps {
  info: NatsStreamInfo;
  /** Why Step down is refused to this person, or null. */
  stepGate: Refusal | null;
  /** Why Remove is refused to this person, or null. */
  removeGate: Refusal | null;
  onStepDown(): void;
  onRemove(peer: string): void;
  onCopy(peer: string): void;
}

export function ClusterPart({ info, stepGate, removeGate, onStepDown, onRemove, onCopy }: ClusterPartProps) {
  const { t } = useTranslation("nats");
  const cluster = info.cluster;
  const title = t(($) => $.term.clusterTitle);
  if (!cluster)
    return (
      <Section title={title}>
        <EmptyPart icon={Server} title={t(($) => $.stream.singleServer)} />
      </Section>
    );
  const alone = !hasPeers(info);
  const peers = [
    ...(cluster.leader ? [{ name: cluster.leader, leader: true, good: true, text: "" }] : []),
    ...cluster.replicas.map((p) => ({
      name: p.name,
      leader: false,
      good: p.current && !p.offline,
      text: `${p.offline ? t(($) => $.stream.offline) : p.current ? t(($) => $.stream.current) : t(($) => $.stream.catchingUp)}${p.lag !== undefined ? ` · ${t(($) => $.value.lag, { n: formatCount(p.lag) })}` : ""}`,
    })),
  ];
  return (
    <Section
      title={title}
      note={cluster.name}
      action={
        <Gated refusal={stepGate}>
          <Button appearance="secondary" size="small" onClick={onStepDown} disabled={alone} title={alone ? t(($) => $.clusterOps.stepDownOne) : undefined}>
            {t(($) => $.clusterOps.stepDown)}
          </Button>
        </Gated>
      }
    >
      <ul className="flex flex-col">
        {peers.map((p) => (
          <SectionRow key={p.name}>
            <span className="min-w-0 flex-1 truncate" title={p.name}>
              {p.name}
            </span>
            {p.leader ? (
              <Badge appearance="tint" variant="success">
                {t(($) => $.term.leader)}
              </Badge>
            ) : (
              <span className={cn("shrink-0 tabular-nums", p.good ? "text-fg-muted" : "text-warning-fg")}>{p.text}</span>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" size="small" aria-label={t(($) => $.clusterOps.peerActions, { name: p.name })} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onCopy(p.name)}>
                  <Icon icon={Copy} /> {t(($) => $.clusterOps.copyPeer)}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onRemove(p.name)} {...(alone ? { disabled: true, title: t(($) => $.clusterOps.removeOne) } : deniedItem(removeGate))}>
                  <Icon icon={Delete} /> {t(($) => $.clusterOps.removeAction)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SectionRow>
        ))}
      </ul>
    </Section>
  );
}

/** The Select value for "any current replica": `*` is not a name a server can have in a subject-like name list. */
const ANY = "*";

export interface StepDownDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  info: NatsStreamInfo;
  busy: boolean;
  error: DescribedError | null;
  /** `preferred` is a server's name; absent: any current replica. */
  onStepDown(preferred: string | undefined): void;
}

/** Moves the stream's leader: a Write with a confirmation (Open question 145). */
export function StepDownDialog({ open, onOpenChange, info, busy, error, onStepDown }: StepDownDialogProps) {
  const { t } = useTranslation("nats");
  const [preferred, setPreferred] = useState(ANY);
  const candidates = (info.cluster?.replicas ?? []).filter((p) => p.current && !p.offline).map((p) => p.name);
  const leader = info.cluster?.leader ?? "";
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (o) setPreferred(ANY);
        onOpenChange(o);
      }}
      title={t(($) => $.clusterOps.stepTitle, { name: info.config.name, leader })}
      description={t(($) => $.clusterOps.stepBody, { others: candidates.join(", ") })}
      confirm={t(($) => $.clusterOps.stepConfirm)}
      danger={false}
      disabled={candidates.length === 0}
      busy={busy}
      error={error}
      onConfirm={() => onStepDown(preferred === ANY ? undefined : preferred)}
    >
      <Field>
        <FieldLabel>{t(($) => $.clusterOps.prefer)}</FieldLabel>
        <Select<string> items={[{ value: ANY, label: t(($) => $.clusterOps.preferAny) }, ...candidates.map((n) => ({ value: n, label: n }))]} value={preferred} onValueChange={(v) => setPreferred(v ?? ANY)}>
          <SelectItem value={ANY}>{t(($) => $.clusterOps.preferAny)}</SelectItem>
          {candidates.map((n) => (
            <SelectItem key={n} value={n}>
              {n}
            </SelectItem>
          ))}
        </Select>
        <FieldDescription>{t(($) => $.clusterOps.preferHint, { names: candidates.join(", ") })}</FieldDescription>
      </Field>
    </ConfirmDialog>
  );
}

export interface RemovePeerDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  info: NatsStreamInfo;
  peer: string;
  /** How many servers the cluster has, when the server said (its connect URLs); null when unknown. */
  servers: number | null;
  profileName: string;
  busy: boolean;
  error: DescribedError | null;
  onRemove(): void;
}

/** Takes a peer out of the stream: Destructive, the stream's name typed (Open question 145). */
export function RemovePeerDialog({ open, onOpenChange, info, peer, servers, profileName, busy, error, onRemove }: RemovePeerDialogProps) {
  const { t } = useTranslation("nats");
  const [typed, setTyped] = useState("");
  const name = info.config.name;
  const replicas = info.config.replicas;
  const noSpare = servers !== null && servers <= replicas;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (o) setTyped("");
        onOpenChange(o);
      }}
      title={t(($) => $.clusterOps.removeTitle, { peer, name, profile: profileName })}
      description={t(($) => $.clusterOps.removeBody, { peer, name })}
      confirm={t(($) => $.clusterOps.removeConfirm, { peer })}
      disabled={typed !== name}
      busy={busy}
      error={error}
      onConfirm={onRemove}
    >
      {noSpare ? (
        <Alert intent="warning">
          <AlertTitle>{t(($) => $.clusterOps.noSpareTitle)}</AlertTitle>
          <AlertDescription>{t(($) => $.clusterOps.noSpare, { cluster: info.cluster?.name ?? "", servers: String(servers), name, replicas: String(replicas), left: String(replicas - 1) })}</AlertDescription>
        </Alert>
      ) : null}
      <Field>
        <FieldLabel>{t(($) => $.toast.typeToConfirm, { name })}</FieldLabel>
        <Input value={typed} onValueChange={setTyped} className="font-mono" autoComplete="off" spellCheck={false} placeholder={name} />
      </Field>
    </ConfirmDialog>
  );
}
