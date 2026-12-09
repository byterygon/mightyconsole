// Compose Down and Clean up (TSK-245; DOC-21 Open questions 115, 116, 118, 119; mockup
// docs/mockups/mightyconsole/docker-compose, frames c-menu, c-down, c-down-done, c-clean,
// c-clean-running, c-clean-done). Both go through the Docker API by the project's label and are
// Destructive (`docker.destroy`): each dialog says what goes and what stays, then the shell asks
// for the project's name (DOC-25's destroy confirmation, checked by the server), as Kubernetes
// deletes and Kafka's offset reset do. Clean up shows `docker.compose.cleanupPreview` first; each
// item can be left out, and an item something else uses is listed as kept and cannot be ticked.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated, useGateFor } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { ErrorState, LoadingRows } from "@/app/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { InfoHint } from "@/components/ui/info-hint";
import type { CleanupItem, CleanupPlan, ComposeCleanupOutput, ComposeDownOutput, ComposeItemResult, ContainerRow } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { ArrowDownload, CheckmarkCircle, Delete, Info, Save, Warning } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError } from "../types";
import { formatBytes } from "./format";

type Kind = "containers" | "volumes" | "networks" | "images";
const KINDS: readonly Kind[] = ["containers", "volumes", "networks", "images"];

/** What Down or Clean up did, kept by the project's tab to show under its head. */
export type ComposeResult = { kind: "down"; at: number; out: ComposeDownOutput } | { kind: "cleanup"; at: number; out: ComposeCleanupOutput };

const names = (list: readonly string[]) => list.join(", ");
const nameOf = (r: { id: string; name: string }) => r.name || r.id;

/** The toast after Down: what went, and how many stayed. */
export function downToast(project: string, out: ComposeDownOutput): { title: string; type: "success" | "warning" } {
  const removed = out.containers.filter((c) => c.error === undefined).length;
  const kept = [...out.containers, ...out.networks].filter((r) => r.error !== undefined).length;
  const t = (count: number) => i18n.t(($) => $.count.container, { ns: "docker", count });
  return kept === 0
    ? { title: i18n.t(($) => $.compose.downDone, { ns: "docker", project, containers: t(removed) }), type: "success" }
    : { title: i18n.t(($) => $.compose.downSome, { ns: "docker", project, containers: t(removed), count: kept }), type: "warning" };
}

/** The toast after Clean up: what it freed, and how many stayed. */
export function cleanupToast(project: string, out: ComposeCleanupOutput): { title: string; type: "success" | "warning" } {
  const kept = KINDS.flatMap((k) => out[k]).filter((r) => r.error !== undefined).length;
  return kept === 0
    ? { title: i18n.t(($) => $.compose.cleanupDone, { ns: "docker", project, size: formatBytes(out.freed) }), type: "success" }
    : { title: i18n.t(($) => $.compose.cleanupSome, { ns: "docker", project, size: formatBytes(out.freed), count: kept }), type: "warning" };
}

function Line({ tone, text, right }: { tone: "ok" | "bad" | "neutral" | "info"; text: string; right?: string | undefined }) {
  const icon = { ok: CheckmarkCircle, bad: Warning, neutral: Info, info: Save }[tone];
  const color = { ok: "text-fg-success", bad: "text-fg-danger", neutral: "text-fg-muted", info: "text-fg-brand" }[tone];
  return (
    <li className="flex items-baseline gap-inline-sm">
      <Icon icon={icon} className={`shrink-0 self-center ${color}`} filled={tone === "ok" || tone === "bad"} />
      <span className="min-w-0">{text}</span>
      <span className="flex-1" />
      {right ? <span className="truncate text-fg-muted">{right}</span> : null}
    </li>
  );
}

function failures(list: readonly ComposeItemResult[]) {
  return list
    .filter((r) => r.error !== undefined)
    .map((r) => (
      <Line
        key={`kept-${r.id}`}
        tone="bad"
        text={r.usedBy.length > 0 ? i18n.t(($) => $.compose.keptUsed, { ns: "docker", name: nameOf(r), users: names(r.usedBy) }) : i18n.t(($) => $.compose.kept, { ns: "docker", name: nameOf(r) })}
        right={r.error}
      />
    ));
}

/** One line per kind of what Down or Clean up did (frames c-down-done, c-clean-done). */
export function ComposeResultLines({ result, project }: { result: ComposeResult; project: string }) {
  const { t } = useTranslation("docker");
  const time = new Date(result.at).toLocaleTimeString(i18n.language);
  const ok = (list: readonly ComposeItemResult[]) => list.filter((r) => r.error === undefined);
  const size = (list: readonly ComposeItemResult[]) => {
    const n = ok(list).reduce((s, r) => s + (r.size ?? 0), 0);
    return n > 0 ? formatBytes(n) : undefined;
  };
  let lines: React.ReactNode[];
  let right: string | undefined;
  if (result.kind === "down") {
    const { out } = result;
    const containers = ok(out.containers);
    const networks = ok(out.networks);
    lines = [
      containers.length > 0 ? <Line key="c" tone="ok" text={t(($) => $.compose.removedContainers, { count: containers.length })} right={names(containers.map(nameOf))} /> : null,
      ...failures(out.containers),
      networks.length > 0 ? <Line key="n" tone="ok" text={t(($) => $.compose.removedNetworks, { names: names(networks.map(nameOf)), count: networks.length })} /> : null,
      ...failures(out.networks),
      <Line key="v" tone="neutral" text={out.volumesKept.length > 0 ? t(($) => $.compose.keptVolumes, { names: names(out.volumesKept) }) : t(($) => $.compose.keptImages)} right={t(($) => $.compose.cleanupRemoves)} />,
      <Line key="s" tone="info" text={t(($) => $.compose.saved, { project })} right={out.configFiles} />,
    ];
  } else {
    const { out } = result;
    right = t(($) => $.compose.freed, { size: formatBytes(out.freed) });
    lines = KINDS.flatMap((k) => {
      const done = ok(out[k]);
      return [done.length > 0 ? <Line key={k} tone="ok" text={t(($) => $.compose.removed[k], { names: names(done.map(nameOf)), count: done.length })} right={size(out[k])} /> : null, ...failures(out[k])];
    });
  }
  return (
    <section aria-label={t(($) => $.compose.result)} className="flex flex-col">
      <div className="flex items-center gap-inline-md border-b border-border-subtle px-inset-lg py-stack-sm">
        <span className="text-caption-1-strong uppercase text-fg-muted">{result.kind === "down" ? t(($) => $.compose.downAt, { time }) : t(($) => $.compose.cleanupAt, { time })}</span>
        <span className="flex-1" />
        {right ? <span className="text-caption-1 text-fg-muted">{right}</span> : null}
      </div>
      <ul className="flex flex-col gap-stack-xs px-inset-lg py-stack-sm text-body-1">{lines}</ul>
    </section>
  );
}

interface ActionProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  project: string;
  connId: string;
  client: MightyClient;
  profile: ProfileRecord;
  note(error: unknown): DescribedError;
}

function Facts({ profile, project }: { profile: ProfileRecord; project: string }) {
  const { t } = useTranslation("docker");
  return (
    <DescriptionList layout="inline">
      <DescriptionListItem>
        <DescriptionListTerm>{t(($) => $.compose.tool)}</DescriptionListTerm>
        <DescriptionListDetails>Docker</DescriptionListDetails>
      </DescriptionListItem>
      <DescriptionListItem>
        <DescriptionListTerm>{t(($) => $.compose.connection)}</DescriptionListTerm>
        <DescriptionListDetails>
          <b>{profile.name}</b>
        </DescriptionListDetails>
      </DescriptionListItem>
      <DescriptionListItem>
        <DescriptionListTerm>{t(($) => $.compose.project)}</DescriptionListTerm>
        <DescriptionListDetails>
          <b>{project}</b> · {t(($) => $.compose.byLabel)}
        </DescriptionListDetails>
      </DescriptionListItem>
    </DescriptionList>
  );
}

/** Down (frame c-down): what goes, what stays, then the typed name the shell asks for. */
export function DownDialog({ open, onOpenChange, project, connId, client, profile, note, rows, onDone }: ActionProps & { rows: readonly ContainerRow[]; onDone(out: ComposeDownOutput): void }) {
  const { t } = useTranslation("docker");
  const gate = useGateFor("docker.compose.down", t(($) => $.refusal.composeDown), profile);
  const [networks, setNetworks] = useState<string[]>([]);
  const [volumes, setVolumes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  useEffect(() => {
    if (!open) return;
    setError(null);
    // Best effort: the dialog names the networks and volumes when the lists answer.
    client.docker.networks.list({ connId }).then(
      (list) => setNetworks(list.filter((n) => n.project === project).map((n) => n.name)),
      () => setNetworks([]),
    );
    client.docker.volumes.list({ connId }).then(
      (list) => setVolumes(list.volumes.filter((v) => v.project === project).map((v) => v.name)),
      () => setVolumes([]),
    );
  }, [open, client, connId, project]);
  const down = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await client.docker.compose.down({ connId, project }));
      onOpenChange(false);
    } catch (e) {
      // Cancel in the typed confirmation ends here too, with nothing removed.
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };
  const title = t(($) => $.compose.downTitle, { project, host: profile.name });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t(($) => $.compose.downLead)}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          <Facts profile={profile} project={project} />
          <div className="flex flex-col gap-stack-xs">
            <b>{t(($) => $.compose.whatGoes)}</b>
            <span>{t(($) => $.compose.downContainers, { count: rows.length, project, names: names(rows.map((r) => r.name)) })}</span>
            {networks.length > 0 ? <span>{t(($) => $.compose.downNetworks, { names: names(networks), count: networks.length })}</span> : null}
          </div>
          <div className="flex flex-col gap-stack-xs">
            <b>{t(($) => $.compose.whatStays)}</b>
            <span>{volumes.length > 0 ? t(($) => $.compose.staysVolumes, { names: names(volumes) }) : t(($) => $.compose.staysImages)}</span>
            <span>{t(($) => $.compose.savesFirst, { project })}</span>
          </div>
          {error ? <ErrorState error={error} /> : null}
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Gated refusal={gate}>
            <Button appearance="danger" loading={busy} onClick={() => void down()}>
              <Icon icon={ArrowDownload} /> {t(($) => $.compose.downSubmit, { project })}
            </Button>
          </Gated>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A section's heading in the preview. */
function kindTitle(kind: Kind): string {
  const ns = "docker" as const;
  if (kind === "containers") return i18n.t(($) => $.compose.kind.containers, { ns });
  if (kind === "volumes") return i18n.t(($) => $.compose.kind.volumes, { ns });
  if (kind === "networks") return i18n.t(($) => $.compose.kind.networks, { ns });
  return i18n.t(($) => $.compose.kind.images, { ns });
}

/** Why an item of the preview is the project's, or that it is kept. */
function itemNote(kind: Kind, item: CleanupItem, project: string): string {
  const ns = "docker" as const;
  if (item.keptBy.length > 0) return i18n.t(($) => $.compose.note.keptBy, { ns, users: names(item.keptBy) });
  if (kind === "containers") return item.status ?? "";
  if (kind === "volumes") return item.anonymous ? i18n.t(($) => $.compose.note.anonymous, { ns }) : i18n.t(($) => $.compose.note.dataLost, { ns });
  if (kind === "images") {
    const why = item.by === "label" ? i18n.t(($) => $.compose.note.built, { ns, project }) : item.by === "remembered" ? i18n.t(($) => $.compose.note.remembered, { ns }) : i18n.t(($) => $.compose.note.used, { ns });
    return item.anonymous ? `${i18n.t(($) => $.compose.note.untagged, { ns })} · ${why}` : why;
  }
  return "";
}

/** Clean up (frames c-clean, c-clean-running): the preview with a tick per item, then the typed name. */
export function CleanupDialog({ open, onOpenChange, project, connId, client, profile, note, onDone }: ActionProps & { onDone(out: ComposeCleanupOutput): void }) {
  const { t } = useTranslation("docker");
  const gate = useGateFor("docker.compose.cleanup", t(($) => $.refusal.composeCleanup), profile);
  const [plan, setPlan] = useState<CleanupPlan | null>(null);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setPlan(null);
    setOff(new Set());
    setError(null);
    client.docker.compose.cleanupPreview({ connId, project }).then(
      (p) => live && setPlan(p),
      (e) => live && setError(note(e)),
    );
    return () => {
      live = false;
    };
  }, [open, client, connId, project, note]);
  const key = (kind: Kind, id: string) => `${kind}:${id}`;
  const ticked = useMemo(() => {
    const out: Record<Kind, CleanupItem[]> = { containers: [], volumes: [], networks: [], images: [] };
    for (const kind of KINDS) out[kind] = (plan?.[kind] ?? []).filter((i) => i.keptBy.length === 0 && !off.has(key(kind, i.id)));
    return out;
  }, [plan, off]);
  const count = KINDS.reduce((n, k) => n + ticked[k].length, 0);
  const frees = KINDS.flatMap((k) => ticked[k]).reduce((n, i) => n + (i.size ?? 0), 0);
  const listed = plan ? KINDS.reduce((n, k) => n + plan[k].length, 0) : 0;
  const inUse = plan ? plan.inUse.volumes + plan.inUse.images + plan.inUse.networks : 0;
  const cleanup = async () => {
    setBusy(true);
    setError(null);
    try {
      const ids = (k: Kind) => ticked[k].map((i) => i.id);
      onDone(await client.docker.compose.cleanup({ connId, project, containers: ids("containers"), volumes: ids("volumes"), networks: ids("networks"), images: ids("images") }));
      onOpenChange(false);
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };
  const running = (plan?.running ?? 0) > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{running ? t(($) => $.compose.cleanupRunningTitle, { project }) : t(($) => $.compose.cleanupTitle, { project, host: profile.name })}</DialogTitle>
          <DialogDescription>
            {running ? t(($) => $.compose.cleanupRunningLead, { project }) : t(($) => $.compose.cleanupLead, { project })} <InfoHint label={t(($) => $.compose.aboutScope)}>{t(($) => $.compose.cleanupScope, { project })}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          {plan === null && error === null ? <LoadingRows label={t(($) => $.compose.previewing)} /> : null}
          {plan !== null && listed === 0 ? <p>{t(($) => $.compose.nothing, { project })}</p> : null}
          {plan !== null
            ? KINDS.filter((k) => plan[k].length > 0).map((kind) => (
                <section key={kind} aria-label={kindTitle(kind)} className="flex flex-col rounded-md border border-border-subtle">
                  <div className="flex items-center gap-inline-sm border-b border-border-subtle px-inset-md py-stack-xs">
                    <b>{kindTitle(kind)}</b>
                    <span className="text-fg-muted">{plan[kind].length}</span>
                  </div>
                  {plan[kind].map((item) => {
                    const kept = item.keptBy.length > 0;
                    const label = item.name || item.id.replace(/^sha256:/, "").slice(0, 12);
                    return (
                      <label key={item.id} className={`flex items-center gap-inline-sm px-inset-md py-stack-xs ${kept ? "text-fg-disabled" : ""}`}>
                        <Checkbox
                          aria-label={t(($) => $.compose.tick, { name: label })}
                          checked={!kept && !off.has(key(kind, item.id))}
                          disabled={kept}
                          onCheckedChange={(c) =>
                            setOff((s) => {
                              const next = new Set(s);
                              if (c === true) next.delete(key(kind, item.id));
                              else next.add(key(kind, item.id));
                              return next;
                            })
                          }
                        />
                        <span className="truncate font-mono">{label}</span>
                        <span className="truncate text-fg-muted">{itemNote(kind, item, project)}</span>
                        <span className="flex-1" />
                        {item.size !== undefined ? <span className="font-mono text-fg-muted">{formatBytes(item.size)}</span> : null}
                      </label>
                    );
                  })}
                </section>
              ))
            : null}
          {plan !== null && inUse > 0 ? (
            <p className="flex items-center gap-inline-sm text-caption-1 text-fg-muted">
              <Icon icon={Info} />
              {t(($) => $.compose.inUse, {
                volumes: t(($) => $.count.volume, { count: plan.inUse.volumes }),
                images: t(($) => $.count.image, { count: plan.inUse.images }),
                networks: t(($) => $.count.network, { count: plan.inUse.networks }),
              })}
            </p>
          ) : null}
          {plan !== null && listed > 0 ? (
            <div className="flex flex-col gap-stack-xs">
              <b>{t(($) => $.compose.frees, { size: formatBytes(frees) })}</b>
              <span>{t(($) => $.compose.filesStay)}</span>
            </div>
          ) : null}
          {error ? <ErrorState error={error} /> : null}
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Gated refusal={gate}>
            <Button appearance="danger" loading={busy} disabled={count === 0} onClick={() => void cleanup()}>
              <Icon icon={Delete} /> {t(($) => $.compose.removeItems, { count })}
            </Button>
          </Gated>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
