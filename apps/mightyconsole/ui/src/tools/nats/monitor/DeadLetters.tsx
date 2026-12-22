// The Consumer tab's Dead letters view (DOC-28 §3.7, §3.8, OQ 18, 19, mockup frames dl-list,
// dl-none, dl-create, dl-viewer, dr-dialog, dr-confirm, dr-result, dr-nodestroy): the messages a
// consumer gave up on, from `nats.deadLetters.list` (the Monitor's advisories of the last hour and
// every dead-letter capture stream; the view says which of them it read), newest first. A row shows whether its message is still in
// the stream; selecting one reads it with decoding. Dismiss hides rows in this browser (the capture
// stream is never changed); Deliver again publishes copies (`nats.deadLetters.redeliver`) and can
// delete the originals after (`deleteOriginals`, the server's typed confirmation, one per call: off
// above 100 messages, which are sent in calls of 100, DOC-28 OQ 30). Without a
// capture stream, "Create a dead-letter stream" makes one. Each action is off with its reason when
// the person's role does not allow it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { columnWidths } from "@/app/table-prefs";
import { FormSection, MarkedContext, Required, useFormMarks } from "@/app/form-parts";
import { useSheetGuard } from "@/app/leave-guard";
import { Gated, deniedItem, useGateFor } from "@/app/access-ui";
import { CopyButton, gutterTable } from "@/app/page";
import { ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList } from "@/components/ui/description-list";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MessageRecord, NatsConsumerInfo, NatsDeadLetter, NatsDeadLettersList, NatsRedelivered, NatsStreamConfig, SchemaRef } from "@/gen/api";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { Add, ArrowCounterclockwise, ArrowDown, CheckmarkCircle, Database, Dismiss, DismissCircle, ErrorCircle, EyeOff, History, Info, Send, Warning } from "@/lib/icons";
import type { MessageRow } from "@/messaging/arrow";
import { describeError } from "@/messaging/compose-helpers";
import { JSON_CODECS, MessageDetail } from "@/messaging/MessageDetail";
import { subjectMatches } from "@/messaging/schemas/model";
import { systemWords } from "@/messaging/words";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError, TabProps } from "../../types";
import { fmt, formatCount, formatDuration } from "../format";
import { Fact, NewestFirstHead } from "../parts";
import { i18n } from "@/i18n/i18n";
import { validatePattern, validateSubject } from "../profile";
import { EMPTY_STREAM, configOf, draftField, streamErrors } from "../stream-form";
import { reloadStreams } from "../tree-data";

/** The two advisories a dead-letter stream takes (§3.7); each names only `<stream>.<consumer>`. */
const ADVISORIES = ["$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.", "$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED."];
/** A dead-letter stream's subjects for every consumer of `stream`, or for one (DOC-28 OQ 28). */
export const captureSubjects = (stream: string, consumer = ">") => ADVISORIES.map((p) => `${p}${stream}.${consumer}`);
/** Every consumer's, in the account. */
export const ACCOUNT_SUBJECTS = ADVISORIES.map((p) => `${p}>`);

/** Whether some subject matches both patterns: NATS gives such a subject to one stream only. */
export function subjectsCollide(a: string, b: string): boolean {
  const x = a.split(".");
  const y = b.split(".");
  for (let i = 0; ; i += 1) {
    const p = x[i];
    const q = y[i];
    if (p === ">" || q === ">") return p !== undefined && q !== undefined;
    if (p === undefined || q === undefined) return p === q;
    if (p !== "*" && q !== "*" && p !== q) return false;
  }
}

/** Why `line` cannot be one of a dead-letter stream's subjects beside `others`, or null. */
export function captureSubjectProblem(line: string, others: readonly string[]): string | null {
  const s = line.trim();
  const problem = validatePattern(s);
  if (problem) return problem;
  const prefix = ADVISORIES.find((p) => s.startsWith(p));
  if (prefix === undefined) return i18n.t(($) => $.deadLetters.notAdvisory, { ns: "nats" });
  const rest = s.slice(prefix.length).split(".");
  // An advisory's subject ends in exactly <stream>.<consumer>; anything else captures nothing.
  if (rest.length > 2 || (rest.length === 1 && rest[0] !== ">")) return i18n.t(($) => $.deadLetters.advisoryShape, { ns: "nats" });
  const twin = others.map((o) => o.trim()).find((o) => o !== "" && subjectsCollide(o, s));
  return twin === undefined ? null : i18n.t(($) => $.deadLetters.overlapsLine, { ns: "nats", subject: twin });
}

/** The name a dead-letter stream gets for these subjects, until the person types one. */
export function captureName(lines: readonly string[], stream: string, consumer: string): string {
  const is = (want: string[]) => want.length === lines.length && want.every((s, i) => lines[i]?.trim() === s);
  if (is(captureSubjects(stream, consumer))) return `${stream}_${consumer}_DLQ`;
  if (is(ACCOUNT_SUBJECTS)) return "DEAD_LETTERS";
  return `${stream}_DLQ`;
}
/** The server's cap per call (§3.8). */
export const MAX_REDELIVER = 100;

interface Kept {
  dismissed: number[];
  /** Sequence → its copy's sequence. */
  delivered: Record<string, number>;
}

/** What this browser keeps of a consumer's dead letters: dismissed rows and delivered ones (§3.7). */
function useKept(profileId: string, stream: string, consumer: string): [Kept, (change: (k: Kept) => Kept) => void] {
  const key = `mightyconsole.natsDeadLetters.${profileId}.${stream}.${consumer}`;
  const read = (): Kept => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Kept> | null;
      return { dismissed: Array.isArray(v?.dismissed) ? v.dismissed.filter((n) => typeof n === "number") : [], delivered: v?.delivered && typeof v.delivered === "object" ? v.delivered : {} };
    } catch {
      return { dismissed: [], delivered: {} };
    }
  };
  const [kept, setKept] = useState<Kept>(read);
  const update = useCallback(
    (change: (k: Kept) => Kept) =>
      setKept((k) => {
        const next = change(k);
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          // A private window or blocked storage: kept for this tab only.
        }
        return next;
      }),
    [key],
  );
  return [kept, update];
}

export interface DeadLettersViewProps extends Pick<TabProps, "client" | "note"> {
  connId: string;
  profile: ProfileRecord;
  stream: string;
  consumer: string;
  /** The stream's configuration: its replicas and duplicate window. */
  streamConfig: NatsStreamConfig | null;
  /** Bumped by the tab's Refresh. */
  reload: number;
  /** The count for the view's tab. */
  onCount(n: number): void;
}

export function DeadLettersView({ client, note, connId, profile, stream, consumer, streamConfig, reload, onCount }: DeadLettersViewProps) {
  const { t } = useTranslation("nats");
  const [list, setList] = useState<NatsDeadLettersList | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [kept, setKept] = useKept(profile.id, stream, consumer);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [focus, setFocus] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [delivering, setDelivering] = useState<NatsDeadLetter[] | null>(null);
  const [again, setAgain] = useState(0);
  const redeliverGate = useGateFor("nats.deadLetters.redeliver", t(($) => $.refusal.redeliver), profile);
  const createGate = useGateFor("nats.js.streams.create", t(($) => $.refusal.createStream), profile);

  useEffect(() => {
    let live = true;
    setError(null);
    client.nats.deadLetters
      .list({ connId, stream, consumer })
      .then((l) => {
        if (live) setList(l);
      })
      .catch((e: unknown) => {
        if (live) setError(note(e));
      });
    return () => {
      live = false;
    };
  }, [client, connId, stream, consumer, note, reload, again]);

  const rows = useMemo(() => (list?.rows ?? []).filter((r) => !kept.dismissed.includes(r.streamSeq)), [list, kept.dismissed]);
  useEffect(() => onCount(rows.length), [rows.length, onCount]);
  const chosen = rows.filter((r) => selected.has(r.streamSeq));
  const deliverable = chosen.filter((r) => r.inStream && kept.delivered[r.streamSeq] === undefined);
  // A copy has no Nats-Incr and keeps a payload: a counter stream refuses it (DOC-21 §6.8.3).
  const counter = streamConfig?.allowCounter === true;
  // Why Deliver again is off, in the order a person fixes it (a missing permission is the gate's).
  const deliverOff = counter ? t(($) => $.deadLetters.counterStream) : chosen.length === 0 ? t(($) => $.deadLetters.deliverNoneSelected) : deliverable.length === 0 ? t(($) => $.deadLetters.deliverNothing) : undefined;
  const focused = rows.find((r) => r.streamSeq === focus) ?? null;

  if (error) return <ErrorState error={error} onRetry={() => setAgain((n) => n + 1)} />;
  if (!list) return <LoadingRows label={t(($) => $.deadLetters.loading)} />;

  const toggle = (seq: number, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(seq);
      else next.delete(seq);
      return next;
    });
  const dismiss = () => {
    setKept((k) => ({ ...k, dismissed: [...new Set([...k.dismissed, ...selected])] }));
    setSelected(new Set());
  };
  const all = rows.length > 0 && rows.every((r) => selected.has(r.streamSeq));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-stack-md px-inset-lg pt-stack-md">
        {list.captureStreams.length > 0 ? null : (
          <Alert intent="info">
            <AlertTitle>{t(($) => $.deadLetters.onlyAdvisories)}</AlertTitle>
            <AlertDescription>{t(($) => $.deadLetters.onlyAdvisoriesHint)}</AlertDescription>
            <AlertActions>
              <Gated refusal={createGate}>
                <Button size="small" appearance="outline" onClick={() => setCreating(true)}>
                  <Icon icon={Add} /> {t(($) => $.deadLetters.create)}
                </Button>
              </Gated>
            </AlertActions>
          </Alert>
        )}
        <div className="flex items-center gap-inline-md">
          {list.captureStreams.length > 0 ? (
            <p className="flex min-w-0 items-center gap-inline-xs text-caption-1 text-fg-muted">
              <Icon icon={Database} size="sm" className="shrink-0" /> {list.advisoriesLive ? t(($) => $.deadLetters.fromBoth, { streams: list.captureStreams.join(", ") }) : t(($) => $.deadLetters.fromStream, { streams: list.captureStreams.join(", ") })}
            </p>
          ) : null}
          {list.truncated ? <span className="text-caption-1 text-warning-fg">{t(($) => $.deadLetters.truncated)}</span> : null}
          <span className="flex-1" />
          {selected.size > 0 ? <span className="text-body-1 text-fg-muted">{t(($) => $.deadLetters.selected, { count: selected.size })}</span> : null}
          <Button appearance="outline" disabled={selected.size === 0} onClick={dismiss} title={t(($) => $.deadLetters.dismissHint)}>
            <Icon icon={EyeOff} /> {t(($) => $.deadLetters.dismiss)}
          </Button>
          <Gated refusal={redeliverGate}>
            <Button appearance="primary" disabled={deliverOff !== undefined} title={deliverOff} onClick={() => setDelivering(deliverable)}>
              <Icon icon={Send} /> {t(($) => $.deadLetters.deliverAgain)}
            </Button>
          </Gated>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="mt-stack-md flex flex-1 flex-col items-center justify-center gap-stack-sm border-t border-border-subtle px-inset-lg py-inset-xl text-center">
          <Icon icon={CheckmarkCircle} size="xl" className="text-fg-muted" />
          <h3 className="text-subtitle-2 text-fg">{list.captureStreams.length > 0 ? t(($) => $.deadLetters.noneIn, { streams: list.captureStreams.join(", ") }) : t(($) => $.deadLetters.none)}</h3>
          <p className="text-body-1 text-fg-muted">{t(($) => $.deadLetters.noneHint, { consumer })}</p>
        </div>
      ) : (
        <Table {...columnWidths("nats.deadLetters")} size="small" aria-label={t(($) => $.deadLetters.title)} className={cn("mt-stack-md min-h-0 border-t border-border-subtle", focused ? "max-h-panel-xs shrink-0" : "flex-1", gutterTable)} tableClassName="[&_td]:px-inline-sm [&_th]:px-inline-sm">
          <TableHeader>
            <TableRow>
              <TableHead className="w-control-lg" resizable={false}>
                <Checkbox checked={all} onCheckedChange={(on) => setSelected(on ? new Set(rows.map((r) => r.streamSeq)) : new Set())} aria-label={t(($) => $.deadLetters.selectAll)} />
              </TableHead>
              <TableHead align="end" className={TH}>
                {t(($) => $.deadLetters.sequence)}
              </TableHead>
              <TableHead className={TH}>{t(($) => $.deadLetters.subject)}</TableHead>
              <NewestFirstHead className={TH}>{t(($) => $.deadLetters.advisoryAt)}</NewestFirstHead>
              <TableHead align="end" className={TH}>
                {t(($) => $.deadLetters.deliveries)}
              </TableHead>
              <TableHead className={TH}>{t(($) => $.deadLetters.reason)}</TableHead>
              <TableHead className={TH}>{t(($) => $.deadLetters.inStream)}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const copy = kept.delivered[r.streamSeq];
              return (
                <TableRow key={r.streamSeq} selected={selected.has(r.streamSeq)} data-focused={focus === r.streamSeq || undefined} className={cn(!r.inStream && "text-fg-muted")}>
                  <TableCell>
                    <Checkbox checked={selected.has(r.streamSeq)} onCheckedChange={(on) => toggle(r.streamSeq, on === true)} aria-label={t(($) => $.deadLetters.select, { seq: String(r.streamSeq) })} />
                  </TableCell>
                  <TableCell align="end" className="font-mono">
                    <button type="button" className={cn("rounded-sm hover:underline", focusRing)} onClick={() => setFocus(r.streamSeq)} aria-pressed={focus === r.streamSeq}>
                      {String(r.streamSeq)}
                    </button>
                  </TableCell>
                  <TableCell className="font-mono">{r.subject ?? "—"}</TableCell>
                  <TableCell>{fmt().dateTime(new Date(r.tMs))}</TableCell>
                  <TableCell align="end">{r.deliveries !== undefined ? formatCount(r.deliveries) : "—"}</TableCell>
                  <TableCell>{r.reason === "terminated" ? t(($) => $.deadLetters.terminated) : t(($) => $.deadLetters.maxDeliveries)}</TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-inline-xs">
                      {copy !== undefined ? (
                        <>
                          <Icon icon={CheckmarkCircle} size="sm" className="text-accent" /> {t(($) => $.deadLetters.deliveredAs, { seq: String(copy) })}
                        </>
                      ) : r.inStream ? (
                        <>
                          <Icon icon={Database} size="sm" /> {t(($) => $.deadLetters.still)}
                        </>
                      ) : (
                        <>
                          <Icon icon={DismissCircle} size="sm" /> {t(($) => $.deadLetters.gone)}
                        </>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {focused ? <MessagePane key={focused.streamSeq} client={client} note={note} connId={connId} stream={stream} row={focused} /> : null}
      <CreateCaptureSheet key={`${stream}.${consumer}`} open={creating} onOpenChange={setCreating} client={client} note={note} connId={connId} replicas={streamConfig?.replicas ?? 1} servesStream={stream} consumer={consumer} onCreated={() => setAgain((n) => n + 1)} />
      {delivering ? (
        <DeliverAgainDialog
          rows={delivering}
          onClose={() => setDelivering(null)}
          client={client}
          note={note}
          connId={connId}
          profile={profile}
          stream={stream}
          consumer={consumer}
          duplicateWindowMs={streamConfig?.duplicateWindowMs ?? null}
          onDelivered={(results) => {
            setKept((k) => {
              const delivered = { ...k.delivered };
              for (const r of results) if (r.outcome === "delivered" && r.newSequence !== undefined) delivered[r.sequence] = r.newSequence;
              return { ...k, delivered };
            });
            setSelected(new Set());
          }}
          onRetry={(seqs) => setDelivering(rows.filter((r) => seqs.includes(r.streamSeq)))}
          onDone={() => setAgain((n) => n + 1)}
        />
      ) : null}
    </div>
  );
}

const TH = "text-caption-1 font-semibold text-fg-muted";

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** A message read with `getMessage` as a row of the messaging core's viewer (§5.1). */
export function messageRow(m: MessageRecord, rowId: number): MessageRow {
  return {
    rowId: String(rowId),
    source: m.source,
    subject: m.subject ?? null,
    partition: m.partition ?? null,
    offset: m.offset ?? null,
    sequence: m.sequence ?? null,
    timestampUs: String(m.timestampUs),
    timestampKind: m.timestampKind,
    operation: m.operation ?? null,
    replyTo: m.replyTo ?? null,
    headers: m.headers ? m.headers.map((h) => [h.name, h.value, h.encoding]) : null,
    keyRaw: m.keyRaw === undefined ? null : bytes(m.keyRaw),
    keyText: m.keyText ?? null,
    keyCodec: m.keyCodec ?? null,
    payloadRaw: bytes(m.payloadRaw),
    payloadSize: m.payloadSize,
    payloadTruncated: m.payloadTruncated,
    payloadText: m.payloadText ?? null,
    payloadCodec: m.payloadCodec,
    schemaRef: m.schemaRef ?? null,
    decodeError: m.decodeError ?? null,
  };
}

/** The selected dead letter's message, decoded (DOC-21 §5). */
function MessagePane({ client, note, connId, stream, row }: Pick<TabProps, "client" | "note"> & { connId: string; stream: string; row: NatsDeadLetter }) {
  const { t } = useTranslation("nats");
  const { t: tm } = useTranslation("messaging");
  const [message, setMessage] = useState<MessageRecord | null>(null);
  // One object per message: MessageDetail starts over when its message changes.
  const detail = useMemo(() => (message ? messageRow(message, row.streamSeq) : null), [message, row.streamSeq]);
  const [error, setError] = useState<DescribedError | null>(null);
  useEffect(() => {
    if (!row.inStream) return;
    client.nats.js.streams
      .getMessage({ connId, stream, sequence: row.streamSeq, decode: { value: { codec: "auto" } } })
      .then(setMessage)
      .catch((e: unknown) => setError(note(e)));
  }, [client, connId, stream, row, note]);
  // The Schema tab shows the message's schema, as the stream's Messages do.
  const loadSchema = useCallback(
    async (ref: { schema: SchemaRef; messageType: string | null }) => {
      const out = await client.messaging.schemas.inspect({ connId, schema: ref.schema, messageType: ref.messageType });
      return out.text || JSON.stringify(out.jsonSchema, null, 2);
    },
    [client, connId],
  );
  if (!row.inStream) return <p className="px-inset-lg py-stack-md text-body-1 text-fg-muted">{t(($) => $.deadLetters.goneHint)}</p>;
  if (error) return <ErrorState error={error} />;
  if (!message || !detail) return <LoadingRows label={t(($) => $.deadLetters.reading)} />;
  const headers = message.headers ?? [];
  return (
    <section aria-label={t(($) => $.deadLetters.message)} className="flex min-h-0 flex-1 flex-col gap-stack-sm border-t border-border-subtle px-inset-lg py-stack-md">
      <div className="flex items-center gap-inline-md">
        <span className="text-body-1-strong">{t(($) => $.deadLetters.messageHead, { seq: String(row.streamSeq), subject: message.subject ?? "" })}</span>
        <span className="text-caption-1 text-fg-muted">{t(($) => $.deadLetters.stored, { time: fmt().dateTime(new Date(message.timestampUs / 1000)), codec: message.payloadCodec })}</span>
        <span className="flex-1" />
        {/* A JSON value has Copy in its own toolbar; bytes that are no text have nothing to copy here. */}
        {message.payloadText && !JSON_CODECS.has(message.payloadCodec) ? <CopyButton value={message.payloadText} what={t(($) => $.deadLetters.value)} /> : null}
      </div>
      <div className="flex min-h-0 flex-1 gap-inline-xl">
        {/* The viewer's own inset comes off, so its tabs start under the title. */}
        <div className="-ms-inset-sm flex min-h-0 min-w-0 flex-1 flex-col">
          <MessageDetail message={detail} words={systemWords(tm, "jetstream")} loadSchema={loadSchema} />
        </div>
        <DescriptionList aria-label={t(($) => $.deadLetters.message)} className="w-panel-xs shrink-0">
          <Fact term={t(($) => $.deadLetters.headers)}>
            <span className="font-mono">{headers.length > 0 ? headers.map((h) => h.name).join(", ") : "—"}</span>
          </Fact>
          <Fact term={t(($) => $.deadLetters.deliveries)}>
            {t(($) => $.deadLetters.deliveriesLine, { count: row.deliveries ?? 0, reason: row.reason === "terminated" ? t(($) => $.deadLetters.terminated) : t(($) => $.deadLetters.maxDeliveries), time: fmt().dateTime(new Date(row.tMs)) })}
          </Fact>
        </DescriptionList>
      </div>
    </section>
  );
}

/** A dead-letter stream's defaults (§3.7, OQ 8): 7 days, 256 MiB. */
const CAPTURE = { maxAge: "7d", maxBytes: "256 MiB" };

interface Line {
  id: number;
  text: string;
}

/** Create a dead-letter stream (§3.7, OQ 8, OQ 28), a form sheet (guidelines §4.2): subjects for this
 *  stream (editable, one action narrows them to this consumer), named after them; file and the
 *  stream's replicas behind Storage and replicas. */
function CreateCaptureSheet({ open, onOpenChange, client, note, connId, replicas, servesStream, consumer, onCreated }: Pick<TabProps, "client" | "note"> & { open: boolean; onOpenChange(open: boolean): void; connId: string; replicas: number; servesStream: string; consumer: string; onCreated(): void }) {
  const { t } = useTranslation("nats");
  const lastId = useRef(0);
  const lineOf = (text: string): Line => ({ id: (lastId.current += 1), text });
  // A name or a replica count not typed yet follows the subjects and the stream (null).
  const fresh = () => ({ lines: captureSubjects(servesStream).map(lineOf), name: null as string | null, storage: "file" as "file" | "memory", ...CAPTURE, replicas: null as string | null });
  const [d, setD] = useState(fresh);
  const releaseGuard = useSheetGuard(open, d);
  const formRef = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(formRef);
  // Bumped when the sheet opens: the form remounts, so its section starts from the new draft.
  const [opened, setOpened] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ said: DescribedError; field: string | null; title: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    setD(fresh());
    setOpened((n) => n + 1);
    marks.clear();
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the draft is taken when the sheet opens
  }, [open]);
  const set = (patch: Partial<typeof d>) => {
    setD((x) => ({ ...x, ...patch }));
    setError((e) => (e?.field && e.field in patch ? null : e));
  };
  const setLines = (change: (lines: Line[]) => Line[]) => setD((x) => ({ ...x, lines: change(x.lines) }));
  const subjects = d.lines.map((l) => l.text);
  const name = d.name ?? captureName(subjects, servesStream, consumer);
  const reps = d.replicas ?? String(replicas);
  const wide = captureSubjects(servesStream);
  const narrow = captureSubjects(servesStream, consumer);
  const narrowed = narrow.every((s) => subjects.some((x) => x.trim() === s));
  // Swaps the stream's pair for the consumer's (or back) in place; the person's other lines stay.
  const toggleScope = () => {
    const [from, to] = narrowed ? [narrow, wide] : [wide, narrow];
    setLines((all) => {
      const out = all.map((l) => ({ ...l, text: to[from.indexOf(l.text.trim())] ?? l.text }));
      return [...to.filter((s) => !out.some((l) => l.text === s)).map(lineOf), ...out];
    });
  };
  const draft = { ...EMPTY_STREAM, name, subjects: subjects.map((s) => s.trim()), storage: d.storage, maxAge: d.maxAge, maxBytes: d.maxBytes, replicas: reps };
  // The subjects are checked line by line, by what an advisory's subject may be.
  const { subjects: _subjects, ...problems } = streamErrors(draft);
  const wrong: Record<string, string | undefined> = { ...problems };
  d.lines.forEach((l, i) => {
    const problem = captureSubjectProblem(l.text, subjects.filter((_, j) => j !== i));
    if (problem !== null) wrong[`line.${l.id}`] = problem;
  });
  const errorOf = (f: string): string | null => (error?.field === f ? error.title : marks.has(f) ? (wrong[f] ?? null) : null);
  const message = (f: string) => (errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null);
  const create = async () => {
    if (busy || !marks.press(wrong)) return;
    setBusy(true);
    setError(null);
    try {
      await client.nats.js.streams.create({ connId, config: configOf(draft) });
      void reloadStreams(connId, client);
      releaseGuard();
      onOpenChange(false);
      onCreated();
    } catch (e) {
      const said = note(e);
      if (said.remoteCode === "10065") {
        // NATS does not say which stream holds the subjects: find it.
        const all = await client.nats.js.streams.list({ connId }).catch(() => []);
        const other = all.find((s) => s.subjects.some((x) => draft.subjects.some((y) => subjectsCollide(x, y))));
        setError({ said: { ...said, title: other ? t(($) => $.deadLetters.overlapStream, { stream: other.name }) : t(($) => $.deadLetters.overlapAnother), description: said.title }, field: null, title: said.title });
      } else {
        const { field: named, title } = describeError(e);
        const field = draftField(named);
        setError({ said, field, title });
        if (field) marks.focus();
      }
    } finally {
      setBusy(false);
    }
  };
  const changed = d.storage !== "file" || reps.trim() !== String(replicas);
  const storageLine = [d.storage === "memory" ? t(($) => $.field.memory) : "", reps.trim() !== "" && reps.trim() !== String(replicas) ? t(($) => $.streamForm.line.replicas, { count: reps.trim() === "1" ? 1 : 2, n: reps }) : ""].filter((p) => p !== "").join(" · ");
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{t(($) => $.deadLetters.createTitle)}</SheetTitle>
          <SheetDescription>{t(($) => $.deadLetters.createLead)}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            key={opened}
            ref={formRef}
            id="capture-form"
            noValidate
            aria-label={t(($) => $.deadLetters.createTitle)}
            className="flex flex-col gap-stack-md"
            onBlur={() => marks.settle(wrong)}
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <MarkedContext.Provider value={marks.marked}>
              <Field invalid={errorOf("name") !== null}>
                <FieldLabel>
                  {t(($) => $.field.name)}
                  <Required />
                </FieldLabel>
                <Input value={name} onValueChange={(v) => set({ name: v })} autoComplete="off" spellCheck={false} className="font-mono" />
                {message("name")}
              </Field>
              <div role="group" aria-label={t(($) => $.term.subjectsTitle)} className="flex flex-col gap-stack-xs">
                <span className="text-body-1-strong">{t(($) => $.term.subjectsTitle)}</span>
                <span className="text-caption-1 text-fg-muted">{t(($) => $.deadLetters.subjectsHint)}</span>
                {d.lines.map((l, i) => (
                  <Field key={l.id} invalid={errorOf(`line.${l.id}`) !== null}>
                    <div className="flex items-center gap-inline-xs">
                      <Input
                        value={l.text}
                        onValueChange={(text) => setLines((all) => all.map((x) => (x.id === l.id ? { ...x, text } : x)))}
                        aria-label={t(($) => $.deadLetters.subjectLine, { n: i + 1 })}
                        autoComplete="off"
                        spellCheck={false}
                        className="flex-1 font-mono"
                      />
                      <Button appearance="subtle" size="small" disabled={d.lines.length === 1} aria-label={t(($) => $.deadLetters.removeSubject, { n: i + 1 })} onClick={() => setLines((all) => all.filter((x) => x.id !== l.id))}>
                        <Icon icon={Dismiss} />
                      </Button>
                    </div>
                    {message(`line.${l.id}`)}
                  </Field>
                ))}
                <div className="flex flex-wrap gap-inline-sm">
                  <Button appearance="outline" size="small" onClick={toggleScope}>
                    {narrowed ? t(($) => $.deadLetters.everyConsumer, { stream: servesStream }) : t(($) => $.deadLetters.onlyConsumer, { consumer })}
                  </Button>
                  <Button appearance="subtle" size="small" onClick={() => setLines((all) => [...all, lineOf("")])}>
                    <Icon icon={Add} /> {t(($) => $.deadLetters.addSubject)}
                  </Button>
                </div>
              </div>
              <Field invalid={errorOf("maxAge") !== null}>
                <FieldLabel>{t(($) => $.deadLetters.maxAge)}</FieldLabel>
                <Input value={d.maxAge} onValueChange={(maxAge) => set({ maxAge })} autoComplete="off" spellCheck={false} className="font-mono" />
                {message("maxAge")}
              </Field>
              <Field invalid={errorOf("maxBytes") !== null}>
                <FieldLabel>{t(($) => $.deadLetters.maxSize)}</FieldLabel>
                <Input value={d.maxBytes} onValueChange={(maxBytes) => set({ maxBytes })} autoComplete="off" spellCheck={false} className="font-mono" />
                {message("maxBytes")}
              </Field>
              <FormSection title={t(($) => $.kvBucketForm.storageReplicas)} changed={changed} summary={storageLine} invalid={errorOf("storage") !== null || errorOf("replicas") !== null}>
                <Field invalid={errorOf("storage") !== null}>
                  <FieldLabel>{t(($) => $.field.storage)}</FieldLabel>
                  <ToggleGroup value={[d.storage]} onValueChange={(v) => set({ storage: v[0] === "memory" ? "memory" : "file" })} aria-label={t(($) => $.field.storage)}>
                    <ToggleGroupItem value="file">{t(($) => $.deadLetters.file)}</ToggleGroupItem>
                    <ToggleGroupItem value="memory">{t(($) => $.field.memory)}</ToggleGroupItem>
                  </ToggleGroup>
                  {message("storage")}
                </Field>
                <Field invalid={errorOf("replicas") !== null}>
                  <FieldLabel>{t(($) => $.field.replicas)}</FieldLabel>
                  <Input value={reps} onValueChange={(v) => set({ replicas: v })} inputMode="numeric" />
                  <FieldDescription>{t(($) => $.deadLetters.replicasHint, { count: replicas, stream: servesStream })}</FieldDescription>
                  {message("replicas")}
                </Field>
                <DescriptionList>
                  <Fact term={t(($) => $.deadLetters.retention)}>{t(($) => $.deadLetters.limits)}</Fact>
                </DescriptionList>
              </FormSection>
            </MarkedContext.Provider>
          </form>
          <p className="mt-stack-md flex items-center gap-inline-xs text-caption-1 text-fg-muted">
            <Icon icon={Info} size="sm" /> {t(($) => $.deadLetters.readFrom)}
          </p>
          {error ? <ErrorState error={error.said} /> : null}
        </SheetBody>
        <SheetFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Button appearance="primary" type="submit" form="capture-form" loading={busy}>
            {t(($) => $.deadLetters.createButton)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

interface DeliverProps extends Pick<TabProps, "client" | "note"> {
  rows: NatsDeadLetter[];
  onClose(): void;
  connId: string;
  profile: ProfileRecord;
  stream: string;
  consumer: string;
  duplicateWindowMs: number | null;
  onDelivered(results: NatsRedelivered[]): void;
  onRetry(sequences: number[]): void;
  onDone(): void;
}

/** The other consumers of the stream that take `subjects` (they get the copies too). */
export function alsoReceive(consumers: readonly Pick<NatsConsumerInfo, "name" | "config">[], self: string, subjects: readonly string[]): string[] {
  return consumers
    .filter((c) => c.name !== self)
    .filter((c) => {
      const filters = c.config.filterSubjects;
      return subjects.some((s) => filters.length === 0 || filters.some((f) => subjectMatches(f, s)));
    })
    .map((c) => c.name)
    .sort();
}

/** Deliver again (§3.8, OQ 19, 25): publish copies, then maybe delete the originals; the result per sequence. */
function DeliverAgainDialog({ rows, onClose, client, note, connId, profile, stream, consumer, duplicateWindowMs, onDelivered, onRetry, onDone }: DeliverProps) {
  const { t } = useTranslation("nats");
  const destroyGate = useGateFor("nats.deadLetters.deleteOriginals", t(($) => $.refusal.deleteOriginals), profile);
  const [mode, setMode] = useState<"original" | "other">("original");
  const [subject, setSubject] = useState("");
  const [keepMsgId, setKeepMsgId] = useState(false);
  const [deleteAfter, setDeleteAfter] = useState(false);
  const [consumers, setConsumers] = useState<NatsConsumerInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [results, setResults] = useState<NatsRedelivered[] | null>(null);
  // Closing the dialog stops the calls still to come.
  const open = useRef(true);
  useEffect(() => () => void (open.current = false), []);
  useEffect(() => {
    client.nats.js.consumers
      .list({ connId, stream })
      .then(setConsumers)
      .catch(() => setConsumers([]));
  }, [client, connId, stream]);

  const originals = [...new Set(rows.map((r) => r.subject).filter((s): s is string => s !== undefined))];
  const target = mode === "other" ? [subject.trim()] : originals;
  const subjectProblem = mode === "other" ? (subject.trim() === "" ? t(($) => $.deadLetters.subjectRequired) : validateSubject(subject.trim())) : null;
  const bodyRef = useRef<HTMLDivElement>(null);
  const marks = useFormMarks(bodyRef);
  const shownProblem = subjectProblem && marks.has("subject") ? subjectProblem : null;
  const others = subjectProblem ? [] : alsoReceive(consumers, consumer, target);
  const sequences = rows.map((r) => r.streamSeq).sort((a, b) => a - b);
  const denied = destroyGate ? deniedItem(destroyGate).title : null;
  // The server confirms the deletion once per call, and a call takes 100 sequences (OQ 30).
  const many = sequences.length > MAX_REDELIVER;
  const deleting = deleteAfter && !denied && !many;

  const deliver = async () => {
    if (!marks.press(subjectProblem ? { subject: subjectProblem } : {})) return;
    setBusy(true);
    setError(null);
    const done: NatsRedelivered[] = [];
    let copied = false;
    try {
      let redeliveryId: string | undefined;
      for (let at = 0; at < sequences.length && open.current; at += MAX_REDELIVER) {
        const out = await client.nats.deadLetters.redeliver({ connId, stream, sequences: sequences.slice(at, at + MAX_REDELIVER), ...(mode === "other" ? { subject: subject.trim() } : {}), keepMsgId });
        done.push(...out.results);
        redeliveryId = out.redeliveryId;
      }
      copied = true;
      onDelivered(done);
      if (!open.current) return;
      setResults(done);
      if (deleting && redeliveryId && done.some((r) => r.outcome === "delivered")) {
        // The server asks for its typed confirmation (the stream's name) before it deletes.
        await client.nats.deadLetters.deleteOriginals({ connId, stream, redeliveryId });
      }
      onDone();
    } catch (e) {
      const d = note(e);
      if (!copied && done.length > 0) {
        // The copies already made stay made. The call that failed may have published before the answer was lost: say so.
        const failedCall = new Set(sequences.slice(done.length, done.length + MAX_REDELIVER));
        for (const sequence of sequences.slice(done.length)) done.push({ sequence, outcome: "failed", error: failedCall.has(sequence) ? t(($) => $.deadLetters.resultUnsure, { error: d.description ?? d.title }) : t(($) => $.deadLetters.resultNotSent) });
        onDelivered(done);
        setResults(done);
        onDone();
      }
      if (d.code !== "Cancelled") setError(d);
    } finally {
      setBusy(false);
    }
  };

  if (results) {
    const delivered = results.filter((r) => r.outcome === "delivered").length;
    const failed = results.filter((r) => r.outcome === "failed").map((r) => r.sequence);
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()} size="lg">
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(($) => $.deadLetters.resultTitle, { delivered, count: results.length })}</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-stack-md">
            <ul className="flex flex-col rounded-md border border-border-subtle">
              {results.map((r) => (
                <li key={r.sequence} className="flex items-center gap-inline-md border-b border-border-subtle px-inline-md py-stack-sm last:border-b-0">
                  <Icon icon={r.outcome === "delivered" ? CheckmarkCircle : r.outcome === "skipped" ? DismissCircle : ErrorCircle} size="md" className={r.outcome === "delivered" ? "text-success-fg" : r.outcome === "skipped" ? "text-warning-fg" : "text-danger-fg"} />
                  <span className="font-mono">{String(r.sequence)}</span>
                  <span>
                    {r.outcome === "delivered" ? t(($) => $.deadLetters.resultDelivered, { seq: String(r.newSequence ?? "?") }) : r.outcome === "skipped" ? t(($) => $.deadLetters.resultSkipped) : t(($) => $.deadLetters.resultFailed, { error: r.error ?? "" })}
                  </span>
                </li>
              ))}
            </ul>
            <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
              <Icon icon={Info} size="sm" /> {t(($) => $.deadLetters.resultNote, { subject: target.join(", "), stream })}
            </p>
            {error ? <ErrorState error={error} /> : null}
          </DialogBody>
          <DialogFooter>
            {failed.length > 0 ? (
              <Button appearance="outline" className="me-auto" onClick={() => onRetry(failed)}>
                <Icon icon={ArrowCounterclockwise} /> {t(($) => $.deadLetters.retryFailed, { count: failed.length })}
              </Button>
            ) : null}
            <Button appearance="primary" onClick={onClose}>
              {t(($) => $.action.close, { ns: "common" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="lg">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.deadLetters.deliverTitle, { count: rows.length })}</DialogTitle>
          <DialogDescription>{t(($) => $.deadLetters.deliverLead)}</DialogDescription>
        </DialogHeader>
        <DialogBody ref={bodyRef} className="flex flex-col gap-stack-md" onBlur={() => marks.settle(subjectProblem ? { subject: subjectProblem } : {})}>
          <DescriptionList className="rounded-md bg-inset px-inset-md py-inset-sm">
            <Fact term={t(($) => $.term.streamTitle)}>
              <b>{stream}</b> · {profile.name}
            </Fact>
            <Fact term={t(($) => $.deadLetters.sequence)}>
              <span className="font-mono">{sequences.join(", ")}</span>
            </Fact>
          </DescriptionList>
          <Field>
            <FieldLabel>{t(($) => $.deadLetters.subject)}</FieldLabel>
            <RadioGroup value={mode} onValueChange={(v) => setMode(v === "other" ? "other" : "original")} aria-label={t(($) => $.deadLetters.subject)} className="gap-stack-xs">
              <label className="flex items-center gap-inline-sm">
                <RadioGroupItem value="original" /> {t(($) => $.deadLetters.originalSubject)} <span className="font-mono text-fg-muted">{originals.join(", ")}</span>
              </label>
              <label className="flex items-center gap-inline-sm">
                <RadioGroupItem value="other" /> {t(($) => $.deadLetters.anotherSubject)}
              </label>
            </RadioGroup>
          </Field>
          <Field invalid={shownProblem !== null} className="ps-inset-lg">
            <Input value={subject} onValueChange={setSubject} disabled={mode !== "other"} aria-label={t(($) => $.deadLetters.anotherSubject)} className="max-w-panel-sm font-mono" />
            {shownProblem ? <FieldError match>{shownProblem}</FieldError> : null}
          </Field>
          {others.length > 0 ? (
            <Alert intent="warning" icon={<Icon icon={Warning} />}>
              <AlertDescription>{t(($) => $.deadLetters.alsoMatch, { consumers: others.join(", "), subject: target.join(", ") })}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-col gap-stack-xs">
            <span className="text-body-1-strong">{t(($) => $.deadLetters.headers)}</span>
            <label className="flex items-center gap-inline-sm">
              <Checkbox checked={keepMsgId} onCheckedChange={(v) => setKeepMsgId(v === true)} /> {t(($) => $.deadLetters.keepMsgId)}
            </label>
            <span className="ps-inset-lg text-caption-1 text-fg-muted">
              {duplicateWindowMs ? t(($) => $.deadLetters.keepMsgIdHint, { window: formatDuration(duplicateWindowMs) }) : t(($) => $.deadLetters.keepMsgIdHintNoWindow)}
            </span>
            <span className="text-caption-1 text-fg-muted">{t(($) => $.deadLetters.addedHeaders)}</span>
          </div>
          <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
            <Icon icon={ArrowDown} size="sm" className="shrink-0" /> {t(($) => $.deadLetters.order, { stream })}
          </p>
          {many ? (
            <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
              <Icon icon={Info} size="sm" /> {t(($) => $.deadLetters.chunks, { count: Math.ceil(sequences.length / MAX_REDELIVER), max: MAX_REDELIVER })}
            </p>
          ) : null}
          <div className="flex flex-col gap-stack-xs">
            <label className={cn("flex items-center gap-inline-sm", (denied || many) && "text-fg-disabled")}>
              <Checkbox checked={deleting} disabled={denied !== null || many} onCheckedChange={(v) => setDeleteAfter(v === true)} /> {t(($) => $.deadLetters.deleteAfter)}
            </label>
            <span className="ps-inset-lg text-caption-1 text-fg-muted">{denied ?? (many ? t(($) => $.deadLetters.deleteAfterMany, { max: MAX_REDELIVER }) : t(($) => $.deadLetters.deleteAfterHint))}</span>
          </div>
          {error ? <ErrorState error={error} /> : null}
        </DialogBody>
        <DialogFooter>
          <span className="flex min-w-0 flex-1 items-center gap-inline-xs text-caption-1 text-fg-muted">
            <Icon icon={History} size="sm" className="shrink-0" /> {t(($) => $.deadLetters.audited)}
          </span>
          <Button appearance="secondary" onClick={onClose}>
            {t(($) => $.action.cancel, { ns: "common" })}
          </Button>
          <Button appearance="primary" loading={busy} onClick={() => void deliver()}>
            <Icon icon={Send} /> {deleting ? t(($) => $.deadLetters.deliverAndDelete) : t(($) => $.deadLetters.deliverN, { count: rows.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
