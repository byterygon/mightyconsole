// "Move my profiles to the server" (TSK-135 §8, DOC-25 §3.4.9): the browser's own profiles, with the
// secrets each holds, become profiles on the server in three steps. 1 Backup: the export with
// secrets, saved or explicitly skipped. 2 Choose: which profiles move, as personal or (for people
// who may share) shared, and under which name (a name the server already has is renamed here:
// it refuses duplicates). 3 Move: one profile at a time, with Stop; a profile's secrets leave the
// browser only after the server reports them as set, and starting again resumes where it stopped.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select, SelectItem } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ArrowDownload, ArrowUpload, Warning } from "@/lib/icons";
import { moveNames, type MoveOptions, type MoveResult } from "@/profiles/move";
import type { ProfileRecord } from "@/profiles/record";
import { describeError } from "@/app/messages";
import { ErrorState } from "@/app/states";
import type { DescribedError } from "@/tools/types";
import { InfoHint } from "@/components/ui/info-hint";

/** What the person chose in step 2. */
export interface MovePlan {
  only: ReadonlySet<string>;
  shared: ReadonlySet<string>;
  names: Readonly<Record<string, string>>;
}

export interface MoveRun {
  signal: AbortSignal;
  onProgress: NonNullable<MoveOptions["onProgress"]>;
}

type Step = "backup" | "choose" | "moving" | "done" | "stopped" | "failed";

function Steps({ current }: { current: number }) {
  const { t } = useTranslation("dialogs");
  const steps = [t(($) => $.move.steps.backup), t(($) => $.move.steps.choose), t(($) => $.move.steps.move)];
  return (
    <ol className="flex items-center gap-inline-lg text-body-1" aria-label={t(($) => $.move.steps.label)}>
      {steps.map((label, i) => (
        <li key={label} className={i === current ? "text-body-1-strong" : i < current ? "text-fg" : "text-fg-muted"} aria-current={i === current ? "step" : undefined}>
          {i + 1}. {label}
        </li>
      ))}
    </ol>
  );
}

export interface MoveDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The browser's records still to move. */
  records: readonly ProfileRecord[];
  /** The profiles the person already sees on the server (names are unique per tool). */
  existing: readonly Pick<ProfileRecord, "tool" | "name">[];
  toolLabel(id: string): string;
  /** Where a record connects, in words (the tool's own). */
  target(record: ProfileRecord): string;
  /** Whether the person may move a profile as shared (`profiles.manage`). */
  canShare: boolean;
  /** Downloads the export with secrets and returns the file's name. */
  onBackup(): string;
  /** Moves what the plan names; resolves with the outcome (also when stopped), rejects with a failure. */
  onMove(plan: MovePlan, run: MoveRun): Promise<MoveResult>;
}

export function MoveDialog({ open, onOpenChange, records, existing, toolLabel, target, canShare, onBackup, onMove }: MoveDialogProps) {
  const { t } = useTranslation("dialogs");
  const [step, setStep] = useState<Step>("backup");
  const [backup, setBackup] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [shared, setShared] = useState<ReadonlySet<string>>(new Set());
  const [edited, setEdited] = useState<Readonly<Record<string, string>>>({});
  const [progress, setProgress] = useState<{ index: number; total: number; name: string } | null>(null);
  const [outcome, setOutcome] = useState<{ moved: number; left: number } | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const abort = useRef<AbortController | null>(null);
  /** How many profiles the browser held when the run began: the list shrinks as they move. */
  const before = useRef(0);
  const stopButton = useRef<HTMLButtonElement>(null);

  // Names settled once per opening: the server's names, then the records' own.
  const suggested = useMemo(() => moveNames(records, existing), [records, existing]);
  useEffect(() => {
    if (!open) return;
    setStep("backup");
    setBackup(null);
    setPicked(new Set(records.map((r) => r.id)));
    setShared(new Set());
    setEdited({});
    setProgress(null);
    setOutcome(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset when the dialog opens, not when the records are reloaded under it
  }, [open]);
  useEffect(() => {
    if (step !== "moving") return;
    stopButton.current?.focus();
    // The Move button left the DOM with focus on it: Base UI's dialog gives focus back to the
    // popup now and again on the next frame. Stop takes it after that, two frames on.
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        if (document.activeElement !== stopButton.current) stopButton.current?.focus();
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [step]);

  const nameOf = (r: ProfileRecord) => edited[r.id] ?? suggested[r.id]?.name ?? r.name;
  const chosen = records.filter((r) => picked.has(r.id));
  // A name is in the way when the server has it, or another chosen profile of the tool takes it.
  const problem = (r: ProfileRecord): string | null => {
    const name = nameOf(r).trim();
    if (name === "") return t(($) => $.move.nameRequired);
    const key = (tool: string, n: string) => `${tool}\u0000${n.trim().toLowerCase()}`;
    if (existing.some((p) => key(p.tool, p.name) === key(r.tool, name))) return t(($) => $.move.serverHas, { tool: toolLabel(r.tool), name });
    if (chosen.some((o) => o.id !== r.id && o.tool === r.tool && key(o.tool, nameOf(o)) === key(r.tool, name))) return t(($) => $.move.otherHas, { name });
    return null;
  };
  const blocked = chosen.length === 0 || chosen.some((r) => problem(r) !== null);
  const renamed = chosen.filter((r) => nameOf(r) !== r.name);
  const secretsOf = (r: ProfileRecord) => Object.keys(r.secrets).filter((k) => typeof r.secrets[k] === "string" && r.secrets[k] !== "").length;

  const toggle = (id: string, on: boolean) => setPicked((s) => (on ? new Set([...s, id]) : new Set([...s].filter((x) => x !== id))));
  const run = async () => {
    const controller = new AbortController();
    abort.current = controller;
    before.current = records.length;
    setStep("moving");
    setProgress({ index: 0, total: chosen.length, name: chosen[0]?.name ?? "" });
    setError(null);
    const plan: MovePlan = { only: new Set(chosen.map((r) => r.id)), shared: new Set([...shared].filter((id) => picked.has(id))), names: Object.fromEntries(chosen.map((r) => [r.id, nameOf(r).trim()])) };
    try {
      const result = await onMove(plan, { signal: controller.signal, onProgress: (p) => setProgress({ index: p.index, total: p.total, name: p.record.name }) });
      const left = before.current - result.moved.length;
      setOutcome({ moved: result.moved.length, left });
      if (result.failed) {
        setError(describeError(result.failed.error));
        setStep("failed");
      } else setStep(result.stopped ? "stopped" : "done");
    } catch (e) {
      setError(describeError(e));
      setStep("failed");
    }
  };

  const moving = step === "moving";
  return (
    <Dialog open={open} onOpenChange={(next) => (moving && !next ? undefined : onOpenChange(next))} size="xl">
      <DialogContent data-testid="move-dialog">
        <DialogHeader>
          <DialogTitle>{t(($) => $.move.title)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.move.kept, { count: records.length })}{" "}
            <InfoHint label={t(($) => $.move.aboutLabel)}>{t(($) => $.move.about)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          {step === "backup" || step === "choose" || step === "moving" ? <Steps current={step === "backup" ? 0 : step === "choose" ? 1 : 2} /> : null}

          {step === "backup" ? (
            <>
              <p className="text-body-1">
                {t(($) => $.move.backupLead, { count: records.length })}
              </p>
              <Alert intent="warning">
                <AlertTitle>{t(($) => $.move.plainTitle)}</AlertTitle>
                <AlertDescription>{t(($) => $.move.plainLine)}</AlertDescription>
              </Alert>
            </>
          ) : null}

          {step === "choose" ? (
            <>
              <p className="text-body-1 text-fg-muted">
                {canShare ? t(($) => $.move.chooseLeadShare) : t(($) => $.move.chooseLead)}{" "}
                <InfoHint label={t(($) => $.move.aboutChooseLabel)}>{canShare ? t(($) => $.move.aboutChooseShare) : t(($) => $.move.aboutChoose)}</InfoHint>
              </p>
              <Table aria-label={t(($) => $.move.table)}>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Checkbox
                        aria-label={t(($) => $.move.selectAll)}
                        checked={picked.size === records.length && records.length > 0}
                        indeterminate={picked.size > 0 && picked.size < records.length}
                        onCheckedChange={(on) => setPicked(on === true ? new Set(records.map((r) => r.id)) : new Set())}
                      />
                    </TableHead>
                    <TableHead>{t(($) => $.move.profile)}</TableHead>
                    <TableHead>{t(($) => $.move.target)}</TableHead>
                    <TableHead>{t(($) => $.move.secretsColumn)}</TableHead>
                    <TableHead>{t(($) => $.move.as)}</TableHead>
                    <TableHead>{t(($) => $.move.serverName)}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((r) => {
                    const on = picked.has(r.id);
                    const why = on ? problem(r) : null;
                    const changed = nameOf(r) !== r.name;
                    return (
                      <TableRow key={r.id} data-record={r.id}>
                        <TableCell>
                          <Checkbox aria-label={t(($) => $.move.row, { name: r.name })} checked={on} onCheckedChange={(v) => toggle(r.id, v === true)} />
                        </TableCell>
                        <TableCell>
                          {r.name} <span className="text-caption-1 text-fg-muted">{toolLabel(r.tool)}</span>
                        </TableCell>
                        <TableCell className="break-all font-mono text-caption-1">{target(r)}</TableCell>
                        <TableCell className="text-caption-1">{secretsOf(r) === 0 ? t(($) => $.move.noSecrets) : t(($) => $.move.secrets, { count: secretsOf(r) })}</TableCell>
                        <TableCell>
                          {on ? (
                            canShare ? (
                              <Select aria-label={t(($) => $.move.rowAs, { name: r.name })} value={shared.has(r.id) ? "shared" : "personal"} onValueChange={(v) => setShared((s) => (v === "shared" ? new Set([...s, r.id]) : new Set([...s].filter((x) => x !== r.id))))} items={{ personal: t(($) => $.move.personal), shared: t(($) => $.move.shared) }} className="w-auto shrink-0">
                                <SelectItem value="personal">{t(($) => $.move.personal)}</SelectItem>
                                <SelectItem value="shared">{t(($) => $.move.shared)}</SelectItem>
                              </Select>
                            ) : (
                              t(($) => $.move.personal)
                            )
                          ) : (
                            <span className="text-fg-muted">{t(($) => $.move.notMoved)}</span>
                          )}
                        </TableCell>
                        <TableCell>
                          {on && (changed || why) ? (
                            <span className="flex flex-col gap-stack-xs">
                              <span className="flex items-center gap-inline-xs">
                                <Icon icon={Warning} tone="warning" />
                                <Input aria-label={t(($) => $.move.nameLabel, { name: r.name })} value={nameOf(r)} onValueChange={(v) => setEdited((e) => ({ ...e, [r.id]: v }))} className="font-mono" autoComplete="off" spellCheck={false} />
                              </span>
                              {why ? <span className="text-caption-1 text-danger-fg">{why}</span> : null}
                            </span>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {renamed.length > 0 ? (
                <p className="flex items-center gap-inline-xs text-caption-1 text-warning-fg" data-testid="rename-note">
                  <Icon icon={Warning} tone="warning" />
                  {renamed.length === 1 ? t(($) => $.move.renamedOne, { name: renamed[0]!.name, newName: nameOf(renamed[0]!) }) : t(($) => $.move.renamedMany, { n: renamed.length })}
                </p>
              ) : null}
            </>
          ) : null}

          {step === "moving" && progress ? (
            <div className="flex flex-col gap-stack-md" role="status" aria-live="polite" data-testid="move-progress">
              <div className="flex items-center gap-inline-sm">
                <Spinner size="sm" label={t(($) => $.move.moving)} />
                <span className="text-body-1-strong">
                  {t(($) => $.move.movingLine, { index: Math.min(progress.index + 1, progress.total), total: progress.total, name: progress.name })}
                </span>
              </div>
              <Progress aria-label={t(($) => $.move.progress)} value={Math.round((progress.index / Math.max(progress.total, 1)) * 100)} />
              <span className="text-caption-1 text-fg-muted">
                {t(($) => $.move.interrupted)}{" "}
                <InfoHint label={t(($) => $.move.aboutInterruptedLabel)}>{t(($) => $.move.aboutInterrupted)}</InfoHint>
              </span>
            </div>
          ) : null}

          {step === "done" && outcome ? (
            <>
              <Alert intent="success" data-testid="move-done">
                <AlertTitle>
                  {outcome.left > 0 ? t(($) => $.move.doneLeft, { count: outcome.moved, left: outcome.left }) : t(($) => $.move.done, { count: outcome.moved })}
                </AlertTitle>
                <AlertDescription>{outcome.left === 0 ? t(($) => $.move.doneLineGone) : t(($) => $.move.doneLine)}</AlertDescription>
              </Alert>
              <DescriptionList layout="stacked" divided aria-label={t(($) => $.move.what)}>
                {outcome.left > 0 ? (
                  <DescriptionListItem>
                    <DescriptionListTerm>{t(($) => $.move.leftHere)}</DescriptionListTerm>
                    <DescriptionListDetails>{t(($) => $.move.leftNames, { names: records.map((r) => r.name).join(", ") })}</DescriptionListDetails>
                  </DescriptionListItem>
                ) : null}
                <DescriptionListItem>
                  <DescriptionListTerm>{t(($) => $.move.backup)}</DescriptionListTerm>
                  <DescriptionListDetails>{backup ? t(($) => $.move.backupSaved, { file: backup }) : t(($) => $.move.noBackup)}</DescriptionListDetails>
                </DescriptionListItem>
              </DescriptionList>
            </>
          ) : null}

          {step === "stopped" && outcome ? (
            <Alert intent="info" data-testid="move-stopped">
              <AlertTitle>
                {t(($) => $.move.stoppedTitle, { count: outcome.moved })}
              </AlertTitle>
              <AlertDescription>{t(($) => $.move.stoppedLine, { count: outcome.left })}</AlertDescription>
            </Alert>
          ) : null}

          {step === "failed" && error ? (
            <>
              <ErrorState error={error} />
              {outcome && outcome.moved > 0 ? (
                <Alert intent="info">
                  <AlertDescription>
                    {t(($) => $.move.failedAfter, { count: outcome.moved })}
                  </AlertDescription>
                  <AlertActions />
                </Alert>
              ) : null}
            </>
          ) : null}
        </DialogBody>
        <DialogFooter>
          {step === "backup" ? (
            <>
              <Button appearance="subtle" className="me-auto" onClick={() => setStep("choose")}>
                {t(($) => $.move.skipBackup)}
              </Button>
              <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
              <Button
                appearance="primary"
                autoFocus
                onClick={() => {
                  setBackup(onBackup());
                  setStep("choose");
                }}
              >
                <Icon icon={ArrowDownload} /> {t(($) => $.move.saveBackup)}
              </Button>
            </>
          ) : null}
          {step === "choose" ? (
            <>
              <Button appearance="secondary" onClick={() => setStep("backup")}>{t(($) => $.move.back)}</Button>
              <Button appearance="primary" disabled={blocked} onClick={() => void run()}>
                <Icon icon={ArrowUpload} /> {t(($) => $.move.button, { count: chosen.length })}
              </Button>
            </>
          ) : null}
          {step === "moving" ? (
            <Button appearance="secondary" ref={stopButton} onClick={() => abort.current?.abort()}>
              {t(($) => $.action.stop, { ns: "common" })}
            </Button>
          ) : null}
          {step === "done" ? (
            <Button appearance="primary" autoFocus onClick={() => onOpenChange(false)}>
              {t(($) => $.move.doneButton)}
            </Button>
          ) : null}
          {step === "stopped" || step === "failed" ? (
            <>
              <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.close, { ns: "common" })}</Button>
              <Button
                appearance="primary"
                onClick={() => {
                  setPicked(new Set(records.map((r) => r.id)));
                  setStep("choose");
                }}
              >
                {step === "stopped" ? t(($) => $.move.rest) : t(($) => $.move.toList)}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
