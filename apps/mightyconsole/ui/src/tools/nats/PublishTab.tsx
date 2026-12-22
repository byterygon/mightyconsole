// `nats.publish {}` (Mightyconsole spec §6.3 "Publish", mockup frame nats-publish): the messaging
// core's Composer with the subject, and the reply subject (Publish) or the timeout (Request). In
// Request mode the reply shows beside the form with the time it took, its subject and codec; "No
// responders" and a timeout are said plainly and keep the form. Publish to stream (TSK-254, DOC-21
// OQ 142) waits for the stream's ack and shows stream, sequence and duplicate; `Nats-Msg-Id` and
// `Nats-Expected-*` stay plain headers. The send history (DOC-21 Open
// question 45 (o)) keeps the tab's last 20 sends to send again; it lives in the tab, not on the
// server or in the profile.
import { useCallback, useEffect, useState } from "react";
import { isRpcError } from "@byterygon/ambidex";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Button } from "@/components/ui/button";
import { JsonView } from "@/app/json-view";
import { CodeBlock } from "@/components/ui/code-block";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useGateFor } from "@/app/access-ui";
import { CopyButton, Page, PageHeader } from "@/app/page";
import { DisconnectedState } from "@/app/states";
import type * as api from "@/gen/api";
import { Composer, type ComposerDraft, type ComposerTemplate, EMPTY_DRAFT, headerInputs } from "@/messaging/Composer";
import { describeError, schemaChoices } from "@/messaging/compose-helpers";
import type { TabProps } from "../types";
import { bookmarksOf, requestTimeoutOf, validateSubject } from "./profile";
import { fixed, fmt, formatCount, formatSize } from "./format";
import { PublishBatch } from "./PublishBatch";
import { TtlField } from "./TtlField";
import { bigText, isIncrement } from "./CountersView";
import { EMPTY_TTL, type TtlDraft, ttlHeader, ttlOf, ttlProblem } from "./ttl";
import { Info, Send } from "@/lib/icons";
import { EmptyPart } from "./parts";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

export type PublishMode = "publish" | "request" | "stream";

/** The tab's title: its mode. */
export const publishTitle = (params: Record<string, unknown>) =>
  params["mode"] === "request" ? i18n.t(($) => $.publish.request, { ns: "nats" }) : params["mode"] === "stream" ? i18n.t(($) => $.publish.toStream, { ns: "nats" }) : i18n.t(($) => $.publish.title, { ns: "nats" });

const modeOf = (params: Record<string, unknown>): PublishMode => (params["mode"] === "request" || params["mode"] === "stream" ? params["mode"] : "publish");

/** One send of this tab. */
export interface SendRecord {
  id: number;
  at: Date;
  mode: PublishMode;
  subject: string;
  replyTo: string;
  timeoutMs: number;
  draft: ComposerDraft;
  /** "164 B", "Reply in 12 ms", "No responders on svc.echo". */
  outcome: string;
  ok: boolean;
}

/** Sends kept per tab. */
export const HISTORY_SIZE = 20;

/** The newest first, at most 20. */
export function remember(history: readonly SendRecord[], record: SendRecord): SendRecord[] {
  return [record, ...history].slice(0, HISTORY_SIZE);
}

function base64Text(b64: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

/** The reply's text: the decoded value, pretty when it is JSON; else the raw bytes as text. */
export function replyText(reply: api.MessageRecord): { text: string; json: boolean } {
  const text = reply.payloadText ?? base64Text(reply.payloadRaw);
  try {
    return { text: JSON.stringify(JSON.parse(text), null, 2), json: true };
  } catch {
    return { text, json: false };
  }
}

const describeSend = (e: unknown): { title: string; field?: string; line?: number; column?: number } => {
  const d = describeError(e);
  // The Composer marks "value" (the payload); the server names "payload".
  return d.field === "payload" ? { ...d, field: "value" } : d;
};

export function PublishTab({ tab, profile, connId, client, useTabActions, updateProfile, navigate }: TabProps) {
  const { t } = useTranslation("nats");
  // The mode is the place's (the URL's publish or request): followed, and the toggle writes it back.
  const fromMode = modeOf(tab.params);
  const [mode, showMode] = useState<PublishMode>(fromMode);
  useEffect(() => showMode(fromMode), [fromMode]);
  const setMode = (next: PublishMode) => {
    showMode(next);
    if (next === fromMode) return;
    const { mode: _, ...rest } = tab.params;
    const params = next === "publish" ? rest : { ...rest, mode: next };
    navigate?.({ kind: tab.kind, params, title: publishTitle(params) }, { replace: true });
  };
  const [subject, setSubject] = useState(typeof tab.params["subject"] === "string" ? tab.params["subject"] : "");
  const [replyTo, setReplyTo] = useState("");
  const [timeout, setTimeoutText] = useState(String(requestTimeoutOf(profile)));
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const [reply, setReply] = useState<api.NatsRequestOutput | null>(null);
  const [ack, setAck] = useState<api.NatsJsPublishOutput | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [history, setHistory] = useState<SendRecord[]>([]);
  const [ttl, setTtl] = useState<TtlDraft>(EMPTY_TTL);
  // Publish to stream: one message or an atomic batch (PublishBatch, DOC-21 §6.8.5).
  const [batch, setBatch] = useState(false);
  // The stream that takes the subject (Publish to stream): its TTL field is shown only when it allows per-message TTL.
  const [taker, setTaker] = useState<{ name: string; allowMessageTtl: boolean; allowCounter: boolean } | null>(null);
  // A counter stream's subject: an Increment (sent as Nats-Incr, DOC-21 OQ 157) in place of the payload.
  const [increment, setIncrement] = useState("+1");
  const subjectText = subject.trim();
  useEffect(() => {
    setTaker(null);
    if (mode !== "stream" || connId === null || validateSubject(subjectText) !== null) return;
    let stale = false;
    const timer = setTimeout(() => {
      client.nats.js.streams
        .list({ connId, subject: subjectText })
        .then((streams) => !stale && setTaker(streams[0] ? { name: streams[0].name, allowMessageTtl: streams[0].allowMessageTtl, allowCounter: streams[0].allowCounter } : null))
        .catch(() => undefined);
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [mode, connId, subjectText, client]);
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const templates = (Array.isArray(profile.extras["templates"]) ? profile.extras["templates"] : []) as ComposerTemplate[];
  const targetSubject = subject.trim() || "_";
  const encode = useCallback(
    (payload: api.ComposePayload) => client.messaging.encode({ connId, target: { kind: "subject", subject: targetSubject }, part: "value", payload }),
    [client, connId, targetSubject],
  );
  const inspect = useCallback((schema: api.SchemaRef, messageType: string | null) => client.messaging.schemas.inspect({ connId, schema, messageType }), [client, connId]);
  const suggestions = bookmarksOf(profile.extras).filter((s) => validateSubject(s) === null && s !== subject.trim());
  const what = mode === "publish" ? t(($) => $.refusal.publish) : mode === "stream" ? t(($) => $.refusal.publishToStream) : t(($) => $.refusal.request);
  const sendRefusal = useGateFor(mode === "publish" ? "nats.core.publish" : mode === "stream" ? "nats.js.publish" : "nats.core.request", what, profile);
  const inBatch = mode === "stream" && batch;
  useTabActions({ primary: () => (inBatch ? document.querySelector<HTMLButtonElement>(`[data-tab="${tab.id}"] [data-batch-send]`)?.click() : document.querySelector<HTMLFormElement>(`[data-tab="${tab.id}"] [data-slot=composer]`)?.requestSubmit()) });

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;

  const timeoutMs = Number(timeout);
  const timeoutProblem = mode === "request" && !(Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 300_000) ? t(($) => $.invalid.milliseconds, { max: "300000" }) : null;
  const send = async (d: ComposerDraft) => {
    const s = subject.trim();
    const problem = validateSubject(s) ?? (mode === "publish" && replyTo.trim() !== "" ? validateSubject(replyTo) : null);
    if (problem) {
      setFieldError({ field: validateSubject(s) ? "subject" : "replyTo", message: problem });
      throw new Error(problem);
    }
    if (timeoutProblem) throw new Error(timeoutProblem);
    const askedTtl = mode === "stream" && taker?.allowMessageTtl ? ttlOf(ttl) : null;
    if (mode === "stream" && taker?.allowMessageTtl && ttlProblem(ttl) !== null) throw new Error(ttlProblem(ttl) ?? "");
    const counting = mode === "stream" && taker?.allowCounter === true;
    if (counting && !isIncrement(increment)) {
      setFieldError({ field: "increment", message: t(($) => $.counters.incrementProblem) });
      throw new Error(t(($) => $.counters.incrementProblem));
    }
    setFieldError(null);
    const base = { id: Date.now(), at: new Date(), mode, subject: s, replyTo: replyTo.trim(), timeoutMs, draft: structuredClone(d) };
    try {
      if (mode === "publish") {
        const out = await client.nats.core.publish({ connId, subject: s, replyTo: replyTo.trim() || null, headers: headerInputs(d.headers), payload: d.value });
        setHistory((h) => remember(h, { ...base, outcome: t(($) => $.publish.published, { size: formatSize(out.bytes) }), ok: true }));
        return out.schemaRef ? t(($) => $.publish.sentWithSchema, { bytes: formatCount(out.bytes), subject: s, schema: out.schemaRef }) : t(($) => $.publish.sent, { bytes: formatCount(out.bytes), subject: s });
      }
      if (mode === "stream") {
        setAck(null);
        setFailure(null);
        const out = await client.nats.js.publish({ connId, subject: s, headers: [...headerInputs(d.headers).filter((h) => !askedTtl || h.key.toLowerCase() !== "nats-ttl"), ...(askedTtl ? [{ key: "Nats-TTL", value: ttlHeader(askedTtl), encoding: "text" as const }] : []), ...(counting ? [{ key: "Nats-Incr", value: increment.trim(), encoding: "text" as const }] : [])], payload: counting ? { codec: "utf8", text: "" } : d.value }, { timeoutMs: requestTimeoutOf(profile) + 5000 });
        setAck(out);
        setHistory((h) => remember(h, { ...base, outcome: out.duplicate ? t(($) => $.publish.duplicateOutcome, { stream: out.stream, sequence: formatCount(out.sequence) }) : t(($) => $.publish.storedOutcome, { stream: out.stream, sequence: formatCount(out.sequence) }), ok: true }));
        const stored = t(($) => $.publish.storedIn, { stream: out.stream, sequence: formatCount(out.sequence), ms: fixed(out.elapsedMs, 0) });
        return out.value !== undefined ? `${stored} · ${t(($) => $.counters.nowIs, { subject: s, value: bigText(out.value) })}` : stored;
      }
      setReply(null);
      setFailure(null);
      const out = await client.nats.core.request({ connId, subject: s, headers: headerInputs(d.headers), payload: d.value, timeoutMs, decode: null }, { timeoutMs: timeoutMs + 5000 });
      setReply(out);
      setHistory((h) => remember(h, { ...base, outcome: t(($) => $.publish.replyIn, { ms: fixed(out.elapsedMs, 0) }), ok: true }));
      return t(($) => $.publish.replyInSize, { ms: fixed(out.elapsedMs, 1), size: formatSize(out.reply.payloadSize) });
    } catch (e) {
      const d2 = describeSend(e);
      if (d2.field === "subject" || d2.field === "replyTo") setFieldError({ field: d2.field, message: d2.title });
      if (mode !== "publish" && isRpcError(e)) setFailure(d2.title);
      setHistory((h) => remember(h, { ...base, outcome: d2.title, ok: false }));
      throw e;
    }
  };
  const again = (r: SendRecord) => {
    setMode(r.mode);
    setSubject(r.subject);
    setReplyTo(r.replyTo);
    setTimeoutText(String(r.timeoutMs));
    setDraft(structuredClone(r.draft));
  };

  const shown = reply ? replyText(reply.reply) : null;
  return (
    <Page>
      <PageHeader
        title={t(($) => $.publish.title)}
        subtitle={t(($) => $.publish.subtitle, { profile: profile.name })}
        actions={
          <div className="flex items-center gap-inline-md">
          {mode === "stream" ? (
            <ToggleGroup aria-label={t(($) => $.publish.batch.how)} value={[batch ? "batch" : "one"]} onValueChange={(v) => v[0] && setBatch(v[0] === "batch")}>
              <ToggleGroupItem value="one">{t(($) => $.publish.batch.one)}</ToggleGroupItem>
              <ToggleGroupItem value="batch">{t(($) => $.publish.batch.batch)}</ToggleGroupItem>
            </ToggleGroup>
          ) : null}
          <ToggleGroup aria-label={t(($) => $.publish.mode)} value={[mode]} onValueChange={(v) => v[0] && setMode(v[0] as PublishMode)}>
            <ToggleGroupItem value="publish">{t(($) => $.publish.title)}</ToggleGroupItem>
            <ToggleGroupItem value="request">{t(($) => $.publish.request)}</ToggleGroupItem>
            <ToggleGroupItem value="stream">{t(($) => $.publish.toStream)}</ToggleGroupItem>
          </ToggleGroup>
          </div>
        }
      />
      {inBatch ? <div data-tab={tab.id} className="flex min-h-0 flex-1 flex-col"><PublishBatch client={client} connId={connId} profile={profile} /></div> : null}
      <div data-tab={tab.id} className={inBatch ? "hidden" : "mt-stack-md flex min-h-0 flex-1 border-t border-border-subtle"}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Composer
            target={
              <>
                <Field className="min-w-0 flex-1" invalid={fieldError?.field === "subject"}>
                  <FieldLabel>{t(($) => $.term.subjectTitle)}</FieldLabel>
                  <Input value={subject} onValueChange={setSubject} className="font-mono" spellCheck={false} autoComplete="off" />
                  {suggestions.length > 0 ? (
                    <FieldDescription>
                      {t(($) => $.subjects.bookmarks)}{" "}
                      {suggestions.map((s) => (
                        <Button key={s} size="small" appearance="subtle" className="font-mono" onClick={() => setSubject(s)}>
                          {s}
                        </Button>
                      ))}
                    </FieldDescription>
                  ) : (
                    <FieldDescription>{t(($) => $.publish.wholeSubject)}</FieldDescription>
                  )}
                  {fieldError?.field === "subject" ? <FieldError match>{fieldError.message}</FieldError> : null}
                </Field>
                {mode === "publish" ? (
                  <Field className="min-w-0 flex-1" invalid={fieldError?.field === "replyTo"}>
                    <FieldLabel>{t(($) => $.publish.replySubject)}</FieldLabel>
                    <Input value={replyTo} onValueChange={setReplyTo} placeholder={t(($) => $.value.optional)} className="font-mono" spellCheck={false} autoComplete="off" />
                    {fieldError?.field === "replyTo" ? <FieldError match>{fieldError.message}</FieldError> : null}
                  </Field>
                ) : mode === "request" ? (
                  <Field className="w-auto" invalid={timeoutProblem !== null}>
                    <FieldLabel>{t(($) => $.publish.timeout)}</FieldLabel>
                    <Input inputMode="numeric" value={timeout} onValueChange={setTimeoutText} />
                    <FieldDescription>{t(($) => $.publish.timeoutDescription)}</FieldDescription>
                    {timeoutProblem ? <FieldError match>{timeoutProblem}</FieldError> : null}
                  </Field>
                ) : mode === "stream" && taker ? (
                  taker.allowCounter ? (
                    <Field className="w-auto" invalid={fieldError?.field === "increment"}>
                      <FieldLabel>{t(($) => $.counters.increment)}</FieldLabel>
                      <Input value={increment} onValueChange={setIncrement} className="font-mono" spellCheck={false} autoComplete="off" />
                      <FieldDescription>{t(($) => $.counters.publishHint)}</FieldDescription>
                      {fieldError?.field === "increment" ? <FieldError match>{fieldError.message}</FieldError> : null}
                    </Field>
                  ) : taker.allowMessageTtl ? (
                    <TtlField value={ttl} onChange={setTtl} description={t(($) => $.publish.ttlDescription, { stream: taker.name })} />
                  ) : (
                    <p className="flex items-center gap-inline-xs self-end text-caption-1 text-fg-muted">
                      <Icon icon={Info} size="sm" /> {t(($) => $.publish.noTtl, { stream: taker.name })}
                    </p>
                  )
                ) : null}
              </>
            }
            withPayload={!(mode === "stream" && taker?.allowCounter)}
            schemas={schemaChoices(profile)}
            draft={draft}
            onDraftChange={setDraft}
            encode={encode}
            inspect={inspect}
            onSend={send}
            templates={templates}
            describe={describeSend}
            sendRefusal={sendRefusal}
            sendWhat={what}
            {...(updateProfile
              ? {
                  onSaveTemplate: (name: string, d: ComposerDraft) =>
                    void updateProfile((r) => {
                      const saved = (Array.isArray(r.extras["templates"]) ? r.extras["templates"] : []) as ComposerTemplate[];
                      return { ...r, extras: { ...r.extras, templates: [...saved.filter((t) => t.name !== name), { id: crypto.randomUUID(), name, draft: d }] } };
                    }),
                }
              : {})}
          />
        </div>
        <aside aria-label={mode === "request" ? t(($) => $.publish.replyAndHistory) : mode === "stream" ? t(($) => $.publish.ackAndHistory) : t(($) => $.field.history)} className="flex w-panel-md shrink-0 flex-col gap-stack-md overflow-auto border-s border-border-subtle p-inset-md">
          {mode === "request" ? (
            <section aria-label={t(($) => $.publish.reply)} className="flex flex-col gap-stack-sm">
              <h3 className="flex items-center gap-inline-sm text-body-1-strong text-fg">
                {t(($) => $.publish.reply)} {reply ? <Badge appearance="tint" variant="success">{t(($) => $.time.ms, { n: fixed(reply.elapsedMs, 0) })}</Badge> : null}
              </h3>
              {reply && shown ? (
                <>
                  <p className="flex flex-wrap items-center gap-inline-xs text-caption-1 text-fg-muted">
                    <Trans t={t} i18nKey={($) => $.publish.from} values={{ source: reply.reply.subject ?? reply.reply.source }} components={{ code: <span className="font-mono" /> }} />
                    <CopyButton value={reply.reply.subject ?? reply.reply.source} what={t(($) => $.copy.replySubject)} />· {formatSize(reply.reply.payloadSize)} · {reply.reply.payloadCodec}
                    {reply.reply.schemaRef ? ` · ${reply.reply.schemaRef}` : ""}
                  </p>
                  {shown.json ? <JsonView modeKey="nats.publish.reply" defaultMode="text" text={shown.text} aria-label={t(($) => $.publish.replyPayload)} className="max-h-panel-sm" /> : <CodeBlock aria-label={t(($) => $.publish.replyPayload)} code={shown.text} language="text" copyable wrap className="max-h-panel-sm" />}
                  {reply.reply.headers && reply.reply.headers.length > 0 ? (
                    <ul aria-label={t(($) => $.publish.replyHeaders)} className="flex flex-col gap-stack-xs text-caption-1">
                      {reply.reply.headers.map((h, i) => (
                        <li key={`${h.name}-${i}`} className="font-mono">
                          <span className="text-fg">{h.name}</span>: <span className="text-fg-muted">{h.value}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {reply.reply.decodeError ? <p className="text-caption-1 text-danger-fg"><span lang="en">{reply.reply.decodeError}</span></p> : null}
                </>
              ) : failure ? (
                <p role="alert" className="text-body-1 text-danger-fg">
                  {failure}
                </p>
              ) : (
                <EmptyPart icon={Send} title={t(($) => $.publish.noReply)} className="px-0" />
              )}
            </section>
          ) : null}
          {mode === "stream" ? (
            <section aria-label={t(($) => $.publish.ack)} className="flex flex-col gap-stack-sm">
              <h3 className="text-body-1-strong text-fg">{t(($) => $.publish.ack)}</h3>
              {ack ? (
                <>
                  <Alert intent={ack.duplicate ? "warning" : "success"}>
                    <AlertTitle>{ack.duplicate ? t(($) => $.publish.duplicateTitle) : t(($) => $.publish.storedTitle, { stream: ack.stream, sequence: formatCount(ack.sequence) })}</AlertTitle>
                    <AlertDescription>{ack.duplicate ? t(($) => $.publish.duplicateText, { stream: ack.stream }) : t(($) => $.publish.storedText)}</AlertDescription>
                  </Alert>
                  <DescriptionList aria-label={t(($) => $.publish.ack)}>
                    <DescriptionListItem>
                      <DescriptionListTerm>{t(($) => $.term.streamTitle)}</DescriptionListTerm>
                      <DescriptionListDetails className="font-mono">{ack.stream}</DescriptionListDetails>
                    </DescriptionListItem>
                    <DescriptionListItem>
                      <DescriptionListTerm>{t(($) => $.publish.sequence)}</DescriptionListTerm>
                      <DescriptionListDetails className="font-mono">{formatCount(ack.sequence)}{ack.duplicate ? ` ${t(($) => $.publish.firstCopy)}` : ""}</DescriptionListDetails>
                    </DescriptionListItem>
                    <DescriptionListItem>
                      <DescriptionListTerm>{t(($) => $.publish.duplicate)}</DescriptionListTerm>
                      <DescriptionListDetails>{ack.duplicate ? t(($) => $.value.yes) : t(($) => $.value.no)}</DescriptionListDetails>
                    </DescriptionListItem>
                    {ack.value !== undefined ? (
                      <DescriptionListItem>
                        <DescriptionListTerm>{t(($) => $.counters.total)}</DescriptionListTerm>
                        <DescriptionListDetails className="font-mono">{bigText(ack.value)}</DescriptionListDetails>
                      </DescriptionListItem>
                    ) : null}
                    {ack.domain ? (
                      <DescriptionListItem>
                        <DescriptionListTerm>{t(($) => $.publish.domain)}</DescriptionListTerm>
                        <DescriptionListDetails className="font-mono">{ack.domain}</DescriptionListDetails>
                      </DescriptionListItem>
                    ) : null}
                    <DescriptionListItem>
                      <DescriptionListTerm>{t(($) => $.publish.answeredIn)}</DescriptionListTerm>
                      <DescriptionListDetails>{t(($) => $.time.ms, { n: fixed(ack.elapsedMs, 0) })}</DescriptionListDetails>
                    </DescriptionListItem>
                  </DescriptionList>
                </>
              ) : failure ? (
                <Alert intent="danger">
                  <AlertTitle>{failure}</AlertTitle>
                </Alert>
              ) : (
                <EmptyPart icon={Send} title={t(($) => $.publish.noAck)} className="px-0" />
              )}
            </section>
          ) : null}
          <section aria-label={t(($) => $.publish.sendHistory)} className="flex flex-col gap-stack-sm">
            <h3 className="text-body-1-strong text-fg">{history.length > 0 ? t(($) => $.publish.historyCount, { n: history.length }) : t(($) => $.field.history)}</h3>
            {history.length === 0 ? (
              <p className="text-caption-1 text-fg-muted">{t(($) => $.publish.historyEmpty, { n: HISTORY_SIZE })}</p>
            ) : (
              <ol className="flex flex-col gap-stack-xs">
                {history.map((r) => (
                  <li key={r.id} className="flex items-center gap-inline-sm text-caption-1">
                    <Badge appearance="tint" variant={r.ok ? "neutral" : "danger"}>
                      {r.mode === "request" ? t(($) => $.publish.request) : r.mode === "stream" ? t(($) => $.publish.toStream) : t(($) => $.publish.title)}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-mono text-fg">{r.subject}</span> <span className="text-fg-muted">· {fmt().time(r.at)} · {r.outcome}</span>
                    </span>
                    <Button size="small" appearance="subtle" onClick={() => again(r)} aria-label={t(($) => $.publish.useAgainLabel, { subject: r.subject, time: fmt().time(r.at) })}>
                      {t(($) => $.publish.useAgain)}
                    </Button>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </aside>
      </div>
    </Page>
  );
}
