// The detail pane of MessageViewer (Mightyconsole spec §5.6): Value, Key, Headers, Raw, Schema and
// Metadata of one message, all read from its batch (Load full payload and the schema text are the
// only calls).
import { useEffect, useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { CodeEditor } from "@/components/ui/code-editor";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { HexView } from "@/components/ui/hex-view";
import { JsonView } from "@/app/json-view";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyPart } from "@/app/states";
import type { MessageRow } from "./arrow";
import { timestampText } from "./arrow";
import type { SystemWords } from "./words";
import { Trans, useTranslation } from "react-i18next";
import { useFormat } from "@/i18n/format";
import { Code, Document, List } from "@/lib/icons";
import { parseSchemaRef } from "./schema-ref";
import type { ValueQuery } from "./query";
import { type DecodeAs, DecodeAsPanel } from "./schemas/DecodeAs";
import { ValueExplorer } from "./ValueExplorer";

/** Fetches a schema's text for the Schema tab (the tool's `messaging.schemas.inspect`). */
export type SchemaLoader = (ref: NonNullable<ReturnType<typeof parseSchemaRef>>) => Promise<string>;

export const JSON_CODECS: ReadonlySet<string> = new Set(["json", "cbor", "msgpack", "avro", "protobuf", "jsonschema"]);

/** A schema's text: a JSON value (JSON Schema, Avro) in the JSON view, anything else (Protobuf) as plain text. */
function SchemaText({ text }: { text: string }) {
  const { t } = useTranslation("messaging");
  const json = useMemo(() => {
    try {
      return { value: JSON.parse(text) as unknown };
    } catch {
      return null;
    }
  }, [text]);
  return json ? <JsonView modeKey="messaging.message.schema" defaultMode="text" value={json.value} aria-label={t(($) => $.detail.tab.schema)} className="max-h-panel-md" /> : <CodeBlock code={text} language="text" aria-label={t(($) => $.detail.tab.schema)} />;
}

/** A loaded full payload is UTF-8 text: JSON when it parses as JSON (it was cut, so it was not decoded). */
function fullCodec(text: string): string {
  const t = text.trimStart();
  if (!t.startsWith("{") && !t.startsWith("[")) return "utf8";
  try {
    JSON.parse(text);
    return "json";
  } catch {
    return "utf8";
  }
}

function ValueView({ text, codec, raw, label, empty, query }: { text: string | null; codec: string | null; raw: Uint8Array | null; label: string; empty: string; query?: ValueQuery | undefined }) {
  if (raw === null && text === null) return <EmptyPart icon={Document} title={empty} />;
  // The Query bar (TSK-113): jq on the value, run by the server.
  if (text !== null && codec !== null && JSON_CODECS.has(codec) && query) return <ValueExplorer modeKey="messaging.message.value" label={label} text={text} query={query} className="min-h-0 flex-1" />;
  if (text !== null && codec !== null && JSON_CODECS.has(codec)) return <JsonView modeKey="messaging.message.value" aria-label={label} text={text} defaultExpandDepth={2} className="min-h-0 flex-1" />;
  // The Text view: read-only Monaco (TSK-93), with find, selection and line numbers.
  if (text !== null && codec !== "hex") return <CodeEditor language="plaintext" readOnly variant="ghost" aria-label={label} value={text} className="h-auto min-h-0 flex-1" />;
  return <HexView aria-label={label} bytes={raw ?? new Uint8Array()} className="min-h-0 flex-1" />;
}

/** `Nats-TTL` (seconds, `30m` or `never`) as when the message goes: "Goes at 18 Nov 2026, 02:30:04". */
function ExpiryNote({ value, storedUs }: { value: string; storedUs: string }) {
  const { t } = useTranslation("messaging");
  const fmt = useFormat();
  const secs = /^\d+$/.test(value) ? Number(value) : (ttlSeconds(value) ?? 0);
  if (secs <= 0) return value === "never" ? <span className="text-caption-1 text-fg-muted">{t(($) => $.detail.ttlNever)}</span> : null;
  return <span className="text-caption-1 text-fg-muted">{t(($) => $.detail.ttlGoes, { time: fmt.dateTime(new Date(Number(storedUs) / 1000 + secs * 1000)) })}</span>;
}

function HeaderLinkButton({ link }: { link: ReturnType<HeaderLink> }) {
  if (!link) return null;
  return (
    <Button appearance="transparent" size="small" onClick={link.open}>
      {link.label}
    </Button>
  );
}

/** Whole seconds of a Go-style duration (`1h30m`), or null. */
function ttlSeconds(text: string): number | null {
  const parts = [...text.matchAll(/(\d+)([hms])/g)];
  if (parts.length === 0 || parts.map((p) => p[0]).join("") !== text) return null;
  return parts.reduce((sum, [, n, unit]) => sum + Number(n) * { h: 3600, m: 60, s: 1 }[unit as "h"], 0);
}

export interface MessageDetailProps {
  message: MessageRow;
  /** The system's words (./words.ts): the key's, the position's and the source's names. */
  words: SystemWords;
  onCompose?: ((message: MessageRow) => void) | undefined;
  onLoadFull?: ((message: MessageRow) => Promise<Uint8Array>) | null | undefined;
  loadSchema?: SchemaLoader | undefined;
  rowActions?: readonly { label: string; disabled?: string; run(message: MessageRow): void }[] | undefined;
  /** "Decode as…" on a message that did not decode: the tool's codecs and its mapping targets. */
  decodeAs?: DecodeAs | undefined;
  /** jq on the value, on the server (TSK-113): the Value tab's Query bar. */
  query?: ValueQuery | undefined;
  /** A header whose value names a place of the tool (NATS's `Nats-Scheduler`): a link there, or null. */
  headerLink?: HeaderLink | undefined;
}

/** The link a header's value opens: its words and what it does. */
export type HeaderLink = (name: string, value: string) => { label: string; open(): void } | null;

export function MessageDetail({ message: m, words, onCompose, onLoadFull, loadSchema, rowActions, decodeAs, query, headerLink }: MessageDetailProps) {
  const { t } = useTranslation("messaging");
  const fmt = useFormat();
  const [full, setFull] = useState<Uint8Array | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [schemaText, setSchemaText] = useState<string | null>(null);
  const [decoding, setDecoding] = useState(false);
  useEffect(() => {
    setFull(null);
    setLoadError(null);
    setSchemaText(null);
    setDecoding(false);
  }, [m]);
  const failed = m.decodeError !== null && !m.payloadTruncated;
  const ref = parseSchemaRef(m.schemaRef);
  const loadFull = async () => {
    if (!onLoadFull) return;
    setLoading(true);
    try {
      setFull(await onLoadFull(m));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  const showSchema = async () => {
    if (!ref || !loadSchema) return;
    try {
      setSchemaText(await loadSchema(ref));
    } catch (e) {
      setSchemaText(t(($) => $.detail.schemaFailed, { error: e instanceof Error ? e.message : String(e) }));
    }
  };
  const raw = full ?? m.payloadRaw;
  const fullText = full ? new TextDecoder().decode(full) : null;

  return (
    <div data-slot="message-detail" className="flex size-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-inline-sm px-inset-sm py-inset-xs">
        <Badge appearance="tint" variant="neutral">{m.payloadCodec}</Badge>
        {m.schemaRef ? <Badge appearance="tint" variant="info">{m.schemaRef}</Badge> : null}
        <span className="min-w-0 flex-1" />
        {onCompose ? (
          <Button appearance="subtle" size="small" onClick={() => onCompose(m)}>
            {t(($) => $.detail.openInComposer)}
          </Button>
        ) : null}
        {rowActions?.map((a) => (
          <Button key={a.label} appearance="subtle" size="small" onClick={() => a.run(m)} disabled={a.disabled !== undefined} title={a.disabled}>
            {a.label}
          </Button>
        ))}
        {decodeAs && failed ? (
          <Button appearance={decoding ? "secondary" : "primary"} size="small" aria-expanded={decoding} onClick={() => setDecoding((d) => !d)}>
            {t(($) => $.detail.decodeAs)}
          </Button>
        ) : null}
      </div>
      {m.decodeError ? (
        <Alert intent={m.payloadTruncated ? "info" : "warning"} className="mx-inset-sm">
          <AlertTitle>{m.payloadTruncated ? t(($) => $.detail.cut) : t(($) => $.detail.notDecoded)}</AlertTitle>
          <AlertDescription>{m.decodeError}</AlertDescription>
        </Alert>
      ) : null}
      {decodeAs && failed && decoding ? (
        <div className="min-h-0 shrink overflow-auto px-inset-sm pt-stack-xs">
          <DecodeAsPanel message={m} decodeAs={decodeAs} />
        </div>
      ) : null}
      <Tabs defaultValue="value" className="flex min-h-0 flex-1 flex-col">
        <TabsList moreLabel={t(($) => $.detail.moreTabs)}>
          <TabsTrigger value="value">{t(($) => $.detail.tab.value)}</TabsTrigger>
          {m.keyRaw !== null ? <TabsTrigger value="key">{words.key}</TabsTrigger> : null}
          <TabsTrigger value="headers">{t(($) => $.detail.tab.headers)}</TabsTrigger>
          <TabsTrigger value="raw">{t(($) => $.detail.tab.raw)}</TabsTrigger>
          <TabsTrigger value="schema">{t(($) => $.detail.tab.schema)}</TabsTrigger>
          <TabsTrigger value="metadata">{t(($) => $.detail.tab.metadata)}</TabsTrigger>
        </TabsList>
        <TabsContent value="value" className="flex min-h-0 flex-1 flex-col gap-stack-xs overflow-auto p-inset-sm">
          {m.payloadTruncated && !full ? (
            onLoadFull ? (
              <Button appearance="secondary" size="small" loading={loading} onClick={() => void loadFull()} className="self-start">
                {t(($) => $.detail.loadFull, { size: fmt.count(m.payloadSize) })}
              </Button>
            ) : (
              <p className="text-caption-1 text-fg-muted">{t(($) => $.detail.cannotRefetch, { size: fmt.count(m.payloadRaw.length) })}</p>
            )
          ) : null}
          {loadError ? <p className="text-caption-1 text-danger-fg">{loadError}</p> : null}
          <ValueView text={fullText ?? m.payloadText} codec={fullText !== null ? fullCodec(fullText) : m.payloadCodec} raw={raw} label={t(($) => $.detail.tab.value)} empty={t(($) => $.detail.noValue)} query={query} />
        </TabsContent>
        {m.keyRaw !== null ? (
          <TabsContent value="key" className="flex min-h-0 flex-1 flex-col overflow-auto p-inset-sm">
            <ValueView text={m.keyText} codec={m.keyCodec} raw={m.keyRaw} label={words.key} empty={words.noKey} />
          </TabsContent>
        ) : null}
        <TabsContent value="headers" className="min-h-0 flex-1 overflow-auto p-inset-sm">
          {m.headers && m.headers.length > 0 ? (
            <DescriptionList>
              {m.headers.map(([name, value, encoding], i) => (
                <DescriptionListItem key={`${name}-${i}`}>
                  <DescriptionListTerm>{name}</DescriptionListTerm>
                  <DescriptionListDetails>
                    <span className="font-mono">{value}</span> {encoding === "base64" ? <Badge appearance="tint" variant="neutral">base64</Badge> : null}
                    {name === "Nats-TTL" ? <ExpiryNote value={value} storedUs={m.timestampUs} /> : null}
                    {headerLink ? <HeaderLinkButton link={headerLink(name, value)} /> : null}
                  </DescriptionListDetails>
                </DescriptionListItem>
              ))}
            </DescriptionList>
          ) : (
            <EmptyPart icon={List} title={t(($) => $.detail.noHeaders)} />
          )}
        </TabsContent>
        <TabsContent value="raw" className="flex min-h-0 flex-1 flex-col p-inset-sm">
          <HexView aria-label={t(($) => $.detail.rawValue)} bytes={raw} className="min-h-0 flex-1" />
        </TabsContent>
        <TabsContent value="schema" className="flex min-h-0 flex-1 flex-col gap-stack-xs overflow-auto p-inset-sm">
          {m.schemaRef ? (
            <>
              <p className="text-body-1 text-fg">
                {ref?.messageType ? (
                  <Trans t={t} i18nKey={($) => $.detail.decodedWithType} values={{ schema: m.schemaRef, type: ref.messageType }} components={{ mono: <span className="font-mono" /> }} />
                ) : (
                  <Trans t={t} i18nKey={($) => $.detail.decodedWith} values={{ schema: m.schemaRef }} components={{ mono: <span className="font-mono" /> }} />
                )}
              </p>
              {loadSchema && ref ? (
                schemaText === null ? (
                  <Button appearance="secondary" size="small" className="self-start" onClick={() => void showSchema()}>
                    {t(($) => $.detail.showSchema)}
                  </Button>
                ) : (
                  <SchemaText text={schemaText} />
                )
              ) : null}
            </>
          ) : (
            <EmptyPart icon={Code} title={t(($) => $.detail.noSchema, { codec: m.payloadCodec })} />
          )}
        </TabsContent>
        <TabsContent value="metadata" className="min-h-0 flex-1 overflow-auto p-inset-sm">
          <DescriptionList>
            <Meta term={words.source} value={m.source} />
            {m.subject !== null ? <Meta term={m.operation !== null ? t(($) => $.detail.meta.key) : t(($) => $.detail.meta.subject)} value={m.subject} /> : null}
            {m.partition !== null ? <Meta term={t(($) => $.detail.meta.partition)} value={String(m.partition)} /> : null}
            {m.offset !== null ? <Meta term={t(($) => $.detail.meta.offset)} value={m.offset} /> : null}
            {m.sequence !== null ? <Meta term={words.position} value={m.sequence} /> : null}
            <Meta term={t(($) => $.detail.meta.timestamp)} value={`${timestampText(m.timestampUs)} (${m.timestampKind})`} />
            <Meta
              term={t(($) => $.detail.meta.size)}
              value={m.payloadTruncated ? t(($) => $.detail.meta.sizeCut, { size: fmt.count(m.payloadSize), inline: fmt.count(m.payloadRaw.length) }) : t(($) => $.detail.meta.sizeBytes, { size: fmt.count(m.payloadSize) })}
            />
            {m.replyTo !== null ? <Meta term={t(($) => $.detail.meta.replyTo)} value={m.replyTo} /> : null}
            {m.operation !== null ? <Meta term={t(($) => $.detail.meta.operation)} value={m.operation} /> : null}
            <Meta term={t(($) => $.detail.meta.codecs)} value={m.keyCodec ? t(($) => $.detail.meta.codecsWithKey, { value: m.payloadCodec, key: m.keyCodec }) : t(($) => $.detail.meta.codecsValue, { value: m.payloadCodec })} />
          </DescriptionList>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Meta({ term, value }: { term: string; value: string }) {
  return (
    <DescriptionListItem>
      <DescriptionListTerm>{term}</DescriptionListTerm>
      <DescriptionListDetails className="font-mono">{value}</DescriptionListDetails>
    </DescriptionListItem>
  );
}
