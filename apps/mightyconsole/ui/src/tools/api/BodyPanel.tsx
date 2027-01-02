// A request's body (DOC-30 §3.8.2, §3.16; mockup r-multipart, the body bar): none, raw text with
// its media type (JSON, XML, text), a form (x-www-form-urlencoded), multipart parts (text or a
// file), or a binary file; GraphQL has a page of its own (GraphqlPanel). A file is uploaded to the server in parts and kept there while
// it is used; it is never saved with the request: Save keeps the part's name, and the file is
// chosen again next time.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeEditor, type CodeCompletion, type CodeDiagnostic } from "@/components/ui/code-editor";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import type { ApiBody, ApiEndpointDetail, ApiFileRef, ApiGraphql, ApiFormField, ApiMark } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Add, Checkmark, ChevronDown, Delete, Document, Flash, Warning } from "@/lib/icons";
import { Rows } from "./Rows";
import { SchemaForm, fieldKind } from "./SchemaForm";
import { useFromWord } from "./from-word";
import { useVariableHover } from "./variable-hover";
import { type Given, typedVariable } from "./variables";
import { beautifyXml } from "./xml";
import { bodySchema, exampleFromSchema, examplesOf, schemaRoot, textOf } from "./spec";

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

/** A GraphQL body as the JSON it is sent as, to go on by hand. */
export const asRaw = ({ query, variables, operationName }: ApiGraphql): ApiBody => ({ ...empty("application/json"), text: `{\n  "query": ${JSON.stringify(query)},\n  "variables": ${variables.trim() || "{}"}${operationName ? `,\n  "operationName": ${JSON.stringify(operationName)}` : ""}\n}` });

/** `{{` and `{{$` complete to my variables and to the values made at send time; `about` says what one holds. */
export function variableCompletion(variables: readonly Given[], about: (g: Given) => string, vaults: readonly string[] = []): CodeCompletion {
  return {
    triggerCharacters: ["{", "$"],
    provide: ({ text, offset }) => {
      const open = typedVariable(text, offset);
      if (!open) return [];
      return [
        ...vaults.filter(() => open.typed !== "" && "vault:".startsWith(open.typed)).map((v) => ({ label: `{{vault:${v}/…}}`, kind: "function" as const, detail: v, insertText: `{{vault:${v}/\${1:secret/data/path}#\${2:key}\\}\\}`, snippet: true, replace: { start: open.start, end: offset } })),
        ...variables.filter((g) => g.name.startsWith(open.typed)).map((g) => ({ label: `{{${g.name}}}`, kind: g.from === "dynamic" ? ("function" as const) : ("variable" as const), detail: about(g), insertText: `{{${g.name}}}`, replace: { start: open.start, end: offset } })),
      ];
    },
  };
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

/** `text` laid out with two spaces: strings, numbers and `{{variables}}` stay as written, so nothing is lost as a parse would. Null when brackets or strings do not close. */
export function beautify(text: string): string | null {
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|\{\{[^{}]*\}\}|[{}[\],:]|[^\s{}[\],:"]+|"/g) ?? [];
  const open: string[] = [];
  let out = "";
  const line = () => `\n${"  ".repeat(open.length)}`;
  for (const [i, token] of tokens.entries()) {
    if (token === '"') return null;
    if (token === "{" || token === "[") {
      open.push(token);
      out += token;
      if (tokens[i + 1] !== (token === "{" ? "}" : "]")) out += line();
    } else if (token === "}" || token === "]") {
      if (open.pop() !== (token === "}" ? "{" : "[")) return null;
      const before = tokens[i - 1];
      out += before === "{" || before === "[" ? token : line() + token;
    } else if (token === ",") out += token + line();
    else if (token === ":") out += ": ";
    // Two values in a row are not JSON: a comment, or a comma left out.
    else if (i > 0 && !/^[{[,:]$/.test(tokens[i - 1]!)) return null;
    else out += token;
  }
  return open.length === 0 ? out : null;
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

/** A form's rows as shown: the files of one name, one after the other, are one row (mockup p-form). */
export interface Group {
  at: number;
  count: number;
}
/** `apart`: places no row reaches across, as around a row whose name is being typed. */
export function groupsOf(form: readonly ApiFormField[], apart: readonly number[] = []): Group[] {
  const out: Group[] = [];
  form.forEach((f, i) => {
    const last = out.at(-1);
    const before = form[i - 1];
    if (last && before?.file && f.file && f.name === before.name && !f.off === !before.off && !apart.includes(i)) last.count++;
    else out.push({ at: i, count: 1 });
  });
  return out;
}

/** The files of one row: each with its name and a way out, and an input that adds more. */
export function FilePick({ client, connId, files, onFiles, label, multiple = false, most, onBusy }: { client: MightyClient; connId: string; files: readonly ApiFileRef[]; onFiles: (files: ApiFileRef[]) => void; label: string; multiple?: boolean; /** The most bytes of one file, and the line that says so. */ most?: { bytes: number; line: string }; /** Counts the fields with a file on its way, or one that failed: they have to stay, in sight or not. */ onBusy?: ((more: 1 | -1) => void) | undefined }) {
  const { t } = useTranslation("api");
  const size = useFormat().bytes;
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The row as it is when an upload ends: another part may have been typed since it began.
  const now = useRef({ files, onFiles, onBusy });
  now.current = { files, onFiles, onBusy };
  // Once the row is gone, a file that still comes has nowhere to go: what it knew may be another request by now.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  const busy = sent !== null;
  const stays = busy || error !== null;
  useEffect(() => {
    if (!stays) return;
    now.current.onBusy?.(1);
    return () => now.current.onBusy?.(-1);
  }, [stays]);
  const line = useId();
  const take = async (chosen: File[]) => {
    if (chosen.length === 0) return;
    if (most && chosen.some((f) => f.size > most.bytes)) return setError(most.line);
    setError(null);
    try {
      for (const f of chosen) {
        setSent(0);
        const ref = await upload(client, connId, f, setSent);
        if (gone.current) return;
        // A file named by an import, or saved, is only a name: the one chosen now takes its place.
        const kept = now.current.files.filter((x) => x.uploadId || (multiple && x.fileName !== ref.fileName));
        now.current.onFiles([...kept, ref]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSent(null);
    }
  };
  return (
    <span className="flex flex-col gap-stack-xs">
      {files.map((file, n) => (
        <span key={`${n} ${file.fileName}`} className="flex min-w-0 items-center gap-inline-xs text-body-1">
          <Icon icon={Document} size="sm" />
          <span className="min-w-0 wrap-anywhere">
            {file.fileName} · {size(file.size)} · {file.uploadId ? t(($) => $.body.uploaded) : t(($) => $.body.chooseAgain)}
          </span>
          <IconButton size="small" appearance="subtle" aria-label={t(($) => $.body.removeFile, { name: file.fileName })} onClick={() => onFiles(files.filter((_, i) => i !== n))}>
            <Icon icon={Delete} />
          </IconButton>
        </span>
      ))}
      {multiple || !files.some((f) => f.uploadId) ? <FileInput key={files.length} aria-label={label} aria-describedby={error || most ? line : undefined} size="small" multiple={multiple} disabled={busy} onFilesChange={(chosen) => void take(chosen)} /> : null}
      {sent !== null ? <span className="text-caption-1 text-fg-muted">{t(($) => $.body.uploading, { sent: size(sent) })}</span> : null}
      {error ? <span id={line} role="alert" className="text-caption-1 text-danger-fg">{error}</span> : most ? <span id={line} className="text-caption-1 text-fg-muted">{most.line}</span> : null}
    </span>
  );
}

export function BodyPanel({ client, connId, body, onChange, specTypes, marks = [], detail = null, variables = [], vaults, onProblems, soapAction, onBusy }: { client: MightyClient; connId: string; body: ApiBody | null | undefined; onChange: (body: ApiBody | null) => void; specTypes: readonly string[]; marks?: readonly ApiMark[]; detail?: Pick<ApiEndpointDetail, "operation" | "refs"> | null; variables?: readonly Given[]; /** The vaults of the server, by name. */ vaults?: readonly string[] | undefined; onProblems?: (problems: number) => void; /** The request's SOAPAction header, shown beside an XML body. */ soapAction?: string | undefined; /** As of FilePick. */ onBusy?: (more: 1 | -1) => void }) {
  const { t } = useTranslation("api");
  const kind = kindOf(body);
  const [view, setView] = useState<"text" | "form">("text");
  const [problems, setProblems] = useState<CodeDiagnostic[]>([]);
  const schema = detail && body && kind === "raw" && body.mediaType.includes("json") ? bodySchema(detail, body.mediaType) : null;
  const root = useMemo(() => (schema && detail ? schemaRoot(schema, detail.refs) : null), [schema, detail]);
  const word = useFromWord();
  const about = useRef(word);
  about.current = word;
  const completion = useMemo(() => variableCompletion(variables, (g) => [g.value, about.current(g)].filter(Boolean).join(" · "), vaults), [variables, vaults]);
  // One holds one editor: the text and the query are never on screen together, the query and its variables are.
  const hover = useVariableHover(variables);
  const examples = detail && body ? examplesOf(detail, body.mediaType) : [];
  const fill = (value: unknown) => body && onChange({ ...body, text: textOf(value) });
  const parsed = (() => {
    try {
      return { ok: true as const, value: body && body.text.trim() !== "" ? (JSON.parse(body.text) as unknown) : {} };
    } catch {
      return { ok: false as const };
    }
  })();
  const asForm = view === "form" && schema !== null && detail !== null && fieldKind(schema, detail.refs) === "object" && parsed.ok;
  const pretty = body && kind === "raw" && body.text.trim() !== "" ? (languageOf(body.mediaType) === "xml" ? beautifyXml : beautify)(body.text) : null;
  const kinds: { value: BodyKind; label: string }[] = [
    { value: "none", label: t(($) => $.body.kindNone) },
    { value: "raw", label: t(($) => $.body.kindRaw) },
    { value: "form", label: t(($) => $.body.kindForm) },
    { value: "multipart", label: t(($) => $.body.kindMultipart) },
    { value: "binary", label: t(($) => $.body.kindBinary) },
    { value: "graphql", label: t(($) => $.body.kindGraphql) },
  ];
  const parts = body?.form ?? [];
  const [naming, setNaming] = useState<Group | null>(null);
  const within = ({ at, count }: Group, j: number) => j >= at && j < at + count;
  const setGroup = (g: Group, change: (p: ApiFormField) => ApiFormField) => body && onChange({ ...body, form: parts.map((p, j) => (within(g, j) ? change(p) : p)) });
  /** The rows of `g` replaced: one per file, or one that waits for a file. */
  const setFiles = (g: Group, files: readonly ApiFileRef[]) => {
    const { file: _file, ...row } = parts[g.at]!;
    const next: ApiFormField[] = files.length > 0 ? files.map((file) => ({ ...row, file })) : [{ ...row, file: null }];
    if (body) onChange({ ...body, form: [...parts.slice(0, g.at), ...next, ...parts.slice(g.at + g.count)] });
  };

  return (
    <div className="flex flex-col gap-stack-md">
      <div className="flex flex-wrap items-center gap-inline-md">
        <Select size="small" className="w-field" aria-label={t(($) => $.body.kind)} items={kinds} value={kind} onValueChange={(v) => onChange(bodyOfKind(v as BodyKind, specTypes))}>
          {kinds.map((k) => (
            <SelectItem key={k.value} value={k.value}>
              {k.label}
            </SelectItem>
          ))}
        </Select>
        {body && (kind === "raw" || kind === "binary") ? (
          <>
            <Input size="small" aria-label={t(($) => $.body.mediaType)} className="w-field font-mono" title={body.mediaType} value={body.mediaType} onValueChange={(mediaType) => onChange({ ...body, mediaType })} list="api-media-types" />
            <datalist id="api-media-types">
              {specTypes.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </>
        ) : null}
        {body && kind === "raw" && languageOf(body.mediaType) === "xml" && soapAction ? (
          <span className="min-w-0 truncate text-caption-1 text-fg-muted" title={soapAction}>
            {t(($) => $.wsdl.soapAction, { action: soapAction })}
          </span>
        ) : null}
        {body && kind === "raw" && schema && detail ? (
          <>
          {fieldKind(schema, detail.refs) === "object" ? (
            <ToggleGroup aria-label={t(($) => $.fill.view)} size="small" value={[view]} onValueChange={(v) => v[0] && setView(v[0] as "text" | "form")}>
              <ToggleGroupItem value="text">{t(($) => $.fill.text)}</ToggleGroupItem>
              <ToggleGroupItem value="form">{t(($) => $.fill.form)}</ToggleGroupItem>
            </ToggleGroup>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="small" appearance="subtle" />}>
              <Icon icon={Flash} /> {t(($) => $.fill.menu)} <Icon icon={ChevronDown} size="sm" />
            </DropdownMenuTrigger>
            <DropdownMenuContent aria-label={t(($) => $.fill.menu)}>
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t(($) => $.fill.replaces)}</DropdownMenuLabel>
              </DropdownMenuGroup>
              {examples.length > 0 ? (
                <>
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t(($) => $.fill.examples)}</DropdownMenuLabel>
                    {examples.map((e) => (
                      <DropdownMenuItem key={e.name} onClick={() => fill(e.value)}>
                        {e.name}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <DropdownMenuItem onClick={() => fill(exampleFromSchema(schema, detail.refs, "required"))}>{t(($) => $.fill.required)}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => fill(exampleFromSchema(schema, detail.refs, "all"))}>{t(($) => $.fill.every)}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </>
        ) : null}
        {body && kind === "raw" && !asForm && languageOf(body.mediaType) !== "plaintext" ? (
          <Button size="small" appearance="subtle" disabled={pretty === null || pretty === body.text} onClick={() => pretty !== null && onChange({ ...body, text: pretty })}>
            {t(($) => $.fill.beautify)}
          </Button>
        ) : null}
      </div>
      {body && kind === "raw" && asForm && schema && detail ? <SchemaForm schema={schema} refs={detail.refs} value={parsed.ok ? parsed.value : {}} onChange={fill} /> : null}
      {body && kind === "raw" && view === "form" && schema && !parsed.ok ? <p className="text-body-1 text-warning-fg">{t(($) => $.fill.notJson)}</p> : null}
      {body && kind === "raw" && !asForm ? (
        <CodeEditor
          aria-label={t(($) => $.body.text)}
          language={languageOf(body.mediaType)}
          value={body.text}
          onValueChange={(text) => onChange({ ...body, text })}
          className="min-h-panel-xs"
          completion={completion}
          onEditorReady={hover}
          {...(root ? { jsonSchema: root } : {})}
          onDiagnosticsChange={(d) => (setProblems(d), onProblems?.(d.length))}
        />
      ) : null}
      {body && kind === "raw" && root && body.text.trim() !== "" ? (
        <p className={`flex items-center gap-inline-xs text-caption-1 ${problems.length === 0 ? "text-success-fg" : "text-warning-fg"}`} data-testid="schema-check">
          <Icon icon={problems.length === 0 ? Checkmark : Warning} size="sm" />
          {problems.length === 0 ? t(($) => $.fill.matches) : t(($) => $.fill.problems, { count: problems.length })}
        </p>
      ) : null}
      {body && kind === "form" ? (
        <Rows label={t(($) => $.body.fields)} rows={parts} onChange={(form) => onChange({ ...body, form })} addLabel={t(($) => $.body.addField)} />
      ) : null}
      {body && kind === "multipart" ? (
        <>
          <table className="w-full" aria-label={t(($) => $.body.parts)}>
            <thead>
              <tr className="text-caption-1 text-fg-muted">
                <th className="w-icon-lg" />
                <th className="pe-inline-md text-start font-normal">{t(($) => $.request.colName)}</th>
                <th className="pe-inline-md text-start font-normal">{t(($) => $.body.partKind)}</th>
                <th className="text-start font-normal">{t(($) => $.request.colValue)}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groupsOf(parts, naming ? [naming.at, naming.at + naming.count] : []).map((g, i) => {
                const p = parts[g.at]!;
                const files = parts.slice(g.at, g.at + g.count).flatMap((x) => x.file ?? []);
                return (
                <tr key={i} className="border-b border-border-subtle align-top">
                  <td className="py-stack-xs pe-inline-sm">
                    <span className="flex h-control-sm items-center">
                      <Checkbox checked={!p.off} aria-label={t(($) => $.rows.send, { name: p.name || String(i + 1) })} onCheckedChange={(on) => setGroup(g, ({ off: _off, ...x }) => (on ? x : { ...x, off: true }))} />
                    </span>
                  </td>
                  <td className="py-stack-xs pe-inline-md">
                    <Input size="small" aria-label={t(($) => $.body.partName, { n: i + 1 })} className={`font-mono ${p.off ? "text-fg-muted" : ""}`} value={p.name} onFocus={() => setNaming(g)} onBlur={() => setNaming(null)} onValueChange={(name) => setGroup(g, (x) => ({ ...x, name }))} />
                  </td>
                  <td className="py-stack-xs pe-inline-md">
                    <Select size="small" aria-label={t(($) => $.body.partKindOf, { n: i + 1 })} items={[{ value: "text", label: t(($) => $.body.partText) }, { value: "file", label: files.length > 1 ? t(($) => $.body.partFiles, { count: files.length }) : t(($) => $.body.partFile) }]} value={p.file !== undefined ? "file" : "text"} onValueChange={(v) => body && onChange({ ...body, form: parts.flatMap((q, j) => (!within(g, j) ? [q] : j > g.at ? [] : [{ name: q.name, value: "", ...(v === "file" ? { file: null } : {}), ...(q.off ? { off: true } : {}) }])) })}>
                      <SelectItem value="text">{t(($) => $.body.partText)}</SelectItem>
                      <SelectItem value="file">{t(($) => $.body.partFile)}</SelectItem>
                    </Select>
                  </td>
                  <td className="py-stack-xs pe-inline-md">
                    {p.file !== undefined ? (
                      <FilePick multiple onBusy={onBusy} client={client} connId={connId} files={files} onFiles={(next) => setFiles(g, next)} label={t(($) => $.body.chooseFor, { name: p.name || String(i + 1) })} />
                    ) : (
                      <Input size="small" aria-label={t(($) => $.body.partValue, { n: i + 1 })} className={p.off ? "text-fg-muted" : ""} value={p.value} onValueChange={(value) => setGroup(g, (x) => ({ ...x, value }))} />
                    )}
                  </td>
                  <td className="py-stack-xs">
                    <IconButton size="small" appearance="subtle" aria-label={t(($) => $.body.removePart, { n: i + 1 })} onClick={() => onChange({ ...body, form: parts.filter((_, j) => !within(g, j)) })}>
                      <Icon icon={Delete} />
                    </IconButton>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
          <Button appearance="subtle" className="self-start" onClick={() => onChange({ ...body, form: [...parts, { name: "", value: "" }] })}>
            <Icon icon={Add} /> {t(($) => $.body.addPart)}
          </Button>
        </>
      ) : null}
      {body && kind === "binary" ? <FilePick onBusy={onBusy} client={client} connId={connId} files={body.file ? [body.file] : []} onFiles={([file]) => onChange({ ...body, file: file ?? null })} label={t(($) => $.body.chooseFile)} /> : null}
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
