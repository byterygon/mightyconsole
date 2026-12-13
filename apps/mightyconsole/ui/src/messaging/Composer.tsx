// The Composer (Mightyconsole spec §5.7): one form for Kafka produce, NATS publish and request, and
// KV put. The tool gives its target fields; the Composer has the key, the headers and the payload
// in any codec: a schema codec takes a schema and, for Protobuf, a message type, and its JSON is
// checked in the editor against the schema's JSON Schema (messaging.schemas.inspect, which also
// gives "Insert example"). Validate encodes on the server (messaging.encode) and shows the size and
// the first bytes; Send (Mod+Enter) is the tool's. Templates are saved with the profile.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AccessNotice, Gated, type Refusal, useRefusals } from "@/app/access-ui";
import { useDraftChanged, useKeepTab } from "@/app/leave-guard";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import { CodeEditor, type CodeDiagnostic } from "@/components/ui/code-editor";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { HexView } from "@/components/ui/hex-view";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { KeyValueEditor, type KeyValueEntry } from "@/components/ui/key-value-editor";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ArrowUp as Send } from "@/lib/icons";
import type { CodecId, ComposePayload, EncodeOutput, HeaderInput, Inspection, SchemaRef } from "@/gen/api";
import { CODECS, codecLabel } from "./CodecSelect";
import { useTranslation } from "react-i18next";
import { useFormat } from "@/i18n/format";

/** What the Composer holds. */
export interface ComposerDraft {
  key: ComposePayload | null;
  headers: KeyValueEntry[];
  value: ComposePayload;
}

/** A saved draft (spec §4.2, `Template`). */
export interface ComposerTemplate {
  id: string;
  name: string;
  draft: ComposerDraft;
}

/** A local schema the profile offers. */
export interface SchemaChoice {
  id: string;
  name: string;
  type: "avro" | "protobuf" | "jsonschema";
}

export const EMPTY_DRAFT: ComposerDraft = { key: null, headers: [], value: { codec: "json", text: "{\n  \n}" } };

const SCHEMA_CODECS = new Set<CodecId>(["avro", "protobuf", "jsonschema"]);
const JSON_TEXT = new Set<CodecId>(["json", "cbor", "msgpack", "avro", "protobuf", "jsonschema"]);
const VALUE_CODECS = CODECS.filter((c) => c.id !== "auto") as { id: CodecId; label: string }[];

/** The connection's Schema Registry, for a value encoded with a registry schema (spec §5.7). */
export interface ComposerRegistry {
  subjects(): Promise<string[]>;
  versions(subject: string): Promise<number[]>;
  /** The subject to start with: the naming strategy's for the target (Kafka: `<topic>-value`). */
  defaultSubject: string;
}

/** The headers as the API takes them. */
export function headerInputs(entries: readonly KeyValueEntry[]): HeaderInput[] {
  return entries.filter((e) => e.key !== "").map((e) => ({ key: e.key, value: e.value, encoding: e.encoding ?? "text" }));
}

export interface ComposerProps {
  /** The tool's target fields (topic and partition, subject and reply, bucket and key). */
  target: ReactNode;
  /** Whether the system has a key apart from the target (Kafka). */
  withKey?: boolean;
  /** Whether messages carry headers; KV entries do not. */
  withHeaders?: boolean;
  /** Whether the message has a payload; a NATS counter takes none (only `Nats-Incr`), so the codec and the payload box are not shown. */
  withPayload?: boolean;
  schemas: readonly SchemaChoice[];
  draft: ComposerDraft;
  onDraftChange(draft: ComposerDraft): void;
  /** `messaging.encode` for the value. */
  encode(payload: ComposePayload): Promise<EncodeOutput>;
  /** `messaging.schemas.inspect`. */
  inspect(schema: SchemaRef, messageType: string | null): Promise<Inspection>;
  /** Sends the draft; resolves to the result line ("partition 1, offset 41"). */
  onSend(draft: ComposerDraft): Promise<ReactNode>;
  templates?: readonly ComposerTemplate[];
  onSaveTemplate?: (name: string, draft: ComposerDraft) => void;
  /** Describes a failure as the UI shows it. */
  describe(error: unknown): { title: string; field?: string; line?: number; column?: number };
  /** Why the person may not send here (their roles, or the workspace's assignments, lack the permission): Send is off with the reason. */
  sendRefusal?: Refusal | null;
  /** What sending is, before "needs", for a refusal the server sends: "Publishing a message". */
  sendWhat?: string;
  /** The profile's registry: a schema codec may take its schema from a registry subject. */
  registry?: ComposerRegistry | null;
}

export function Composer({ target, withKey = false, withHeaders = true, withPayload = true, schemas, draft, onDraftChange, encode, inspect, onSend, templates, onSaveTemplate, describe, sendRefusal = null, sendWhat, registry = null }: ComposerProps) {
  // A draft changed since the tab showed it is state to lose: a step away from the tab asks first (DOC-21 §3.2.1).
  useKeepTab(useDraftChanged(true, draft), "draft");
  const { t } = useTranslation("messaging");
  const fmt = useFormat();
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [diagnostics, setDiagnostics] = useState<CodeDiagnostic[]>([]);
  const [validated, setValidated] = useState<EncodeOutput | null>(null);
  const [problem, setProblem] = useState<ReturnType<ComposerProps["describe"]> | null>(null);
  const [result, setResult] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<Refusal | null>(null);
  const refuse = useRefusals();
  const [templateName, setTemplateName] = useState("");
  const value = draft.value;
  const schemaCodec = SCHEMA_CODECS.has(value.codec);
  const schemaId = value.schema && "local" in value.schema ? value.schema.local : "";
  const offered = schemas.filter((s) => s.type === value.codec);
  const fromRegistry = value.schema !== null && value.schema !== undefined && "registry" in value.schema;

  const setValue = (patch: Partial<ComposePayload>) => {
    setValidated(null);
    setProblem(null);
    onDraftChange({ ...draft, value: { ...value, ...patch } });
  };

  // The schema's JSON Schema and example for the editor.
  useEffect(() => {
    setInspection(null);
    if (!schemaCodec || !value.schema) return;
    let stale = false;
    inspect(value.schema, value.messageType ?? null).then(
      (i) => {
        if (!stale) setInspection(i);
      },
      (e: unknown) => {
        if (!stale) setProblem(describe(e));
      },
    );
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaCodec, JSON.stringify(value.schema), value.messageType]);

  const validate = async () => {
    setProblem(null);
    try {
      setValidated(await encode(value));
    } catch (e) {
      setValidated(null);
      setProblem(describe(e));
    }
  };
  const send = async () => {
    if (sendRefusal !== null) return;
    setBusy(true);
    setProblem(null);
    setRefused(null);
    setResult(null);
    try {
      setResult(await onSend(draft));
    } catch (e) {
      // A refusal says what is missing and whom to ask, with Copy access request (DOC-25 §3.3.4).
      const r = refuse(e, sendWhat ?? null);
      if (r !== null) setRefused(r);
      else setProblem(describe(e));
    } finally {
      setBusy(false);
    }
  };
  const markers = useMemo(
    () => (problem?.field === "value" && problem.line ? [{ line: problem.line, column: problem.column ?? 1, message: problem.title }] : []),
    [problem],
  );
  const firstBytes = validated ? base64Bytes(validated.bytes).subarray(0, 256) : null;
  // "Valid: 120 bytes, orders-v1 (registry id 7)." The registry id is an identifier: raw.
  const validText = (v: EncodeOutput) => {
    const size = fmt.count(v.size);
    const id = v.schemaId !== undefined ? String(v.schemaId) : null;
    if (v.schemaRef && id !== null) return t(($) => $.composer.valid.schemaAndId, { size, schema: v.schemaRef, id });
    if (v.schemaRef) return t(($) => $.composer.valid.schema, { size, schema: v.schemaRef });
    if (id !== null) return t(($) => $.composer.valid.id, { size, id });
    return t(($) => $.composer.valid.plain, { size });
  };

  return (
    <form
      data-slot="composer"
      aria-label={t(($) => $.composer.label)}
      className="flex min-h-0 flex-1 flex-col gap-stack-md overflow-auto p-inset-md"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {templates && templates.length > 0 ? (
        <Field className="w-auto">
          <FieldLabel>{t(($) => $.composer.template)}</FieldLabel>
          <Select<string>
            size="small"
            placeholder={t(($) => $.composer.chooseTemplate)}
            items={templates.map((t) => ({ value: t.id, label: t.name }))}
            onValueChange={(id) => {
              const t = templates.find((x) => x.id === id);
              if (t) onDraftChange(structuredClone(t.draft));
            }}
          >
            {templates.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.name}
              </SelectItem>
            ))}
          </Select>
        </Field>
      ) : null}
      <fieldset className="flex flex-wrap gap-inline-md">{target}</fieldset>
      {withKey ? (
        <div className="flex flex-wrap items-end gap-inline-sm">
          <Field className="min-w-0 flex-1">
            <FieldLabel>{t(($) => $.composer.key)}</FieldLabel>
            <Input
              value={draft.key?.text ?? ""}
              placeholder={t(($) => $.composer.noKey)}
              className="font-mono"
              onValueChange={(text) => onDraftChange({ ...draft, key: text === "" ? null : { codec: draft.key?.codec ?? "utf8", text } })}
            />
          </Field>
          <Field className="w-auto">
            <FieldLabel>{t(($) => $.composer.keyCodec)}</FieldLabel>
            <Select<CodecId>
              size="medium"
              items={VALUE_CODECS.filter((c) => !SCHEMA_CODECS.has(c.id)).map((c) => ({ value: c.id, label: codecLabel(t, c) }))}
              value={draft.key?.codec ?? "utf8"}
              onValueChange={(codec) => draft.key && onDraftChange({ ...draft, key: { ...draft.key, codec: codec ?? "utf8" } })}
            >
              {VALUE_CODECS.filter((c) => !SCHEMA_CODECS.has(c.id)).map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {codecLabel(t, c)}
                </SelectItem>
              ))}
            </Select>
          </Field>
        </div>
      ) : null}
      {withHeaders ? (
        <Field>
          <FieldLabel>{t(($) => $.composer.headers)}</FieldLabel>
          <KeyValueEditor
            aria-label={t(($) => $.composer.headers)}
            keyLabel={t(($) => $.composer.headerName)}
            value={draft.headers}
            onChange={(headers) => onDraftChange({ ...draft, headers })}
            valueEncodings={["text", "base64"]}
            addLabel={t(($) => $.composer.addHeader)}
            size="small"
          />
        </Field>
      ) : null}
      {withPayload ? (
        <>
      <div className="flex flex-wrap items-end gap-inline-sm">
        <Field className="w-auto">
          <FieldLabel>{t(($) => $.composer.codec)}</FieldLabel>
          <Select<CodecId> items={VALUE_CODECS.map((c) => ({ value: c.id, label: codecLabel(t, c) }))} value={value.codec} onValueChange={(codec) => setValue({ codec: codec ?? "json", schema: null, messageType: null })}>
            {VALUE_CODECS.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {codecLabel(t, c)}
              </SelectItem>
            ))}
          </Select>
        </Field>
        {schemaCodec && registry ? (
          <Field className="w-auto">
            <FieldLabel>{t(($) => $.composer.schemaFrom)}</FieldLabel>
            <ToggleGroup
              aria-label={t(($) => $.composer.schemaFrom)}
              value={[fromRegistry ? "registry" : "local"]}
              onValueChange={(v) => {
                if (v[0] === "registry") setValue({ schema: { registry: { subject: registry.defaultSubject, version: "latest" } }, messageType: null });
                else if (v[0] === "local") setValue({ schema: null, messageType: null });
              }}
            >
              <ToggleGroupItem value="local">{t(($) => $.composer.local)}</ToggleGroupItem>
              <ToggleGroupItem value="registry">{t(($) => $.composer.registry)}</ToggleGroupItem>
            </ToggleGroup>
          </Field>
        ) : null}
        {schemaCodec && registry && fromRegistry ? <RegistrySchema registry={registry} value={value.schema!} onChange={(schema) => setValue({ schema, messageType: null })} /> : null}
        {schemaCodec && !fromRegistry ? (
          <Field className="w-auto">
            <FieldLabel>{t(($) => $.composer.schema)}</FieldLabel>
            <Select<string>
              placeholder={offered.length ? t(($) => $.composer.chooseSchema) : t(($) => $.composer.noSchema)}
              items={offered.map((s) => ({ value: s.id, label: s.name }))}
              value={schemaId || null}
              onValueChange={(id) => setValue({ schema: id ? { local: id } : null, messageType: null })}
            >
              {offered.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </Select>
          </Field>
        ) : null}
        {value.codec === "protobuf" && inspection && inspection.messageTypes.length > 0 ? (
          <Field className="w-auto">
            <FieldLabel>{t(($) => $.composer.messageType)}</FieldLabel>
            <Select<string> items={inspection.messageTypes.map((t) => ({ value: t, label: t }))} value={value.messageType ?? inspection.messageTypes[0]!} onValueChange={(t) => setValue({ messageType: t })}>
              {inspection.messageTypes.map((t) => (
                <SelectItem key={t} value={t}>
                  {t}
                </SelectItem>
              ))}
            </Select>
          </Field>
        ) : null}
        <Button type="button" appearance="subtle" disabled={!inspection} onClick={() => inspection && setValue({ text: inspection.example })}>
          {t(($) => $.composer.insertExample)}
        </Button>
      </div>
      <Field invalid={problem?.field === "value"}>
        <FieldLabel>{t(($) => $.composer.payload)}</FieldLabel>
        <CodeEditor
          aria-label={t(($) => $.composer.payload)}
          language={JSON_TEXT.has(value.codec) ? "json" : "plaintext"}
          value={value.text}
          onValueChange={(text) => setValue({ text })}
          onSubmit={() => void send()}
          {...(inspection ? { jsonSchema: inspection.jsonSchema as object } : {})}
          markers={markers}
          onDiagnosticsChange={setDiagnostics}
          className="h-panel-sm"
        />
        <FieldDescription>
          {diagnostics.length > 0
            ? t(($) => $.composer.problems, { count: diagnostics.length, line: diagnostics[0]!.line, message: diagnostics[0]!.message })
            : JSON_TEXT.has(value.codec)
              ? t(($) => $.composer.hint.json)
              : value.codec === "hex"
                ? t(($) => $.composer.hint.hex)
                : value.codec === "base64"
                  ? t(($) => $.composer.hint.base64)
                  : t(($) => $.composer.hint.text)}
        </FieldDescription>
        {problem ? <FieldError match>{problem.title}</FieldError> : null}
      </Field>
        </>
      ) : null}
      <div className="flex flex-wrap items-center gap-inline-sm">
        <Gated refusal={sendRefusal}>
          <Button type="submit" appearance="primary" loading={busy} aria-keyshortcuts="Control+Enter">
            <Icon icon={Send} /> {t(($) => $.action.send, { ns: "common" })}
          </Button>
        </Gated>
        {withPayload ? (
          <Button type="button" appearance="secondary" onClick={() => void validate()}>
            {t(($) => $.action.validate, { ns: "common" })}
          </Button>
        ) : null}
        {onSaveTemplate ? (
          <>
            <Input aria-label={t(($) => $.composer.templateName)} size="small" value={templateName} placeholder={t(($) => $.composer.templateName)} onValueChange={setTemplateName} className="w-auto" />
            <Button
              type="button"
              appearance="subtle"
              disabled={templateName.trim() === ""}
              onClick={() => {
                onSaveTemplate(templateName.trim(), draft);
                setTemplateName("");
              }}
            >
              {t(($) => $.composer.saveTemplate)}
            </Button>
          </>
        ) : null}
      </div>
      {refused ? <AccessNotice refusal={refused} onClose={() => setRefused(null)} /> : null}
      {validated && firstBytes ? (
        <div data-slot="composer-validated" className="flex flex-col gap-stack-xs">
          <p className="text-body-1 text-fg" role="status">
            {validText(validated)}
          </p>
          <HexView aria-label={t(($) => $.composer.encoded)} bytes={firstBytes} className="h-panel-xs" />
        </div>
      ) : null}
      {result ? (
        <p data-slot="composer-result" role="status" className="text-body-1 text-fg">
          {result}
        </p>
      ) : null}
    </form>
  );
}

function base64Bytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

/** A registry subject (typed or picked) and its version, latest or one of the subject's. */
function RegistrySchema({ registry, value, onChange }: { registry: ComposerRegistry; value: SchemaRef; onChange(schema: SchemaRef): void }) {
  const { t } = useTranslation("messaging");
  const ref = "registry" in value && "subject" in value.registry ? value.registry : { subject: "", version: "latest" as const };
  const [subjects, setSubjects] = useState<string[]>([]);
  const [versions, setVersions] = useState<number[]>([]);
  useEffect(() => {
    let live = true;
    registry.subjects().then((list) => live && setSubjects(list), () => {});
    return () => {
      live = false;
    };
  }, [registry]);
  useEffect(() => {
    setVersions([]);
    if (ref.subject.trim() === "") return;
    let live = true;
    registry.versions(ref.subject.trim()).then((list) => live && setVersions(list), () => {});
    return () => {
      live = false;
    };
  }, [registry, ref.subject]);
  const version = ref.version === "latest" ? "latest" : String(ref.version);
  const set = (subject: string, v: string) => onChange({ registry: { subject, version: v === "latest" ? "latest" : Number(v) } });
  return (
    <>
      <Field className="w-auto">
        <FieldLabel>{t(($) => $.composer.subject)}</FieldLabel>
        <Combobox<string> items={subjects} inputValue={ref.subject} onInputValueChange={(s) => set(s, "latest")} placeholder="orders-value" className="font-mono">
          {(item: string) => (
            <ComboboxItem key={item} value={item}>
              {item}
            </ComboboxItem>
          )}
        </Combobox>
      </Field>
      <Field className="w-auto">
        <FieldLabel>{t(($) => $.composer.version)}</FieldLabel>
        <Select<string> items={[{ value: "latest", label: t(($) => $.composer.latest) }, ...versions.map((v) => ({ value: String(v), label: String(v) }))]} value={version} onValueChange={(v) => v && set(ref.subject, v)}>
          <SelectItem value="latest">{t(($) => $.composer.latest)}</SelectItem>
          {versions.map((v) => (
            <SelectItem key={v} value={String(v)}>
              {String(v)}
            </SelectItem>
          ))}
        </Select>
      </Field>
    </>
  );
}
