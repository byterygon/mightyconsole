// The body of a response (mockup s-format, s-html): shown in the format found or the one the person
// chooses, with Copy and Save on every one. HTML and images have a Preview, off until it is chosen
// and not remembered (security, DOC-30 OQ 92).
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { HexView } from "@/components/ui/hex-view";
import { Icon } from "@/components/ui/icon";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleButton } from "@/components/ui/toggle-button";
import type { ApiHeaderValue, ApiResponseBody } from "@/gen/api";
import { cn } from "@/lib/cn";
import { ArrowDownload, Copy, Eye } from "@/lib/icons";
import { ValueExplorer } from "@/messaging/ValueExplorer";
import type { ValueQuery } from "@/messaging/query";
import { download } from "../db/download";
import { FORMATS, type Format, formatOf, imageTypeOf, isJson, languageOf, textAs } from "./formats";
import { previewDocument } from "./preview";
import { fileNameOf, header, readBody } from "./send";
import { UseValue } from "./UseValue";
import { type AnswerError, errorsOf, pathText } from "./graphql-operation";
import { faultOf } from "./xml";

/** Errors of a GraphQL answer listed above it; the rest are in the body. */
const MAX_ERRORS = 5;

const NAMES: Record<Exclude<Format, "raw">, string> = { json: "JSON", xml: "XML", html: "HTML", yaml: "YAML", javascript: "JavaScript", markdown: "Markdown", hex: "Hex", base64: "Base64" };

export interface BodySource {
  headers: ApiHeaderValue[];
  body: ApiResponseBody;
  url: string;
  environment: string;
}

export function BodyView({ out, client, connId, query, about, fits = false, onError }: { out: BodySource; client: MightyClient; connId: string; query: ValueQuery; /** More about it, on the row of the format. */ about?: ReactNode; /** Its place has a height of its own: the value takes what is left, however low. */ fits?: boolean; /** The answer is GraphQL's: its errors come first, each with a way to its field. */ onError?: ((at: AnswerError) => void) | undefined }) {
  const { t } = useTranslation("api");
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Format | null>(null);
  const [preview, setPreview] = useState(false);
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const fault = useMemo(() => (bytes && formatOf(out.headers, bytes) === "xml" ? faultOf(bytes) : null), [bytes, out]);
  const errors = useMemo(() => (bytes && onError ? errorsOf(new TextDecoder().decode(bytes)) : []), [bytes, onError !== undefined]);
  useEffect(() => {
    const controller = new AbortController();
    setBytes(null);
    setError(null);
    setChosen(null);
    setPreview(false);
    setCopied(null);
    readBody(client, connId, out.body, controller.signal)
      .then((read) => !controller.signal.aborted && setBytes(read))
      .catch((e: unknown) => !controller.signal.aborted && setError(e instanceof Error ? e.message : String(e)));
    return () => controller.abort();
  }, [client, connId, out]);
  if (error)
    return (
      <Alert intent="danger">
        <AlertTitle>{t(($) => $.response.readFailed)}</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  if (!bytes) return <span className="text-body-1 text-fg-muted">{t(($) => $.response.reading)}</span>;
  if (bytes.length === 0) return <p className="text-body-1 text-fg-muted">{t(($) => $.response.emptyBody)}</p>;

  const found = formatOf(out.headers, bytes);
  const format = chosen ?? found;
  const image = imageTypeOf(out.headers);
  const canPreview = image !== null || format === "html";
  const shown = preview && canPreview;
  const label = t(($) => $.response.body);
  const nameOf = (f: Format) => (f === "raw" ? t(($) => $.response.raw) : NAMES[f]);
  const item = (f: Format) => (
    <span className="flex items-center gap-inline-md">
      {nameOf(f)}
      {f === found ? <span className="text-caption-1 text-fg-muted">{t(($) => $.response.found)}</span> : null}
    </span>
  );
  const copy = () =>
    navigator.clipboard.writeText(textAs(format, bytes)).then(
      () => setCopied("done"),
      () => setCopied("failed"),
    );
  return (
    <>
      {fault ? (
        <Alert intent="danger" data-testid="soap-fault">
          <AlertTitle className="wrap-anywhere">{fault.code ? t(($) => $.wsdl.fault, { code: fault.code }) : t(($) => $.wsdl.faultNoCode)}</AlertTitle>
          <AlertDescription className="line-clamp-6 wrap-anywhere">{fault.text}</AlertDescription>
        </Alert>
      ) : null}
      {errors.length > 0 && onError ? (
        <Alert intent="danger" data-testid="graphql-errors">
          <AlertTitle>{t(($) => $.graphql.errors, { count: errors.length })}</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-stack-xs">
              {errors.slice(0, MAX_ERRORS).map((e, n) => (
                <li key={n} className="flex flex-wrap items-center gap-inline-md">
                  <span className="line-clamp-3 min-w-0 wrap-anywhere">
                    {e.path.length > 0 ? <span className="font-mono">{pathText(e.path)}</span> : null}
                    {e.path.length > 0 ? " · " : null}
                    {e.message}
                  </span>
                  {e.path.length > 0 || e.line !== undefined ? (
                    <Button size="small" appearance="secondary" onClick={() => onError(e)}>
                      {t(($) => $.graphql.show)}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            {errors.length > MAX_ERRORS ? t(($) => $.graphql.moreErrors, { count: errors.length - MAX_ERRORS }) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-inline-sm">
        <Select
          size="small"
          aria-label={t(($) => $.response.format)}
          className="w-auto"
          items={FORMATS.map((f) => ({ value: f, label: nameOf(f) }))}
          value={format}
          onValueChange={(f) => {
            setChosen(f as Format);
            setPreview(false);
            setCopied(null);
          }}
        >
          {FORMATS.map((f) => (
            <SelectItem key={f} value={f}>
              {item(f)}
            </SelectItem>
          ))}
        </Select>
        {canPreview ? (
          <ToggleButton size="small" pressed={preview} onPressedChange={setPreview}>
            <Icon icon={Eye} /> {t(($) => $.response.preview)}
          </ToggleButton>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-caption-1 text-fg-muted">{about}</span>
        <span role="status" className={`text-caption-1 ${copied === "failed" ? "text-danger-fg" : "text-fg-muted"}`}>
          {copied === "done" ? t(($) => $.response.copied) : copied === "failed" ? t(($) => $.response.copyFailed) : null}
        </span>
        <Button size="small" appearance="subtle" onClick={() => void copy()}>
          <Icon icon={Copy} /> {t(($) => $.response.copy)}
        </Button>
        <Button size="small" appearance="subtle" onClick={() => download([bytes as BlobPart], fileNameOf(out.url, out.headers), header(out.headers, "content-type") || "application/octet-stream")}>
          <Icon icon={ArrowDownload} /> {t(($) => $.response.save)}
        </Button>
      </div>
      {shown ? (
        image ? (
          <ImagePreview bytes={bytes} type={image} />
        ) : (
          <>
            <iframe sandbox="" srcDoc={previewDocument(textAs("html", bytes))} title={t(($) => $.response.previewOf)} className="min-h-panel-sm w-full flex-1 rounded-md border border-border-subtle" />
            <p className="text-caption-1 text-fg-muted">{t(($) => $.response.previewLine)}</p>
          </>
        )
      ) : format === "json" && isJson(bytes) ? (
        <ValueExplorer text={textAs("json", bytes)} label={label} query={query} modeKey="api.response.body" className={cn(fits ? "min-h-0" : "min-h-panel-xs", "flex-1")} valueActions={(active) => <UseValue active={active} client={client} connId={connId} env={out.environment} />} />
      ) : format === "hex" ? (
        <HexView bytes={bytes} aria-label={label} className={cn(fits ? "min-h-0" : "min-h-panel-sm", "flex-1")} />
      ) : (
        <CodeEditor aria-label={label} value={textAs(format, bytes)} language={languageOf(format)} readOnly className={cn(fits ? "min-h-0" : "min-h-panel-sm", "flex-1")} />
      )}
    </>
  );
}

/** An image from a blob: in an `img` an SVG runs no script and fetches nothing. */
function ImagePreview({ bytes, type }: { bytes: Uint8Array; type: string }) {
  const { t } = useTranslation("api");
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const made = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    setUrl(made);
    setBroken(false);
    return () => URL.revokeObjectURL(made);
  }, [bytes, type]);
  if (broken) return <p className="text-body-1 text-fg-muted">{t(($) => $.response.imageBroken)}</p>;
  return url ? <img src={url} alt={t(($) => $.response.previewOf)} onError={() => setBroken(true)} className="max-w-full self-start rounded-md border border-border-subtle" /> : null;
}
