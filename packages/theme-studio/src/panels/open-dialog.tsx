// "Open a theme": a file, or a pasted link or text. A link is read by the engine's `decodeState`;
// everything else by its `importTheme`, the function `by-tokens import` calls: a theme file,
// Byterygon CSS variables, Byterygon DTCG JSON, or a stock shadcn/ui globals.css. With Advanced on the
// dialog also shows what was read, the notes and the theme file it becomes (`text`, the bytes the
// command prints).
import { type Diagnostic, IMPORT_FORMATS, IMPORT_FORMAT_LABELS, type ImportFormat, type ImportResult, decodeState, importTheme } from "@byterygon/design-tokens";
import { Alert, AlertDescription, AlertTitle } from "@/components/alert/alert";
import { Button } from "@/components/button/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/field/field";
import { FileInput } from "@/components/file-input/file-input";
import { Icon } from "@/components/icon/icon";
import { Input } from "@/components/input/input";
import { JsonViewer } from "@/components/json-viewer/json-viewer";
import { Select, SelectItem } from "@/components/select/select";
import { Textarea } from "@/components/textarea/textarea";
import { ErrorCircle } from "@/lib/icons";
import { useState } from "react";
import type { ThemeDoc } from "../state/theme-edit.ts";
import { type View, viewOf } from "../state/view.ts";

type Format = "auto" | ImportFormat;
const FORMAT_LABELS: Record<Format, string> = { auto: "Detect", ...IMPORT_FORMAT_LABELS };

/** What the dialog reads from a text that is no link: exactly `importTheme`'s result. */
export const studioImport = (text: string, format: Format, name: string): ImportResult => importTheme(text, { ...(format === "auto" ? {} : { format }), ...(name.trim() ? { name } : {}) });

export interface Opened {
  readonly theme: ThemeDoc;
  readonly view: View;
  readonly notes: readonly Diagnostic[];
}

/** The theme of a link or of a file's text; undefined when there is none in it. */
export async function readTheme(text: string, format: Format = "auto", name = ""): Promise<Opened | undefined> {
  try {
    if (/[#&]by=\d/.test(text) && format === "auto") {
      const { ok, state, diagnostics } = await decodeState(text.trim());
      if (!ok || !state) return undefined;
      const own = viewOf(state.theme);
      return { theme: state.theme, view: { mode: state.mode ?? own.mode, density: state.density ?? own.density }, notes: diagnostics };
    }
    const result = studioImport(text, format, name);
    if (!result.ok || !result.theme) return undefined;
    const theme = result.theme as ThemeDoc;
    return { theme, view: viewOf(theme), notes: result.diagnostics };
  } catch {
    return undefined;
  }
}

export interface OpenDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly advanced: boolean;
  readonly onOpened: (opened: Opened) => void;
}

export function OpenDialog({ open, onOpenChange, ...rest }: OpenDialogProps) {
  return (
    <Dialog size="lg" open={open} onOpenChange={onOpenChange}>
      <DialogContent>{open ? <OpenForm {...rest} onClose={() => onOpenChange(false)} /> : null}</DialogContent>
    </Dialog>
  );
}

function OpenForm({ advanced, onOpened, onClose }: Pick<OpenDialogProps, "advanced" | "onOpened"> & { onClose: () => void }) {
  const [text, setText] = useState("");
  const [file, setFile] = useState("");
  const [format, setFormat] = useState<Format>("auto");
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<ImportResult>();
  const source = text.trim() || file;
  const isLink = /[#&]by=\d/.test(source);

  const take = async () => {
    if (!source) return setError("Choose a file or paste a link");
    const opened = await readTheme(source, format, name);
    if (!opened) return setError("Unable to read a theme from this text. Check that the whole link or file was copied.");
    onOpened(opened);
    onClose();
  };
  const changed = () => {
    setError(undefined);
    setResult(undefined);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Open a theme</DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-stack-lg overflow-y-auto">
        <Field className="w-full">
          <FieldLabel>File</FieldLabel>
          <FileInput
            accept=".css,.json,text/css,application/json"
            onFilesChange={(files: File[]) => {
              changed();
              if (!files[0]) return setFile("");
              void files[0].text().then(setFile);
            }}
          />
          <FieldDescription>A theme file, or a CSS file with colours</FieldDescription>
        </Field>
        <Field invalid={error !== undefined} className="w-full">
          <FieldLabel>Or paste a link or the text of a file</FieldLabel>
          <Textarea
            className="font-mono"
            rows={5}
            spellCheck={false}
            value={text}
            onValueChange={(value: string) => {
              setText(value);
              changed();
            }}
          />
          {error ? (
            <span role="alert" className="flex items-center gap-inline-xs text-caption-1 text-danger-fg">
              <Icon icon={ErrorCircle} filled />
              {error}
            </span>
          ) : null}
        </Field>
        {advanced ? (
          <>
            <div className="flex items-end gap-inline-md">
              <Field className="min-w-0 flex-1">
                <FieldLabel>Format</FieldLabel>
                <Select<Format> value={format} items={FORMAT_LABELS} onValueChange={(next) => (changed(), setFormat(next ?? "auto"))}>
                  {(["auto", ...IMPORT_FORMATS] as const).map((id) => (
                    <SelectItem key={id} value={id}>
                      {FORMAT_LABELS[id]}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              <Field className="min-w-0 flex-1">
                <FieldLabel>Theme name</FieldLabel>
                <Input className="font-mono" placeholder="from the source" value={name} onValueChange={(value: string) => (changed(), setName(value))} />
              </Field>
              <Button appearance="secondary" disabled={!source || isLink} onClick={() => setResult(studioImport(source, format, name))}>
                Read
              </Button>
            </div>
            <code className="font-mono text-caption-1 wrap-anywhere text-fg-muted">
              by-tokens import {"<file>"}
              {format === "auto" ? "" : ` --format ${format}`}
              {name.trim() ? ` --name ${name.trim()}` : ""}
            </code>
            {result ? <ReadResult result={result} /> : null}
          </>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button appearance="secondary" />}>Cancel</DialogClose>
        <Button appearance="primary" onClick={() => void take()}>
          Open theme
        </Button>
      </DialogFooter>
    </>
  );
}

function ReadResult({ result }: { result: ImportResult }) {
  if (!result.ok) {
    return (
      <Alert intent="danger">
        <AlertTitle>Nothing could be read</AlertTitle>
        <AlertDescription>{result.diagnostics.map((d) => `${d.message}. ${d.fix?.summary ?? ""}`).join(" ")}</AlertDescription>
      </Alert>
    );
  }
  return (
    <section aria-label="What was read" className="flex flex-col gap-stack-sm">
      <p className="text-body-1 text-fg" aria-live="polite">
        Read as {IMPORT_FORMAT_LABELS[result.format!]}
        {result.format === "theme" ? "" : `, ${result.mapped} values`}
      </p>
      {result.diagnostics.length > 0 ? (
        <Alert intent="warning">
          <AlertTitle>
            {result.diagnostics.length} {result.diagnostics.length === 1 ? "note" : "notes"}
          </AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-stack-xs ps-inset-md">
              {result.diagnostics.map((d, index) => (
                <li key={index}>{d.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <JsonViewer aria-label="Theme file" className="max-h-panel-xs" defaultMode="text" text={result.text!} />
    </section>
  );
}
