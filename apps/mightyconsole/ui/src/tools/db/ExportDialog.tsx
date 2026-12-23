// Export (DOC-33 §4, §7, OQ 7, 13, 20; mockup x-form, x-running, x-cap, x-notread, x-done), moved
// from DBee's dialog to the web path only: `db.export` runs the statement again on the server and
// streams the encoded file (CSV, TSV, JSON Lines, Parquet, Arrow IPC); the browser saves it as a download, at most
// 256 MiB (the server stops there). Only a statement the server classifies Read is exported: for
// any other the dialog says why and offers Close.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type Services, liveTimeout } from "@/app/client";
import { describeError } from "@/app/messages";
import { ErrorReference } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock } from "@/components/ui/code-block";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Progress } from "@/components/ui/progress";
import { Select, SelectItem } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { Fold, HintLabel } from "@/app/form-parts";
import type { DbExportSummary, ExportFormat, LineEnding, SqlRisk } from "@/gen/api";
import * as api from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ArrowDownload } from "@/lib/icons";
import { download } from "./download";
import type { DescribedError } from "../types";
import { queryErrorOf } from "./run";

/** The largest download (the server's `MAX_EXPORT_BYTES`), stated in the dialog. */
export const MAX_EXPORT_MIB = 256;

const FORMATS = ["csv", "tsv", "jsonl", "parquet", "arrow"] as const;
const NAMES: Record<ExportFormat, string> = { csv: "CSV", tsv: "TSV", jsonl: "JSON Lines", parquet: "Parquet", arrow: "Arrow IPC" };
const EXT: Record<ExportFormat, string> = { csv: "csv", tsv: "tsv", jsonl: "jsonl", parquet: "parquet", arrow: "arrow" };
const MIME: Record<ExportFormat, string> = { csv: "text/csv", tsv: "text/tab-separated-values", jsonl: "application/x-ndjson", parquet: "application/vnd.apache.parquet", arrow: "application/vnd.apache.arrow.file" };

export interface ExportDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  services: Services;
  connId: string | null;
  sql: string;
  /** The server's classification of the statement, `null` while unknown. */
  classified: { risk: SqlRisk; kind: string } | null;
  /** Opens the tab's session if it has none. */
  ensureSession(): Promise<string>;
}

type Phase = { kind: "form" } | { kind: "running"; bytes: number } | { kind: "cap" } | { kind: "error"; title: string; described: DescribedError };

export function ExportDialog({ open, onOpenChange, services, connId, sql, classified, ensureSession }: ExportDialogProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const toast = useToast();
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [header, setHeader] = useState(true);
  const [delimiter, setDelimiter] = useState(",");
  const [quote, setQuote] = useState('"');
  const [nullText, setNullText] = useState("");
  const [lineEnding, setLineEnding] = useState<LineEnding>("lf");
  const [maxRows, setMaxRows] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [cancel, setCancel] = useState<(() => void) | null>(null);
  const notRead = classified !== null && classified.risk !== "Read";

  const start = async () => {
    if (!connId) return;
    setPhase({ kind: "running", bytes: 0 });
    try {
      const sessionId = await ensureSession();
      const call = services.client.db.export({ connId, sessionId, sql, format, options: { header, delimiter, quote, nullText, lineEnding }, maxRows }, liveTimeout(api.procedures.db.export));
      setCancel(() => () => call.cancel());
      const parts: Uint8Array[] = [];
      let bytes = 0;
      for await (const chunk of call.chunks()) {
        parts.push(chunk);
        bytes += chunk.byteLength;
        setPhase({ kind: "running", bytes });
      }
      const summary: DbExportSummary = await call.result;
      const name = `result.${EXT[format]}`;
      download(parts as BlobPart[], name, MIME[format]);
      toast.add({ title: t(($) => $.export.done, { count: summary.rows, n: f.count(summary.rows), file: name }), type: "success" });
      setPhase({ kind: "form" });
      onOpenChange(false);
    } catch (e) {
      const q = queryErrorOf(e);
      if (q?.kind === "TooLarge") setPhase({ kind: "cap" });
      else {
        const described = describeError(e);
        if (q?.kind === "Cancelled" || described.code === "Cancelled") setPhase({ kind: "form" });
        else setPhase({ kind: "error", title: q && "message" in q ? q.message : described.title, described });
      }
    } finally {
      setCancel(null);
    }
  };

  const running = phase.kind === "running";
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          cancel?.();
          setPhase({ kind: "form" });
        }
        onOpenChange(o);
      }}
      size="md"
    >
      <DialogContent data-testid="db-export">
        <DialogHeader>
          <DialogTitle>{t(($) => $.export.title)}</DialogTitle>
          {notRead ? null : <DialogDescription>{t(($) => $.export.lead, { mib: MAX_EXPORT_MIB })}</DialogDescription>}
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          {notRead ? (
            <>
              <span>
                <Badge variant={classified.risk === "Destructive" ? "danger" : "warning"} appearance="tint">
                  {classified.risk === "Destructive" ? t(($) => $.risk.destructive) : t(($) => $.risk.write)}
                </Badge>{" "}
                <span className="font-mono">{classified.kind}</span>
              </span>
              <CodeBlock code={sql} language="sql" appearance="inset" wrap className="max-h-panel-xs" />
              <Alert intent="info" data-testid="db-export-not-read">
                <AlertTitle>{t(($) => $.export.notReadTitle)}</AlertTitle>
                <AlertDescription>{t(($) => $.export.notReadLine)}</AlertDescription>
              </Alert>
            </>
          ) : running ? (
            <Progress value={null} label={t(($) => $.export.running, { mib: f.number(phase.bytes / (1024 * 1024), { maximumFractionDigits: 1 }), max: MAX_EXPORT_MIB })} />
          ) : (
            <>
              <CodeBlock code={sql} language="sql" appearance="inset" wrap className="max-h-panel-xs" />
              {phase.kind === "cap" ? (
                <Alert intent="danger">
                  <AlertTitle>{t(($) => $.export.capTitle, { mib: MAX_EXPORT_MIB })}</AlertTitle>
                  <AlertDescription>{t(($) => $.export.capLine)}</AlertDescription>
                </Alert>
              ) : phase.kind === "error" ? (
                <Alert intent="danger">
                  <AlertTitle>{t(($) => $.export.failed)}</AlertTitle>
                  <AlertDescription>
                    {phase.title}
                    <ErrorReference error={phase.described} />
                  </AlertDescription>
                </Alert>
              ) : null}
              <Field>
                <FieldLabel>{t(($) => $.export.format)}</FieldLabel>
                <Select aria-label={t(($) => $.export.format)} items={NAMES} value={format} onValueChange={(v) => v && setFormat(v as ExportFormat)} className="w-field">
                  {FORMATS.map((x) => (
                    <SelectItem key={x} value={x}>
                      {NAMES[x]}
                    </SelectItem>
                  ))}
                </Select>
                {format === "parquet" ? <FieldDescription>{t(($) => $.export.parquetHint)}</FieldDescription> : format === "arrow" ? <FieldDescription>{t(($) => $.export.arrowHint)}</FieldDescription> : null}
              </Field>
              <Field>
                <HintLabel hint={t(($) => $.export.rowLimitHint, { mib: MAX_EXPORT_MIB })}>{t(($) => $.export.rowLimit)}</HintLabel>
                <NumberInput aria-label={t(($) => $.export.rowLimit)} value={maxRows} onValueChange={setMaxRows} min={1} placeholder={t(($) => $.form.none)} className="w-field" autoFocus={phase.kind === "cap"} />
              </Field>
              {format === "csv" || format === "tsv" ? (
                <Fold title={t(($) => $.export.options)} value={t(($) => $.export.optionsSummary, { header: header ? t(($) => $.export.withHeader) : t(($) => $.export.noHeader), delimiter: format === "csv" ? delimiter : "\\t", ending: lineEnding.toUpperCase() })}>
                  <Field>
                    <FieldLabel className="flex items-center gap-inline-sm">
                      <Checkbox checked={header} onCheckedChange={(v) => setHeader(v === true)} /> {t(($) => $.export.header)}
                    </FieldLabel>
                  </Field>
                  {format === "csv" ? (
                    <div className="grid grid-cols-2 gap-inline-md">
                      <Field>
                        <FieldLabel>{t(($) => $.export.delimiter)}</FieldLabel>
                        <Input value={delimiter} onValueChange={setDelimiter} maxLength={1} className="font-mono" />
                      </Field>
                      <Field>
                        <FieldLabel>{t(($) => $.export.quote)}</FieldLabel>
                        <Input value={quote} onValueChange={setQuote} maxLength={1} className="font-mono" />
                      </Field>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-2 gap-inline-md">
                    <Field>
                      <HintLabel hint={t(($) => $.export.nullTextHint)}>{t(($) => $.export.nullText)}</HintLabel>
                      <Input value={nullText} onValueChange={setNullText} className="font-mono" />
                    </Field>
                    <Field>
                      <FieldLabel>{t(($) => $.export.lineEnding)}</FieldLabel>
                      <Select aria-label={t(($) => $.export.lineEnding)} items={{ lf: "LF", crlf: "CRLF" }} value={lineEnding} onValueChange={(v) => v && setLineEnding(v as LineEnding)}>
                        <SelectItem value="lf">LF</SelectItem>
                        <SelectItem value="crlf">CRLF</SelectItem>
                      </Select>
                    </Field>
                  </div>
                </Fold>
              ) : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {notRead ? (
            <DialogClose render={<Button appearance="secondary" />}>{t(($) => $.export.close)}</DialogClose>
          ) : running ? (
            <Button appearance="secondary" onClick={() => cancel?.()}>
              {t(($) => $.export.cancel)}
            </Button>
          ) : (
            <>
              <DialogClose render={<Button appearance="secondary" />}>{t(($) => $.export.cancel)}</DialogClose>
              <Button appearance="primary" disabled={!connId} onClick={() => void start()}>
                <Icon icon={ArrowDownload} /> {t(($) => $.export.button)}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
