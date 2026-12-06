// An object's actions (DOC-21 §8.4, mockups x-scale, x-scaled, x-restart, x-delete,
// x-delete-ns): Scale is a popover that runs at once and says so in a toast (Open question 78),
// Restart a plain confirmation, Delete a dialog with the propagation, then the destroy
// confirmation of DOC-25, where the person types the name (or `3 objects`) the server asks for.
// A selection across namespaces is deleted one namespace at a time (`k8s.resources.delete` takes
// one), so each namespace has its own typed confirmation.
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated } from "@/app/access-ui";
import type { Refusal } from "@/app/access";
import { NoticeContext } from "@/app/page";
import { AlertDialog, AlertDialogAction, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { NumberInput } from "@/components/ui/number-input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DeleteResult, Gvr, Propagation } from "@/gen/api";
import { ArrowClockwise, Delete, NumberSymbol } from "@/lib/icons";
import type { MightyClient } from "@/app/client";
import type { DescribedError } from "../types";

/** The workloads Scale and Restart apply to (§8.4); the server checks the same lists. */
export const SCALABLE = ["deployments", "statefulsets", "replicasets"] as const;
export const RESTARTABLE = ["deployments", "statefulsets", "daemonsets"] as const;

export const canScale = (gvr: Gvr) => gvr.group === "apps" && (SCALABLE as readonly string[]).includes(gvr.resource);
export const canRestart = (gvr: Gvr) => gvr.group === "apps" && (RESTARTABLE as readonly string[]).includes(gvr.resource);

interface Where {
  client: MightyClient;
  connId: string | null;
  note: (e: unknown) => DescribedError;
  gvr: Gvr;
  namespace: string;
  name: string;
  /** What the object is, as the header names it (Deployment). */
  kind: string;
  context: string;
  onDone: () => void;
}

export function ScaleButton({ client, connId, note, gvr, namespace, name, current, refusal, onDone }: Where & { current: number; refusal: Refusal | null }) {
  const { t } = useTranslation("k8s");
  const notify = useContext(NoticeContext);
  const [open, setOpen] = useState(false);
  const [replicas, setReplicas] = useState<number | null>(current);
  const [busy, setBusy] = useState(false);
  const label = (
    <>
      <Icon icon={NumberSymbol} /> {t(($) => $.actions.scale)}
    </>
  );
  if (refusal) {
    return (
      <Gated refusal={refusal}>
        <Button appearance="secondary">{label}</Button>
      </Gated>
    );
  }
  const scale = async () => {
    if (connId === null || replicas === null) return;
    setBusy(true);
    try {
      const out = await client.k8s.workloads.scale({ connId, gvr, namespace, name, replicas });
      notify({ title: t(($) => $.actions.scaled, { name, count: out.replicas }), type: "success" });
      setOpen(false);
      onDone();
    } catch (e) {
      const d = note(e);
      notify({ title: d.title, ...(d.description ? { description: d.description } : {}), type: "warning" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setReplicas(current);
      }}
    >
      <PopoverTrigger render={<Button appearance="secondary" disabled={connId === null} />}>{label}</PopoverTrigger>
      <PopoverContent align="end" aria-label={t(($) => $.actions.scaleTitle, { name })}>
        <form
          className="flex flex-col gap-stack-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void scale();
          }}
        >
          <PopoverTitle>{t(($) => $.actions.scaleTitle, { name })}</PopoverTitle>
          <Field>
            <FieldLabel>{t(($) => $.actions.replicas)}</FieldLabel>
            <NumberInput value={replicas} onValueChange={setReplicas} min={0} max={10000} step={1} className="font-mono" />
            <FieldDescription>{t(($) => $.actions.replicasNow, { count: current })}</FieldDescription>
          </Field>
          <div className="flex justify-end gap-inline-sm">
            <Button appearance="secondary" type="button" onClick={() => setOpen(false)}>
              {t(($) => $.action.cancel, { ns: "common" })}
            </Button>
            <Button appearance="primary" type="submit" loading={busy} disabled={replicas === null}>
              {t(($) => $.actions.scaleSubmit)}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function RestartButton({ client, connId, note, gvr, namespace, name, kind, context, refusal, onDone }: Where & { refusal: Refusal | null }) {
  const { t } = useTranslation("k8s");
  const notify = useContext(NoticeContext);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const button = (
    <Button appearance="secondary" disabled={connId === null} onClick={() => setOpen(true)}>
      <Icon icon={ArrowClockwise} /> {t(($) => $.actions.restart)}
    </Button>
  );
  if (refusal) return <Gated refusal={refusal}>{button}</Gated>;
  const restart = async () => {
    if (connId === null) return;
    setBusy(true);
    try {
      await client.k8s.workloads.restart({ connId, gvr, namespace, name });
      notify({ title: t(($) => $.actions.restarted, { name }), type: "success" });
      setOpen(false);
      onDone();
    } catch (e) {
      const d = note(e);
      notify({ title: d.title, ...(d.description ? { description: d.description } : {}), type: "warning" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {button}
      <AlertDialog open={open} onOpenChange={(o) => !o && !busy && setOpen(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.actions.restartTitle, { name, context })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.actions.restartLine, { name, kind })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogBody>
            <p className="text-body-1 text-fg-muted">{t(($) => $.actions.restartNote)}</p>
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
            <AlertDialogAction appearance="primary" loading={busy} onClick={() => void restart()}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.actions.restartSubmit)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** One object to delete. */
export interface Target {
  namespace?: string | undefined;
  name: string;
}

/** `targets` by namespace, in the order they come (`""`: cluster-wide). */
export function byNamespace(targets: readonly Target[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const t of targets) {
    const ns = t.namespace ?? "";
    out.set(ns, [...(out.get(ns) ?? []), t.name]);
  }
  return out;
}

/** Kinds whose deletion takes much with it (§8.4: the typed name); the dialog says so. */
export function isWeighty(gvr: Gvr): boolean {
  return (
    (gvr.group === "" && ["namespaces", "persistentvolumes", "persistentvolumeclaims", "nodes"].includes(gvr.resource)) ||
    (gvr.group === "apiextensions.k8s.io" && gvr.resource === "customresourcedefinitions")
  );
}

/**
 * The delete dialog: what goes, the propagation, then Delete, which calls `k8s.resources.delete`
 * once per namespace (the destroy confirmation follows each). `onDone` gets every failure.
 */
export function DeleteDialog({
  client,
  connId,
  note,
  gvr,
  kind,
  context,
  targets,
  open,
  onOpenChange,
  onDone,
}: Omit<Where, "namespace" | "name" | "onDone"> & { targets: readonly Target[]; open: boolean; onOpenChange: (open: boolean) => void; onDone: (failed: readonly (DeleteResult & { namespace: string })[]) => void }) {
  const { t } = useTranslation("k8s");
  const notify = useContext(NoticeContext);
  const [propagation, setPropagation] = useState<Propagation>("Background");
  const [busy, setBusy] = useState(false);
  const groups = byNamespace(targets);
  const what = targets.length === 1 ? targets[0]!.name : t(($) => $.actions.objects, { count: targets.length, kind });
  const run = async () => {
    if (connId === null) return;
    setBusy(true);
    const failed: (DeleteResult & { namespace: string })[] = [];
    let deleted = 0;
    try {
      for (const [ns, names] of groups) {
        const out = await client.k8s.resources.delete({ connId, gvr, namespace: ns || null, names, propagation, gracePeriodSeconds: null });
        for (const r of out.results) {
          if (r.error) failed.push({ ...r, namespace: ns });
          else deleted += 1;
        }
      }
      if (failed.length === 0) notify({ title: t(($) => $.actions.deleted, { what }), type: "success" });
      else notify({ title: t(($) => $.actions.deletedSome, { count: deleted, failed: failed.length }), description: failed.map((f) => `${f.name}: ${f.error?.message ?? ""}`).join("\n"), type: "warning" });
      onOpenChange(false);
      onDone(failed);
    } catch (e) {
      // Cancel in the typed confirmation ends here too, with nothing deleted in that namespace.
      const d = note(e);
      notify({ title: d.title, ...(d.description ? { description: d.description } : {}), type: "warning" });
      if (deleted > 0) onDone(failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(($) => $.actions.deleteTitle, { what, context })}</AlertDialogTitle>
          <AlertDialogDescription>{t(($) => $.actions.deleteLine)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogBody className="flex flex-col gap-stack-md">
          <ul aria-label={t(($) => $.actions.deletes)} className="flex max-h-panel-xs flex-col gap-stack-xs overflow-auto">
            {[...groups].map(([ns, names]) => (
              <li key={ns} className="text-body-1">
                <span className="text-fg-muted">{ns ? t(($) => $.actions.inNamespace, { namespace: ns }) : t(($) => $.list.clusterScoped)}</span> <span className="font-mono break-all">{names.join(", ")}</span>
              </li>
            ))}
          </ul>
          {isWeighty(gvr) ? <p className="text-body-1 text-fg">{t(($) => $.actions.weighty, { kind })}</p> : null}
          <Field>
            <FieldLabel>{t(($) => $.actions.dependents)}</FieldLabel>
            <ToggleGroup aria-label={t(($) => $.actions.dependents)} size="small" value={[propagation]} onValueChange={(v) => v[0] && setPropagation(v[0] as Propagation)}>
              <ToggleGroupItem value="Background">{t(($) => $.actions.background)}</ToggleGroupItem>
              <ToggleGroupItem value="Foreground">{t(($) => $.actions.foreground)}</ToggleGroupItem>
              <ToggleGroupItem value="Orphan">{t(($) => $.actions.orphan)}</ToggleGroupItem>
            </ToggleGroup>
            <FieldDescription>{t(($) => $.actions.dependentsLine)}</FieldDescription>
          </Field>
          {groups.size > 1 ? <p className="text-body-1 text-fg-muted">{t(($) => $.actions.perNamespace, { count: groups.size })}</p> : null}
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t(($) => $.action.cancel, { ns: "common" })}</AlertDialogCancel>
          <AlertDialogAction appearance="danger" loading={busy} onClick={() => void run()}>
            <Icon icon={Delete} /> {t(($) => $.actions.deleteSubmit, { what })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The Delete… button: off without `k8s.destroy` (the reason on it), else opens the dialog. */
export function DeleteButton({ refusal, disabled, onClick, children }: { refusal: Refusal | null; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  const button = (
    <Button appearance="secondary" disabled={disabled === true} onClick={onClick}>
      <Icon icon={Delete} /> {children}
    </Button>
  );
  return refusal ? <Gated refusal={refusal}>{button}</Gated> : button;
}
