// Publish to stream, Batch (DOC-21 §6.8.5, OQ 161, mockup frames b-list and b-refused): a list of up
// to 1,000 messages that the Mightyconsole server sends as one atomic batch, so the 10 s commit
// window is not the browser's. The ack shows the batch id, the count and the sequences; a refused
// batch names the server's code and says nothing was stored. The checks that need no server run
// while typing (batch-lines.ts); the server repeats them.
import { useEffect, useState } from "react";
import { isRpcError } from "@byterygon/ambidex";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { deniedItem, useGateFor } from "@/app/access-ui";
import { EmptyLine } from "@/app/states";
import { headerInputs } from "@/messaging/Composer";
import { describeError } from "@/messaging/compose-helpers";
import { ArrowDown, ArrowImport, ArrowUp, Copy, Delete, Edit, Send } from "@/lib/icons";
import type * as api from "@/gen/api";
import { useTranslation } from "react-i18next";
import type { TabProps } from "../types";
import { type BatchRow, type BatchStream, MAX_BATCH, type RowProblem, checkRows, couldBeMeant, emptyRow, parseJsonLines, streamOf } from "./batch-lines";
import { fixed, formatCount } from "./format";
import { requestTimeoutOf, validateSubject } from "./profile";

const SAMPLE_LINE = '{"subject":"orders.eu.paid","headers":{"Nats-Msg-Id":"o-1"},"payload":{"id":"o-1"}}';

/** What a refused batch said: the server's words and its code. */
interface Refusal {
  title: string;
  code: string | undefined;
  detail: string | undefined;
}

const refusalOf = (e: unknown): Refusal => {
  const remote = isRpcError(e) ? (e.details as { remote?: { code?: string; detail?: string } } | undefined)?.remote : undefined;
  return { title: describeError(e).title, code: remote?.code, detail: remote?.detail };
};

export function PublishBatch({ client, connId, profile }: Pick<TabProps, "client" | "profile"> & { connId: string }) {
  const { t } = useTranslation("nats");
  const next = useState({ n: 1 })[0];
  const fresh = (subject = "") => emptyRow(next.n++, subject);
  const [rows, setRows] = useState<BatchRow[]>(() => [fresh()]);
  const [open, setOpen] = useState<number | null>(rows[0]!.id);
  const [streams, setStreams] = useState<BatchStream[] | null>(null);
  const [ack, setAck] = useState<api.NatsJsPublishBatchOutput | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [sent, setSent] = useState<BatchRow[]>([]);
  const [sending, setSending] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  const gate = useGateFor("nats.js.publishBatch", t(($) => $.refusal.publishToStream), profile);

  useEffect(() => {
    let stale = false;
    client.nats.js.streams
      .list({ connId })
      .then((all) => !stale && setStreams(all.map((s) => ({ name: s.name, subjects: s.subjects, allowAtomic: s.allowAtomic }))))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [client, connId]);

  const problems = checkRows(rows, streams, (s) => validateSubject(s) === null);
  const target = streams && rows[0] ? streamOf(streams, rows[0].subject.trim()) : undefined;
  const notAtomic = target && !target.allowAtomic ? target.name : null;
  const tooMany = rows.length > MAX_BATCH;
  const canSend = rows.length > 0 && !tooMany && problems.size === 0 && notAtomic === null && !sending && gate === null;

  const change = (id: number, f: (r: BatchRow) => BatchRow) => setRows((all) => all.map((r) => (r.id === id ? f(r) : r)));
  const move = (i: number, by: number) =>
    setRows((all) => {
      const j = i + by;
      if (j < 0 || j >= all.length) return all;
      const out = [...all];
      [out[i], out[j]] = [out[j]!, out[i]!];
      return out;
    });
  const add = (subject = "") => {
    const row = fresh(subject);
    setRows((all) => [...all, row]);
    setOpen(row.id);
  };
  const duplicate = (i: number) =>
    setRows((all) => {
      const copy = { ...structuredClone(all[i]!), id: next.n++ };
      return [...all.slice(0, i + 1), copy, ...all.slice(i + 1)];
    });
  const paste = () => {
    const parsed = parseJsonLines(pasted);
    if ("error" in parsed) return setPasteError(t(($) => $.publish.batch.pasteProblem[parsed.error.problem], { line: parsed.error.line }));
    if (parsed.rows.length === 0) return setPasteError(t(($) => $.publish.batch.pasteEmpty));
    setRows((all) => [...all.filter((r) => r.subject !== "" || r.headers.length > 0 || r.payload.text !== ""), ...parsed.rows.map((r) => ({ ...r, id: next.n++ }))]);
    setOpen(null);
    setPasting(false);
    setPasted("");
    setPasteError(null);
  };

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setAck(null);
    setRefusal(null);
    setSent(rows);
    try {
      const out = await client.nats.js.publishBatch(
        { connId, messages: rows.map((r) => ({ subject: r.subject.trim(), headers: headerInputs(r.headers), payload: r.payload })) },
        { timeoutMs: requestTimeoutOf(profile) + 5000 },
      );
      setAck(out);
    } catch (e) {
      setRefusal(refusalOf(e));
    } finally {
      setSending(false);
    }
  };

  const text = (p: RowProblem) =>
    p.kind === "subject"
      ? t(($) => $.publish.batch.problem.subject)
      : p.kind === "noStream"
        ? t(($) => $.publish.batch.problem.noStream)
        : p.kind === "otherStream"
          ? t(($) => $.publish.batch.problem.otherStream, { stream: p.stream, first: p.first })
          : p.kind === "batchHeader"
            ? t(($) => $.publish.batch.problem.batchHeader, { name: p.name })
            : p.kind === "lastMsgId"
              ? t(($) => $.publish.batch.problem.lastMsgId)
              : t(($) => $.publish.batch.problem.twice, { n: p.first + 1 });
  const meant = refusal ? couldBeMeant(refusal.code, sent) : [];

  return (
    <div data-batch className="mt-stack-md flex min-h-0 flex-1 border-t border-border-subtle">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-stack-md overflow-auto p-inset-md">
        <p className="text-body-1 text-fg-muted">{t(($) => $.publish.batch.lead, { max: formatCount(MAX_BATCH) })}</p>
        <Field>
          <FieldLabel>
            {t(($) => $.publish.batch.messages)}{" "}
            <span className="font-normal text-fg-muted">
              {target && !notAtomic ? t(($) => $.publish.batch.inStream, { n: formatCount(rows.length), stream: target.name }) : formatCount(rows.length)}
            </span>
          </FieldLabel>
          {notAtomic ? (
            <Alert intent="warning">
              <AlertDescription>{t(($) => $.publish.batch.notAtomic, { stream: notAtomic })}</AlertDescription>
            </Alert>
          ) : null}
          {tooMany ? (
            <Alert intent="warning">
              <AlertDescription>{t(($) => $.publish.batch.tooMany, { max: formatCount(MAX_BATCH) })}</AlertDescription>
            </Alert>
          ) : null}
          {rows.length === 0 ? <EmptyLine>{t(($) => $.publish.batch.none)}</EmptyLine> : null}
          <ol className="flex max-h-panel-lg flex-col gap-stack-xs overflow-auto">
            {rows.map((r, i) => {
              const problem = problems.get(i);
              const maybe = meant.includes(i);
              return (
                <li key={r.id} data-testid="batch-row" data-invalid={problem ? "" : undefined} className={`flex flex-col gap-stack-sm rounded-md border p-inset-sm ${problem || maybe ? "border-danger-border" : "border-border-subtle"}`}>
                  <div className="flex items-center gap-inline-sm text-body-1">
                    <span className="w-control-md shrink-0 text-end text-fg-muted">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate font-mono">{r.subject || t(($) => $.publish.batch.noSubject)}</span>
                    <span className="shrink-0 text-fg-muted">{t(($) => $.publish.batch.headers, { count: r.headers.length })}</span>
                    <span className="hidden min-w-0 max-w-panel-xs flex-1 truncate font-mono text-fg-muted md:inline">{r.payload.text.replace(/\s+/g, " ")}</span>
                    <IconButton size="small" aria-label={t(($) => $.publish.batch.edit, { n: i + 1 })} aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                      <Icon icon={Edit} />
                    </IconButton>
                    <IconButton size="small" aria-label={t(($) => $.publish.batch.up, { n: i + 1 })} disabled={i === 0} onClick={() => move(i, -1)}>
                      <Icon icon={ArrowUp} />
                    </IconButton>
                    <IconButton size="small" aria-label={t(($) => $.publish.batch.down, { n: i + 1 })} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                      <Icon icon={ArrowDown} />
                    </IconButton>
                    <IconButton size="small" aria-label={t(($) => $.publish.batch.duplicate, { n: i + 1 })} onClick={() => duplicate(i)}>
                      <Icon icon={Copy} />
                    </IconButton>
                    <IconButton size="small" aria-label={t(($) => $.publish.batch.remove, { n: i + 1 })} onClick={() => setRows((all) => all.filter((x) => x.id !== r.id))}>
                      <Icon icon={Delete} />
                    </IconButton>
                  </div>
                  {problem ? <p className="text-caption-1 text-danger-fg">{text(problem)}</p> : null}
                  {maybe ? <p className="text-caption-1 text-danger-fg">{t(($) => $.publish.batch.couldBe)}</p> : null}
                  {open === r.id ? (
                    <div className="flex flex-col gap-stack-sm">
                      <Field>
                        <FieldLabel>{t(($) => $.term.subjectTitle)}</FieldLabel>
                        <Input value={r.subject} onValueChange={(subject) => change(r.id, (x) => ({ ...x, subject }))} placeholder="orders.eu.created" className="font-mono" spellCheck={false} autoComplete="off" />
                      </Field>
                      <KeyValueEditor value={r.headers} onChange={(headers) => change(r.id, (x) => ({ ...x, headers }))} allowDuplicates keyLabel={t(($) => $.publish.batch.headerName)} addLabel={t(($) => $.publish.batch.addHeader)} />
                      <Field>
                        <FieldLabel>{t(($) => $.publish.batch.payload)}</FieldLabel>
                        <ToggleGroup aria-label={t(($) => $.publish.batch.codec)} value={[r.payload.codec]} onValueChange={(v) => v[0] && change(r.id, (x) => ({ ...x, payload: { ...x.payload, codec: v[0] as "utf8" | "json" } }))}>
                          <ToggleGroupItem value="utf8">{t(($) => $.publish.batch.text)}</ToggleGroupItem>
                          <ToggleGroupItem value="json">JSON</ToggleGroupItem>
                        </ToggleGroup>
                        <Textarea rows={4} value={r.payload.text} onValueChange={(v) => change(r.id, (x) => ({ ...x, payload: { ...x.payload, text: v } }))} className="font-mono" spellCheck={false} />
                      </Field>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
          <div className="flex gap-inline-sm">
            <Button size="small" appearance="subtle" onClick={() => add(rows.at(-1)?.subject ?? "")}>
              {t(($) => $.publish.batch.add)}
            </Button>
            <Button size="small" appearance="subtle" onClick={() => setPasting(true)}>
              <Icon icon={ArrowImport} size="sm" /> {t(($) => $.publish.batch.paste)}
            </Button>
          </div>
        </Field>
        <div className="flex items-center gap-inline-sm">
          <Button appearance="primary" data-batch-send onClick={() => void send()} disabled={!canSend} loading={sending} {...deniedItem(gate)}>
            <Icon icon={Send} /> {t(($) => $.publish.batch.send)}
          </Button>
        </div>
      </div>
      <aside aria-label={t(($) => $.publish.ack)} className="flex w-panel-md shrink-0 flex-col gap-stack-md overflow-auto border-s border-border-subtle p-inset-md">
        <h3 className="text-subtitle-2 text-fg">{t(($) => $.publish.ack)}</h3>
        {ack ? (
          <>
            <Alert intent="success">
              <AlertTitle>{t(($) => $.publish.batch.stored, { count: ack.count, n: formatCount(ack.count), stream: ack.stream })}</AlertTitle>
              <AlertDescription>{t(($) => $.publish.batch.sequences, { a: formatCount(ack.firstSequence), b: formatCount(ack.lastSequence) })}</AlertDescription>
            </Alert>
            <DescriptionList aria-label={t(($) => $.publish.ack)}>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.publish.batch.batchId)}</DescriptionListTerm>
                <DescriptionListDetails className="font-mono">{ack.batchId}</DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.publish.batch.count)}</DescriptionListTerm>
                <DescriptionListDetails>{formatCount(ack.count)}</DescriptionListDetails>
              </DescriptionListItem>
              <DescriptionListItem>
                <DescriptionListTerm>{t(($) => $.publish.answeredIn)}</DescriptionListTerm>
                <DescriptionListDetails>{t(($) => $.time.ms, { n: fixed(ack.elapsedMs, 0) })}</DescriptionListDetails>
              </DescriptionListItem>
            </DescriptionList>
          </>
        ) : refusal ? (
          <Alert intent="danger">
            <AlertTitle>{t(($) => $.publish.batch.refused)}</AlertTitle>
            <AlertDescription>
              <span className="block" lang="en">{refusal.detail ?? refusal.title}</span>
              {refusal.code ? <span className="block font-mono text-fg-muted">({refusal.code})</span> : null}
              {meant.length > 0 ? <span className="block">{t(($) => $.publish.batch.notWhich)}</span> : null}
            </AlertDescription>
          </Alert>
        ) : (
          <EmptyLine>{t(($) => $.publish.batch.noAck)}</EmptyLine>
        )}
      </aside>
      <Dialog open={pasting} onOpenChange={setPasting} size="lg">
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(($) => $.publish.batch.paste)}</DialogTitle>
            <DialogDescription>
              {t(($) => $.publish.batch.pasteLead)} <InfoHint label={t(($) => $.publish.batch.pasteHintLabel)}>{t(($) => $.publish.batch.pasteHint)}</InfoHint>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-stack-sm">
            <Textarea aria-label={t(($) => $.publish.batch.pasteLabel)} rows={10} value={pasted} onValueChange={setPasted} className="font-mono" spellCheck={false} placeholder={SAMPLE_LINE} />
            {pasteError ? <p role="alert" className="text-body-1 text-danger-fg">{pasteError}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setPasting(false)}>{t(($) => $.publish.batch.cancel)}</Button>
            <Button appearance="primary" onClick={paste}>
              {t(($) => $.publish.batch.addPasted)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
