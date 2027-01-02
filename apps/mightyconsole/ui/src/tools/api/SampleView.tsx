// A request of someone else's, read-only (DOC-30 §3.6, mockup sm-list, sm-linked): a sample as
// published. It holds no secret: secret variables show as their names and the publisher's
// credentials are not part of it. Copy to my requests makes one of my own.
import { useTranslation } from "react-i18next";
import { CodeEditor } from "@/components/ui/code-editor";
import type { ApiFit, ApiItem } from "@/gen/api";
import { badgeOf } from "./method";
import { Method } from "./tree";
import { valueText } from "./variables";

const languageOf = (mediaType: string) => (mediaType.includes("json") ? "json" : mediaType.includes("xml") ? "xml" : "plaintext");

export function SampleView({ request, fit, version }: { request: ApiItem; fit?: ApiFit | undefined; version?: number | undefined }) {
  const { t } = useTranslation("api");
  const body = request.body;
  const text = body ? (body.graphql ? body.graphql.query : body.text) : "";
  const list = (label: string, rows: { name: string; value: string; note?: string }[]) =>
    rows.length === 0 ? null : (
      <section className="flex flex-col gap-stack-xs" aria-label={label}>
        <h4 className="text-caption-1-strong text-fg-muted">{label}</h4>
        <table className="w-full">
          <tbody>
            {rows.map((r, n) => (
              <tr key={`${r.name}${n}`} className="border-b border-border-subtle">
                <td className="py-stack-xs pe-inline-md font-mono text-body-1">{r.name}</td>
                <td className="py-stack-xs pe-inline-md font-mono text-body-1 break-all">{r.value}</td>
                {r.note ? <td className="py-stack-xs text-caption-1 text-fg-muted">{r.note}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  return (
    <div className="flex flex-col gap-stack-md" data-testid="sample-view">
      <p className="flex items-center gap-inline-sm font-mono text-body-1">
        {badgeOf(request) ? <Method method={badgeOf(request)!} /> : null} {request.path}
      </p>
      {list(t(($) => $.sample.params), request.params.map((p) => ({ name: p.name, value: p.value, note: p.off ? `${p.in} · ${t(($) => $.rows.off)}` : p.in })))}
      {list(t(($) => $.sample.headers), request.headers.map((h) => ({ name: h.name, value: h.value, ...(h.off ? { note: t(($) => $.rows.off) } : {}) })))}
      {list(t(($) => $.websocket.subprotocols), (request.websocket?.subprotocols ?? []).map((name) => ({ name, value: "" })))}
      {list(t(($) => $.websocket.saved), (request.websocket?.messages ?? []).map((m) => ({ name: m.name, value: m.file ? m.file.fileName : m.text, ...(m.group ? { note: m.group } : {}) })))}
      {body && text !== "" ? <CodeEditor aria-label={t(($) => $.body.text)} readOnly language={languageOf(body.mediaType)} value={text} onValueChange={() => undefined} className="min-h-panel-xs" /> : null}
      {list(t(($) => $.sample.variables), Object.entries(request.variables).map(([name, value]) => ({ name, value: valueText(value) })))}
      {fit ? <p className="text-caption-1 text-fg-muted">{fit.marks.length > 0 ? t(($) => $.sample.marks, { count: fit.marks.length, version: version ?? 0 }) : t(($) => $.sample.matches)}</p> : null}
    </div>
  );
}
