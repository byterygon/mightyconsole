// A request's body (DOC-30 §3.8.2, §3.16; mockup r-multipart, the body bar): none, raw text with
// its media type (JSON, XML, text), a form (x-www-form-urlencoded), multipart parts (text or a
// file), a binary file, or GraphQL. A file is uploaded to the server in parts and kept there while
// it is used; it is never saved with the request: Save keeps the part's name, and the file is
// chosen again next time.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Field, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApiBody, ApiFileRef, ApiFormField, ApiMark } from "@/gen/api";
import { Add, Delete, Document, Warning } from "@/lib/icons";

export type BodyKind = "none" | "raw" | "form" | "multipart" | "binary" | "graphql";

const FORM = "application/x-www-form-urlencoded";
const MULTIPART = "multipart/form-data";
const BINARY = "application/octet-stream";

/** What kind of body a stored one is. */
export function kindOf(body: ApiBody | null | undefined): BodyKind {
  if (!body) return "none";
  if (body.graphql) return "graphql";
  if (body.mediaType === FORM) return "form";
  if (body.mediaType.startsWith(MULTIPART)) return "multipart";
  if (body.file) return "binary";
  return "raw";
}

const empty = (mediaType: string): ApiBody => ({ mediaType, text: "", form: [] });

/** A new body of a kind; raw takes the spec's first media type that is not a form. */
export function bodyOfKind(kind: BodyKind, specTypes: readonly string[]): ApiBody | null {
  switch (kind) {
    case "none":
      return null;
    case "raw":
      return empty(specTypes.find((m) => m !== FORM && !m.startsWith(MULTIPART)) ?? "application/json");
    case "form":
      return empty(FORM);
    case "multipart":
      return empty(MULTIPART);
    case "binary":
      return { ...empty(specTypes.find((m) => !m.includes("json") && m !== FORM && !m.startsWith(MULTIPART)) ?? BINARY), file: null };
    case "graphql":
      return { ...empty("application/json"), graphql: { query: "", variables: "" } };
  }
}

/** A new property of the spec put into a JSON body at its pointer (`/user/name`), empty; null when the text is not JSON or the place is inside an array. */
export function insertProperty(text: string, pointer: string): string | null {
  const path = pointer.split("/").slice(1);
  if (path.length === 0 || path.includes("*")) return null;
  try {
    const root: unknown = text.trim() === "" ? {} : JSON.parse(text);
    let at = root as Record<string, unknown>;
    if (typeof at !== "object" || at === null || Array.isArray(at)) return null;
    for (const key of path.slice(0, -1)) {
      const next = at[key];
      if (typeof next === "object" && next !== null && !Array.isArray(next)) at = next as Record<string, unknown>;
      else if (next === undefined) at = at[key] = {};
      else return null;
    }
    at[path.at(-1)!] = "";
    return JSON.stringify(root, null, 2);
  } catch {
    return null;
  }
}

const languageOf = (mediaType: string) => (mediaType.includes("json") ? "json" : mediaType.includes("xml") ? "xml" : "plaintext");

/** Uploads a file to the server in parts (§3.8.2); its reference goes in the body. */
export async function upload(client: MightyClient, connId: string, file: File, onProgress?: (sent: number) => void): Promise<ApiFileRef> {
  const { uploadId, partBytes } = await client.api.uploads.start({ connId, fileName: file.name, size: file.size, mediaType: file.type || null });
  try {
    for (let index = 0, at = 0; at < file.size || (index === 0 && file.size === 0); index++, at += partBytes) {
      const bytes = new Uint8Array(await file.slice(at, at + partBytes).arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      await client.api.uploads.part({ connId, uploadId, index, data: btoa(binary) });
      onProgress?.(Math.min(at + partBytes, file.size));
      if (file.size === 0) break;
    }
    const done = await client.api.uploads.finish({ connId, uploadId, sha256: null });
    return { uploadId: done.uploadId, fileName: done.fileName, size: done.size };
  } catch (e) {
    await client.api.uploads.abort({ connId, uploadId }).catch(() => undefined);
    throw e;
  }
}

function FilePick({ client, connId, file, onFile, label }: { client: MightyClient; connId: string; file: ApiFileRef | null | undefined; onFile: (f: ApiFileRef | null) => void; label: string }) {
  const { t, i18n } = useTranslation("api");
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const size = (n: number) => new Intl.NumberFormat(i18n.language, { style: "unit", unit: n >= 1_048_576 ? "megabyte" : "kilobyte", maximumFractionDigits: 1 }).format(n >= 1_048_576 ? n / 1_048_576 : n / 1024);
  if (file && sent === null)
    return (
      <span className="flex items-center gap-inline-xs text-body-1">
        <Icon icon={Document} size="sm" />
        {file.fileName} · {size(file.size)} · {file.uploadId ? t(($) => $.body.uploaded) : t(($) => $.body.chooseAgain)}
        <IconButton size="small" appearance="subtle" aria-label={t(($) => $.body.removeFile, { name: file.fileName })} onClick={() => onFile(null)}>
          <Icon icon={Delete} />
        </IconButton>
      </span>
    );
  return (
    <span className="flex flex-col gap-stack-xs">
      <FileInput
        aria-label={label}
        size="small"
        onFilesChange={(files) => {
          const f = files[0];
          if (!f) return;
          setError(null);
          setSent(0);
          upload(client, connId, f, setSent)
            .then((ref) => onFile(ref))
            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
            .finally(() => setSent(null));
        }}
      />
      {sent !== null ? <span className="text-caption-1 text-fg-muted">{t(($) => $.body.uploading, { sent: size(sent) })}</span> : null}
      {error ? <span className="text-caption-1 text-danger-fg">{error}</span> : null}
    </span>
  );
}

export function BodyPanel({ client, connId, body, onChange, specTypes, marks = [] }: { client: MightyClient; connId: string; body: ApiBody | null | undefined; onChange: (body: ApiBody | null) => void; specTypes: readonly string[]; marks?: readonly ApiMark[] }) {
  const { t } = useTranslation("api");
  const kind = kindOf(body);
  const kinds: { value: BodyKind; label: string }[] = [
    { value: "none", label: t(($) => $.body.kindNone) },
    { value: "raw", label: t(($) => $.body.kindRaw) },
    { value: "form", label: t(($) => $.body.kindForm) },
    { value: "multipart", label: t(($) => $.body.kindMultipart) },
    { value: "binary", label: t(($) => $.body.kindBinary) },
    { value: "graphql", label: t(($) => $.body.kindGraphql) },
  ];
  const parts = body?.form ?? [];
  const setPart = (i: number, patch: Partial<ApiFormField>) => body && onChange({ ...body, form: parts.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  return (
    <div className="flex flex-col gap-stack-md">
      <div className="flex flex-wrap items-end gap-inline-md">
        <Field className="w-panel-xs">
          <FieldLabel>{t(($) => $.body.kind)}</FieldLabel>
          <Select items={kinds} value={kind} onValueChange={(v) => onChange(bodyOfKind(v as BodyKind, specTypes))}>
            {kinds.map((k) => (
              <SelectItem key={k.value} value={k.value}>
                {k.label}
              </SelectItem>
            ))}
          </Select>
        </Field>
        {body && (kind === "raw" || kind === "binary") ? (
          <Field className="w-panel-sm">
            <FieldLabel>{t(($) => $.body.mediaType)}</FieldLabel>
            <Input className="font-mono" value={body.mediaType} onValueChange={(mediaType) => onChange({ ...body, mediaType })} list="api-media-types" />
            <datalist id="api-media-types">
              {specTypes.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>
        ) : null}
      </div>
      {body && kind === "raw" ? <CodeEditor aria-label={t(($) => $.body.text)} language={languageOf(body.mediaType)} value={body.text} onValueChange={(text) => onChange({ ...body, text })} className="min-h-panel-xs" /> : null}
      {body && kind === "form" ? (
        <KeyValueEditor aria-label={t(($) => $.body.fields)} keyLabel={t(($) => $.request.colName)} allowDuplicates value={parts.map((p) => ({ key: p.name, value: p.value }))} onChange={(rows) => onChange({ ...body, form: rows.map((r) => ({ name: r.key, value: r.value })) })} addLabel={t(($) => $.body.addField)} size="small" />
      ) : null}
      {body && kind === "multipart" ? (
        <>
          <table className="w-full" aria-label={t(($) => $.body.parts)}>
            <thead>
              <tr className="text-caption-1 text-fg-muted">
                <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colName)}</th>
                <th className="pe-inline-md text-start font-normal">{t(($) => $.body.partKind)}</th>
                <th className="text-start font-normal">{t(($) => $.request.colValue)}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {parts.map((p, i) => (
                <tr key={i} className="border-b border-border-subtle align-top">
                  <td className="py-stack-xs pe-inline-md">
                    <Input size="small" aria-label={t(($) => $.body.partName, { n: i + 1 })} className="font-mono" value={p.name} onValueChange={(name) => setPart(i, { name })} />
                  </td>
                  <td className="py-stack-xs pe-inline-md">
                    <Select size="small" aria-label={t(($) => $.body.partKindOf, { n: i + 1 })} items={[{ value: "text", label: t(($) => $.body.partText) }, { value: "file", label: t(($) => $.body.partFile) }]} value={p.file !== undefined ? "file" : "text"} onValueChange={(v) => body && onChange({ ...body, form: parts.map((q, j) => (j !== i ? q : v === "file" ? { name: q.name, value: "", file: null } : { name: q.name, value: q.value })) })}>
                      <SelectItem value="text">{t(($) => $.body.partText)}</SelectItem>
                      <SelectItem value="file">{t(($) => $.body.partFile)}</SelectItem>
                    </Select>
                  </td>
                  <td className="py-stack-xs pe-inline-md">
                    {p.file !== undefined ? (
                      <FilePick client={client} connId={connId} file={p.file} onFile={(file) => setPart(i, { file })} label={t(($) => $.body.chooseFor, { name: p.name || String(i + 1) })} />
                    ) : (
                      <Input size="small" aria-label={t(($) => $.body.partValue, { n: i + 1 })} value={p.value} onValueChange={(value) => setPart(i, { value })} />
                    )}
                  </td>
                  <td className="py-stack-xs">
                    <IconButton size="small" appearance="subtle" aria-label={t(($) => $.body.removePart, { n: i + 1 })} onClick={() => onChange({ ...body, form: parts.filter((_, j) => j !== i) })}>
                      <Icon icon={Delete} />
                    </IconButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button appearance="subtle" className="self-start" onClick={() => onChange({ ...body, form: [...parts, { name: "", value: "" }] })}>
            <Icon icon={Add} /> {t(($) => $.body.addPart)}
          </Button>
        </>
      ) : null}
      {body && kind === "binary" ? <FilePick client={client} connId={connId} file={body.file} onFile={(file) => onChange({ ...body, file })} label={t(($) => $.body.chooseFile)} /> : null}
      {body && kind === "graphql" && body.graphql ? (
        <>
          <CodeEditor aria-label={t(($) => $.body.query)} language="graphql" value={body.graphql.query} onValueChange={(query) => onChange({ ...body, graphql: { ...body.graphql!, query } })} className="min-h-panel-xs" />
          <CodeEditor aria-label={t(($) => $.body.variables)} language="json" value={body.graphql.variables} onValueChange={(variables) => onChange({ ...body, graphql: { ...body.graphql!, variables } })} />
        </>
      ) : null}
      {kind === "multipart" || kind === "binary" ? (
        <Alert intent="info">
          <AlertTitle>{t(($) => $.body.filesTitle)}</AlertTitle>
          <AlertDescription>{t(($) => $.body.filesLine)}</AlertDescription>
        </Alert>
      ) : null}
      {marks.length > 0 ? (
        <ul className="flex flex-col gap-stack-xs" aria-label={t(($) => $.marks.bodyTitle, { count: marks.length })} data-testid="body-marks">
          {marks.map((m) => {
            const name = m.field.replace(/^(body|form):/, "");
            const text = body && kind === "raw" && m.kind === "new" ? insertProperty(body.text, name) : null;
            return (
              <li key={m.field + m.kind} className="flex flex-wrap items-center gap-inline-md text-caption-1 text-warning-fg">
                <Icon icon={Warning} size="sm" />
                {m.kind === "new" ? (m.required ? t(($) => $.marks.bodyNewRequired, { name }) : t(($) => $.marks.bodyNew, { name })) : null}
                {m.kind === "removed" ? t(($) => $.marks.bodyRemoved, { name }) : null}
                {m.kind === "retyped" ? t(($) => $.marks.bodyRetyped, { name, type: m.expected ?? "" }) : null}
                {m.kind === "mediaType" ? t(($) => $.marks.bodyMediaType) : null}
                {m.kind === "uncheckable" ? t(($) => $.marks.bodyUncheckable, { name }) : null}
                {text !== null && body ? (
                  <Button size="small" appearance="subtle" onClick={() => onChange({ ...body, text })}>
                    {t(($) => $.marks.insert)}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {kind === "raw" ? <p className="text-caption-1 text-fg-muted">{t(($) => $.body.variablesHint)}</p> : null}
    </div>
  );
}
