// A counter stream's Counters view (DOC-21 §6.8.3, Open question 157; mockup frames n-view, n-add,
// n-zero): each subject's total, its last change, when, its sequence and what the sources added.
// Add… (a Write) sends an increment with a fresh `Nats-Msg-Id`; Start again from 0… is the purge of
// the subject (Destructive). Totals are decimal strings of any size, never a JavaScript number.
// Auto refresh is the stream tab's (Off by default); this view reads again when that one does.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormMarks } from "@/app/form-parts";
import { Gated, deniedItem, type Refusal } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { namedByDialog } from "@/app/confirmations";
import { gutterTable } from "@/app/page";
import { ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { NatsCounter, NatsCounterAdded, NatsCountersList } from "@/gen/api";
import { formatLocaleOf, i18n } from "@/i18n/i18n";
import { cn } from "@/lib/cn";
import { Add, ArrowCounterclockwise, History, Info, MoreHorizontal, NumberSymbol } from "@/lib/icons";
import { FirstUse, NothingFound } from "./parts";
import type { DescribedError } from "../types";
import { formatCount, formatUs } from "./format";
import { ConfirmDialog, useAction } from "./JetStreamDialogs";

/** A total of any size with the language's digit groups: "18,446,744,073,709,551,616". */
export function bigText(value: string): string {
  try {
    return new Intl.NumberFormat(formatLocaleOf(i18n.language)).format(BigInt(value));
  } catch {
    return value;
  }
}

/** Whether `Nats-Incr` takes it: digits with an optional sign (the server reads a big integer). */
export const isIncrement = (text: string) => /^[+-]?\d+$/.test(text.trim());

export interface CountersViewProps {
  client: MightyClient;
  connId: string;
  stream: string;
  profileName: string;
  /** The stream's last sequence and the tab's Refresh count: either moving reads the counters again. */
  version: string;
  active: boolean;
  addGate: Refusal | null;
  zeroGate: Refusal | null;
  /** Why the subject's messages cannot be purged (sealed, deny purge), or null. */
  zeroBlocked: string | null;
  note(e: unknown): DescribedError;
  onMessages(subject: string): void;
  /** Something was counted or purged: the stream tab reads its figures again. */
  onChanged(): void;
}

export function CountersView({ client, connId, stream, profileName, version, active, addGate, zeroGate, zeroBlocked, note, onMessages, onChanged }: CountersViewProps) {
  const { t } = useTranslation("nats");
  const [filter, setFilter] = useState("");
  const [applied, setApplied] = useState("");
  const [list, setList] = useState<NatsCountersList | null>(null);
  // The filter `list` was asked for.
  const [listed, setListed] = useState("");
  const [error, setError] = useState<DescribedError | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [zeroing, setZeroing] = useState<NatsCounter | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const id = setTimeout(() => setApplied(filter.trim()), 300);
    return () => clearTimeout(id);
  }, [filter]);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const out = await client.nats.js.counters.list({ connId, stream, subject: applied === "" ? null : applied });
      if (mine !== generation.current) return;
      setList(out);
      setListed(applied);
      setError(null);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    }
  }, [client, connId, stream, applied, note]);
  // Reads when it is shown, when the filter or the stream's figures change; a hidden tab does not poll.
  useEffect(() => {
    if (active) void load();
  }, [active, load, version]);

  const zero = useAction(note);
  const add = (
    <Gated refusal={addGate}>
      <Button appearance="primary" onClick={() => setAdding("")}>
        <Icon icon={Add} /> {t(($) => $.counters.add)}
      </Button>
    </Gated>
  );
  const firstUse = list !== null && list.counters.length === 0 && listed === "" && filter.trim() === "" && !error;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {firstUse ? null : (
        <div className="flex flex-wrap items-center gap-inline-md px-inset-lg py-inset-sm">
          <Input aria-label={t(($) => $.counters.filterLabel)} value={filter} onValueChange={setFilter} placeholder={t(($) => $.counters.filterPlaceholder)} className="max-w-panel-sm font-mono" spellCheck={false} autoComplete="off" />
          {list ? <span className="text-body-1 text-fg-muted">{t(($) => $.counters.shown, { shown: formatCount(list.counters.length), total: formatCount(list.total) })}</span> : null}
          {list?.truncated ? <span className="text-caption-1 text-warning-fg">{t(($) => $.counters.narrow)}</span> : null}
          <span className="flex-1" />
          <span className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
            <Icon icon={Info} size="sm" /> {t(($) => $.counters.note)}
          </span>
          {add}
        </div>
      )}
      {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
      {!list && !error ? <LoadingRows label={t(($) => $.counters.loading)} /> : null}
      {list && list.counters.length === 0 && !error ? (
        listed === "" ? (
          <FirstUse icon={NumberSymbol} title={t(($) => $.counters.empty)}>
            {firstUse ? add : null}
          </FirstUse>
        ) : (
          <NothingFound title={t(($) => $.counters.emptyFiltered, { filter: listed })} onClear={() => setFilter("")} />
        )
      ) : null}
      {list && list.counters.length > 0 ? (
        <Table aria-label={t(($) => $.counters.title)} className={cn("min-h-0 flex-1", gutterTable)}>
          <TableHeader>
            <TableRow>
              <TableHead>{t(($) => $.counters.subject)}</TableHead>
              <TableHead align="end">{t(($) => $.counters.total)}</TableHead>
              <TableHead align="end">{t(($) => $.counters.lastChange)}</TableHead>
              <TableHead>{t(($) => $.counters.time)}</TableHead>
              <TableHead align="end">{t(($) => $.counters.sequence)}</TableHead>
              <TableHead>{t(($) => $.counters.sources)}</TableHead>
              <TableHead>
                <span className="sr-only">{t(($) => $.stream.rowActions)}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.counters.map((c) => (
              <TableRow key={c.subject}>
                <TableCell className="font-mono">{c.subject}</TableCell>
                <TableCell align="end" className="font-mono font-semibold tabular-nums" title={c.value}>
                  {bigText(c.value)}
                </TableCell>
                <TableCell align="end" className={cn("font-mono tabular-nums", c.lastIncrement?.startsWith("-") ? "text-danger-fg" : "text-success-fg")}>
                  {c.lastIncrement ?? "—"}
                </TableCell>
                <TableCell>{formatUs(c.timeUs)}</TableCell>
                <TableCell align="end" className="tabular-nums">
                  {formatCount(c.sequence)}
                </TableCell>
                <TableCell>
                  {c.sources.length === 0 ? (
                    <span className="text-fg-muted">—</span>
                  ) : (
                    <span className="flex gap-inline-md whitespace-nowrap text-caption-1">
                      {c.sources.map((s) => (
                        <span key={`${s.stream}/${s.subject}`} title={s.subject}>
                          <span className="text-fg-muted">{s.stream}</span> <span className="font-mono">{bigText(s.value)}</span>
                        </span>
                      ))}
                    </span>
                  )}
                </TableCell>
                <TableCell align="end">
                  <span className="inline-flex gap-inline-xs">
                    <Gated refusal={addGate}>
                      <IconButton appearance="subtle" size="small" aria-label={t(($) => $.counters.addTo, { subject: c.subject })} onClick={() => setAdding(c.subject)}>
                        <Icon icon={Add} />
                      </IconButton>
                    </Gated>
                    <Tooltip>
                      <TooltipTrigger render={<IconButton appearance="subtle" size="small" aria-label={t(($) => $.counters.messages, { subject: c.subject })} onClick={() => onMessages(c.subject)} />}>
                        <Icon icon={History} />
                      </TooltipTrigger>
                      <TooltipContent>{t(($) => $.counters.messagesTip)}</TooltipContent>
                    </Tooltip>
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<IconButton appearance="subtle" size="small" aria-label={t(($) => $.action.more, { name: c.subject })} />}>
                        <Icon icon={MoreHorizontal} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setZeroing(c)} disabled={zeroBlocked !== null} title={zeroBlocked ?? undefined} {...deniedItem(zeroGate)}>
                          <Icon icon={ArrowCounterclockwise} /> {t(($) => $.counters.zeroAction)}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      {adding !== null ? (
        <AddDialog
          client={client}
          connId={connId}
          stream={stream}
          profileName={profileName}
          start={adding}
          note={note}
          onClose={() => setAdding(null)}
          onAdded={() => {
            void load();
            onChanged();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={zeroing !== null}
        onOpenChange={(o) => {
          if (!o) setZeroing(null);
          zero.clear();
        }}
        title={t(($) => $.counters.zeroTitle, { subject: zeroing?.subject ?? "", stream, profile: profileName })}
        description={t(($) => $.counters.zeroLead, { total: bigText(zeroing?.value ?? "0") })}
        confirm={t(($) => $.counters.zeroConfirm)}
        disabled={false}
        busy={zero.busy}
        error={zero.error}
        onConfirm={() => {
          const subject = zeroing?.subject;
          if (subject === undefined) return;
          void zero.run(
            // The dialog names the stream and the subject: the server's challenge is answered with its phrase (OQ 152).
            () => namedByDialog("nats.js.streams.purge", stream, () => client.nats.js.streams.purge({ connId, stream, subject })).then(() => undefined),
            () => {
              setZeroing(null);
              void load();
              onChanged();
            },
          );
        }}
      >
        <ul className="list-disc pl-inset-lg text-body-1">
          <li>{t(($) => $.counters.zeroOthers)}</li>
          <li>{t(($) => $.counters.zeroFinal)}</li>
        </ul>
      </ConfirmDialog>
    </div>
  );
}

interface AddProps {
  client: MightyClient;
  connId: string;
  stream: string;
  profileName: string;
  start: string;
  note(e: unknown): DescribedError;
  onClose(): void;
  onAdded(): void;
}

/** Add… (a Write): the server answers the new total, which may include other publishers' increments. */
function AddDialog({ client, connId, stream, profileName, start, note, onClose, onAdded }: AddProps) {
  const { t } = useTranslation("nats");
  const [subject, setSubject] = useState(start);
  const [increment, setIncrement] = useState("+1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [done, setDone] = useState<(NatsCounterAdded & { subject: string }) | null>(null);
  // The id of an attempt: pressing Add again after a lost answer sends the same one, so it counts once.
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(formRef);
  const wrong = {
    ...(subject.trim() === "" ? { subject: t(($) => $.invalid.subjectRequired) } : {}),
    ...(isIncrement(increment) ? {} : { increment: t(($) => $.counters.incrementProblem) }),
  };
  const noSubject = marks.has("subject") ? wrong.subject : undefined;
  const problem = marks.has("increment") ? wrong.increment : undefined;

  const send = async () => {
    const key = `${subject.trim()}|${increment.trim()}`;
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    try {
      const out = await client.nats.js.counters.add({ connId, subject: subject.trim(), increment: increment.trim(), msgId: attempt.current.id });
      attempt.current = null;
      setDone({ ...out, subject: subject.trim() });
      onAdded();
    } catch (e) {
      setError(note(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          ref={formRef}
          className="contents"
          onBlur={() => marks.settle(wrong)}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && marks.press(wrong)) void send();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t(($) => $.counters.addTitle)}</DialogTitle>
            <DialogDescription>{t(($) => $.counters.addLead, { stream, profile: profileName })}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-stack-md">
            <Field invalid={noSubject !== undefined}>
              <FieldLabel>{t(($) => $.counters.subject)}</FieldLabel>
              <Input value={subject} onValueChange={setSubject} className="font-mono" spellCheck={false} autoComplete="off" />
              {noSubject ? <FieldError match>{noSubject}</FieldError> : null}
            </Field>
            <Field invalid={problem !== undefined}>
              <FieldLabel>{t(($) => $.counters.increment)}</FieldLabel>
              <Input value={increment} onValueChange={setIncrement} className="font-mono" spellCheck={false} autoComplete="off" />
              <FieldDescription>{t(($) => $.counters.incrementHint)}</FieldDescription>
              {problem ? <FieldError match>{problem}</FieldError> : null}
            </Field>
            {done ? (
              <Alert intent={done.duplicate ? "warning" : "success"}>
                <AlertTitle>{t(($) => $.counters.added, { subject: done.subject, value: bigText(done.value) })}</AlertTitle>
                <AlertDescription>{done.duplicate ? t(($) => $.counters.duplicate) : t(($) => $.counters.addedDetail, { stream: done.stream, sequence: formatCount(done.sequence) })}</AlertDescription>
              </Alert>
            ) : null}
            {error ? <ErrorState error={error} /> : null}
            <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
              <Icon icon={Info} size="sm" /> {t(($) => $.counters.msgIdNote)}
            </p>
          </DialogBody>
          <DialogFooter>
            <Button type="button" appearance="secondary" onClick={onClose}>
              {t(($) => $.counters.close)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy}>
              <Icon icon={Add} /> {done ? t(($) => $.counters.addAgain) : t(($) => $.counters.addButton)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
