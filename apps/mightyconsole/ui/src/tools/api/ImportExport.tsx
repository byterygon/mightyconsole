// Import and export (DOC-30 §3.13, §3.16; mockup x-import, x-import-done, x-export). Import takes a
// Postman collection (with an environment and globals), an Insomnia export, a Bruno collection (JSON
// export), a HAR, a cURL command or a Mightyconsole export, matches each request to an endpoint by
// method and path, and says what it did, what it dropped and what it moved to secret variables.
// Export gives my requests as a Postman collection and environment, or in the Mightyconsole format,
// never with a secret: a value the detector flags is moved or kept on purpose first.
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectItem } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ApiExportDropped, ApiExportFinding, ApiExportFormat, ApiImportOutput } from "@/gen/api";
import { ArrowExport, ArrowImport, Checkmark, LockClosed } from "@/lib/icons";
import type { Environment } from "./profile";
import { reloadItems } from "./state";

export type ImportFormat = "postman" | "insomnia" | "bruno" | "curl" | "har" | "mightyconsole";
const FORMATS: ImportFormat[] = ["postman", "insomnia", "bruno", "curl", "har", "mightyconsole"];
const text = (f: File) => f.text();

/** Saves bytes as a file (the browser's own download). */
export function saveBytes(name: string, bytes: Uint8Array[], type = "application/json"): void {
  const url = URL.createObjectURL(new Blob(bytes as BlobPart[], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export function ImportDialog({ open, onOpenChange, client, connId, envs, active }: { open: boolean; onOpenChange: (open: boolean) => void; client: MightyClient; connId: string; envs: readonly Environment[]; active: string | undefined }) {
  const { t } = useTranslation("api");
  const [format, setFormat] = useState<ImportFormat>("postman");
  const [file, setFile] = useState<string | null>(null);
  const [envFile, setEnvFile] = useState<string | null>(null);
  const [globals, setGlobals] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [into, setInto] = useState<string>(active ?? envs[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiImportOutput | null>(null);
  const body = format === "curl" ? pasted.trim() : file;
  const [asking, setAsking] = useState(false);
  const [on, setOn] = useState<{ done: number; failed: string[] } | null>(null);
  const reset = () => {
    setOn(null);
    setResult(null);
    setError(null);
    setFile(null);
    setEnvFile(null);
    setGlobals(null);
    setPasted("");
  };
  const run = async () => {
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      const out =
        format === "postman"
          ? await client.api.requests.importPostman({ connId, collection: body, environment: envFile, globals, into: into || null })
          : await client.api.requests.import({ connId, file: body, into: into || null });
      setResult(out);
      await reloadItems(client, connId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  /** Turns the imported scripts on, one request after another; one that fails stays off and is named. */
  const turnOn = async (from: ApiImportOutput) => {
    setBusy(true);
    const failed: string[] = [];
    for (const { id, name } of from.scripts) {
      try {
        const { request } = await client.api.requests.get({ connId, id });
        const { basis: _b, createdAt: _c, updatedAt: _u, etag, ...draft } = request;
        if (draft.scripts) await client.api.requests.save({ connId, request: { ...draft, scripts: { ...draft.scripts, on: true } }, etag });
      } catch {
        failed.push(name);
      }
    }
    await reloadItems(client, connId).catch(() => undefined);
    setOn({ done: from.scripts.length - failed.length, failed });
    setAsking(false);
    setBusy(false);
  };
  const names: Record<ImportFormat, [string, string]> = {
    postman: [t(($) => $.import.postman), t(($) => $.import.postmanLine)],
    insomnia: [t(($) => $.import.insomnia), t(($) => $.import.insomniaLine)],
    bruno: [t(($) => $.import.bruno), t(($) => $.import.brunoLine)],
    curl: [t(($) => $.import.curl), t(($) => $.import.curlLine)],
    har: [t(($) => $.import.har), t(($) => $.import.harLine)],
    mightyconsole: [t(($) => $.import.mightyconsole), t(($) => $.import.mightyconsoleLine)],
  };
  return (
    <Dialog size="lg" open={open} onOpenChange={(o) => !busy && (onOpenChange(o), !o && reset())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{result ? t(($) => $.import.done) : t(($) => $.import.title)}</DialogTitle>
          {result ? null : <DialogDescription>{t(($) => $.import.line)}</DialogDescription>}
        </DialogHeader>
        <DialogBody>
          {result ? (
            <>
              {on ? (
                <Alert intent={on.failed.length > 0 ? "warning" : "success"} data-testid="scripts-on">
                  <AlertTitle>{t(($) => $.import.scriptsOn, { count: on.done })}</AlertTitle>
                  {on.failed.length > 0 ? <AlertDescription>{t(($) => $.import.scriptsNotOn, { names: on.failed.join(", ") })}</AlertDescription> : null}
                </Alert>
              ) : null}
              <ImportResult out={result} />
              <AlertDialog open={asking} onOpenChange={(o) => !busy && setAsking(o)}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t(($) => $.import.turnOnTitle, { count: result.scripts.length })}</AlertDialogTitle>
                    <AlertDialogDescription>{t(($) => $.scripts.offLine)}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <ul className="max-h-panel-xs overflow-auto text-body-1" tabIndex={0} aria-label={t(($) => $.import.scripts)}>
                    {result.scripts.map((s) => (
                      <li key={s.id} className="truncate" title={s.name}>
                        {s.name}
                      </li>
                    ))}
                  </ul>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>{t(($) => $.auth.cancel)}</AlertDialogCancel>
                    <Button appearance="primary" loading={busy} onClick={() => void turnOn(result)}>
                      {t(($) => $.scripts.turnOn)}
                    </Button>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : (
            <>
              <RadioGroup aria-label={t(($) => $.import.format)} value={format} onValueChange={(v) => (setFormat(v as ImportFormat), reset())} className="grid grid-cols-2 gap-stack-sm">
                {FORMATS.map((f) => (
                  <label key={f} className="flex items-start gap-inline-sm">
                    <RadioGroupItem value={f} />
                    <span className="flex flex-col">
                      <span className="text-body-1-strong">{names[f][0]}</span>
                      <span className="text-caption-1 text-fg-muted">{names[f][1]}</span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
              {format === "curl" ? (
                <Field>
                  <FieldLabel>{t(($) => $.import.curlLabel)}</FieldLabel>
                  <Textarea rows={4} className="font-mono" value={pasted} onValueChange={setPasted} />
                </Field>
              ) : (
                <>
                  <Field>
                    <FieldLabel>{format === "postman" ? t(($) => $.import.collection) : t(($) => $.import.file)}</FieldLabel>
                    <FileInput variant="dropzone" accept=".json,.har,.yaml,.yml,application/json" onFilesChange={(f) => void (f[0] ? text(f[0]).then(setFile) : setFile(null))} />
                  </Field>
                  {format === "postman" ? (
                    <div className="grid grid-cols-2 gap-inline-md">
                      <Field>
                        <FieldLabel>{t(($) => $.import.environment)}</FieldLabel>
                        <FileInput size="small" accept=".json,application/json" onFilesChange={(f) => void (f[0] ? text(f[0]).then(setEnvFile) : setEnvFile(null))} />
                      </Field>
                      <Field>
                        <FieldLabel>{t(($) => $.import.globals)}</FieldLabel>
                        <FileInput size="small" accept=".json,application/json" onFilesChange={(f) => void (f[0] ? text(f[0]).then(setGlobals) : setGlobals(null))} />
                      </Field>
                    </div>
                  ) : null}
                </>
              )}
              <Field>
                <FieldLabel>{t(($) => $.import.into)}</FieldLabel>
                <Select items={envs.map((e) => ({ value: e.id, label: e.name }))} value={into} onValueChange={(v) => setInto(String(v))} aria-label={t(($) => $.import.into)}>
                  {envs.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.name}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <p className="text-caption-1 text-fg-muted">{t(($) => $.import.matching)}</p>
              {error ? (
                <p role="alert" className="text-body-1 text-danger-fg" data-testid="import-error">
                  {error}
                </p>
              ) : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {result ? (
            <>
              {result.scripts.length > 0 && !on ? (
                <Button appearance="secondary" onClick={() => setAsking(true)}>
                  {t(($) => $.import.turnOn)}
                </Button>
              ) : null}
              <Button appearance="primary" onClick={() => (onOpenChange(false), reset())}>
                {t(($) => $.import.close)}
              </Button>
            </>
          ) : (
            <>
              <Button appearance="subtle" disabled={busy} onClick={() => onOpenChange(false)}>
                {t(($) => $.auth.cancel)}
              </Button>
              <Button appearance="primary" disabled={!body} loading={busy} onClick={() => void run()}>
                <Icon icon={ArrowImport} /> {t(($) => $.import.submit)}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What an import did, dropped and moved (mockup x-import-done). */
export function ImportResult({ out }: { out: ApiImportOutput }) {
  const { t } = useTranslation("api");
  const dropped = out.dropped;
  const droppedParts: (string | null)[] = [
    dropped.scripts > 0 ? t(($) => $.import.droppedScripts, { count: dropped.scripts }) : null,
    dropped.tests > 0 ? t(($) => $.import.droppedTests, { count: dropped.tests }) : null,
    dropped.auth > 0 ? t(($) => $.import.droppedAuth, { count: dropped.auth }) : null,
    dropped.files > 0 ? t(($) => $.import.droppedFiles, { count: dropped.files }) : null,
    dropped.entries > 0 ? t(($) => $.import.droppedEntries, { count: dropped.entries }) : null,
  ];
  const droppedList = droppedParts.filter((x): x is string => x !== null);
  const row = (label: string, value: ReactNode) => (
    <div className="flex gap-inline-md">
      <dt className="w-field shrink-0 text-fg-muted">{label}</dt>
      <dd className="min-w-0 flex-1">{value}</dd>
    </div>
  );
  return (
    <div className="flex flex-col gap-stack-md" data-testid="import-result">
      <Alert intent="success" icon={<Icon icon={Checkmark} />}>
        <AlertTitle>{t(($) => $.import.imported, { count: out.requests })}</AlertTitle>
        <AlertDescription>{t(($) => $.import.matched, { matched: out.matched, notIn: out.notInSpec })}</AlertDescription>
      </Alert>
      <dl className="flex flex-col gap-stack-xs rounded-md bg-neutral-subtle p-inset-md text-body-1">
        {out.folders > 0 ? row(t(($) => $.import.folders), t(($) => $.import.foldersLine, { count: out.folders })) : null}
        {out.variables + out.secretVariables > 0 ? row(t(($) => $.import.variables), t(($) => $.import.variablesLine, { count: out.variables, env: out.environment ?? "", secret: out.secretVariables })) : null}
        {out.keptMine > 0 ? row(t(($) => $.import.kept), t(($) => $.import.keptLine, { count: out.keptMine })) : null}
        {out.scripts.length > 0
          ? row(
              t(($) => $.import.scripts),
              <>
                <p>{t(($) => $.import.scriptsLine, { count: out.scripts.length })}</p>
                {out.scripts.some((s) => s.uses.length > 0) ? (
                  <ul>
                    {out.scripts.filter((s) => s.uses.length > 0).map((s) => (
                      <li key={s.id}>{t(($) => $.import.unsupported, { name: s.name, uses: s.uses.join(", ") })}</li>
                    ))}
                  </ul>
                ) : null}
              </>,
            )
          : null}
        {droppedList.length > 0 ? row(t(($) => $.import.dropped), droppedList.join(", ")) : null}
        {out.findings.length > 0
          ? row(
              t(($) => $.import.secrets),
              <ul>
                {out.findings.map((f) => (
                  <li key={`${f.id}${f.place}`}>{f.variable ? t(($) => $.import.moved, { place: f.place, name: f.name, variable: `{{${f.variable}}}` }) : t(($) => $.import.stays, { place: f.place, name: f.name })}</li>
                ))}
              </ul>,
            )
          : null}
        {out.secretsToSet.length > 0 ? row(t(($) => $.import.toSet), t(($) => $.import.toSetLine, { names: out.secretsToSet.join(", ") })) : null}
        {out.skipped > 0 ? row(t(($) => $.import.skipped), t(($) => $.import.skippedLine, { count: out.skipped })) : null}
        {out.problems.length > 0 ? row(t(($) => $.import.problems), <ul>{out.problems.map((p, n) => <li key={n}>{p}</li>)}</ul>) : null}
      </dl>
    </div>
  );
}

export function ExportDialog({ onClose, client, connId, name, active }: { onClose: () => void; client: MightyClient; connId: string; name: string; active: string | undefined }) {
  const { t } = useTranslation("api");
  const [format, setFormat] = useState<ApiExportFormat>("postman");
  const [samples, setSamples] = useState(false);
  const [findings, setFindings] = useState<ApiExportFinding[]>([]);
  const [kept, setKept] = useState<string[]>([]);
  const [dropped, setDropped] = useState<ApiExportDropped[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open_ = findings.filter((f) => !kept.includes(f.key));
  const why = (w: ApiExportFinding["why"]) => {
    switch (w) {
      case "secretHeader":
        return t(($) => $.finding.secretHeader);
      case "credential":
        return t(($) => $.finding.credential);
      case "jwt":
        return t(($) => $.finding.jwt);
      case "keyPrefix":
        return t(($) => $.finding.keyPrefix);
      case "random":
        return t(($) => $.finding.random);
    }
  };
  const droppedLine = (what: ApiExportDropped["what"]) => {
    switch (what) {
      case "grpc":
        return t(($) => $.exportDialog.dropped.grpc);
      case "initPayload":
        return t(($) => $.exportDialog.dropped.initPayload);
      case "websocket":
        return t(($) => $.exportDialog.dropped.websocket);
    }
  };
  const run = async (keep: string[]) => {
    setBusy(true);
    setError(null);
    try {
      const out = await client.api.requests.export({ connId, format, samples, environment: active ?? null, kept: keep.length > 0 ? keep : null });
      setFindings(out.findings);
      setDropped(out.dropped);
      if (out.findings.length > 0 && out.files.length === 0) return;
      for (const f of out.files) {
        const parts = [fromBase64(f.base64)];
        // The rest of a big file is read 1 MiB at a time, while it is kept (5 minutes).
        for (let offset = parts[0]!.length; f.responseId && offset < f.total; ) {
          const part = await client.api.response.read({ connId, responseId: f.responseId, offset });
          const bytes = fromBase64(part.base64);
          parts.push(bytes);
          offset += bytes.length;
          if (part.end || bytes.length === 0) break;
        }
        saveBytes(f.name, parts);
      }
      // What the file does not hold is read before the dialog goes.
      if (out.dropped.length === 0) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.exportDialog.title)}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <RadioGroup aria-label={t(($) => $.import.format)} value={format} onValueChange={(v) => (setFormat(v as ApiExportFormat), setFindings([]), setKept([]), setDropped([]))} className="gap-stack-sm">
            <label className="flex items-start gap-inline-sm">
              <RadioGroupItem value="postman" />
              <span className="flex flex-col">
                <span className="text-body-1-strong">{t(($) => $.exportDialog.postman)}</span>
                <span className="text-caption-1 text-fg-muted">{t(($) => $.exportDialog.postmanLine)}</span>
              </span>
            </label>
            <label className="flex items-start gap-inline-sm">
              <RadioGroupItem value="mightyconsole" />
              <span className="flex flex-col">
                <span className="text-body-1-strong">{t(($) => $.import.mightyconsole)}</span>
                <span className="text-caption-1 text-fg-muted">{t(($) => $.exportDialog.mightyconsoleLine)}</span>
              </span>
            </label>
          </RadioGroup>
          <label className="flex items-center gap-inline-sm text-body-1">
            <Checkbox checked={samples} onCheckedChange={(v) => setSamples(v === true)} />
            {t(($) => $.exportDialog.samples, { name })}
          </label>
          <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
            <Icon icon={LockClosed} size="sm" /> {t(($) => $.exportDialog.never)}
          </p>
          {open_.length > 0 ? (
            <Alert intent="danger" data-testid="export-findings">
              <AlertTitle>{t(($) => $.exportDialog.findingsTitle, { count: open_.length })}</AlertTitle>
              <AlertDescription>
                <ul className="flex flex-col gap-stack-xs">
                  {open_.map((f) => (
                    <li key={f.key} className="flex flex-wrap items-center gap-inline-md">
                      <span>{t(($) => $.publish.finding, { place: f.name, why: why(f.why) })}</span>
                      <Button size="small" appearance="subtle" onClick={() => setKept([...kept, f.key])}>
                        {t(($) => $.publish.keep)}
                      </Button>
                    </li>
                  ))}
                </ul>
                <span className="block pt-stack-xs">{t(($) => $.exportDialog.findingsLine)}</span>
              </AlertDescription>
            </Alert>
          ) : null}
          {dropped.length > 0 ? (
            <Alert intent="warning" data-testid="export-dropped">
              <AlertTitle>{t(($) => $.exportDialog.droppedTitle)}</AlertTitle>
              <AlertDescription>
                {[...new Set(dropped.map((d) => d.what))].map((what) => (
                  <div key={what}>
                    <p>{droppedLine(what)}</p>
                    <ul className="list-disc ps-inset-lg">
                      {dropped.filter((d) => d.what === what).map((d) => (
                        <li key={d.id} className="wrap-anywhere">
                          {d.name}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <p role="alert" className="text-body-1 text-danger-fg">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button appearance="subtle" disabled={busy} onClick={onClose}>
            {dropped.length > 0 && findings.length === 0 ? t(($) => $.import.close) : t(($) => $.auth.cancel)}
          </Button>
          <Button appearance="primary" loading={busy} disabled={open_.length > 0} onClick={() => void run(kept)}>
            <Icon icon={ArrowExport} /> {t(($) => $.exportDialog.submit)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
