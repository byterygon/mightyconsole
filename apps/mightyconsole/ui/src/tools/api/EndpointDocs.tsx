// One endpoint read like Swagger UI (DOC-30 §3.16 Docs view; mockup r-docs, t-docs): its summary and
// description as plain text, the parameters, the body's properties and the statuses it answers with.
// Text from the spec is shown as written: links are not active and nothing is rendered (§3.3).
import { useTranslation } from "react-i18next";
import type { ApiEndpointDetail } from "@/gen/api";
import { outlineOf } from "./changes";
import { describeOperation, responsesOf } from "./spec";

export function EndpointDocs({ detail }: { detail: Pick<ApiEndpointDetail, "operation" | "pathParameters" | "refs"> }) {
  const { t } = useTranslation("api");
  const { summary, description } = describeOperation(detail);
  const outline = outlineOf(detail).filter((l) => !l.startsWith("Responses") && !/^ {2}\d{3}\t/.test(l) && !/^ {2}default\t/.test(l));
  const responses = responsesOf(detail);
  return (
    <div className="flex flex-col gap-stack-sm text-body-1" data-testid="endpoint-docs">
      {summary ? <p className="text-body-1-strong">{summary}</p> : null}
      {description ? <p className="whitespace-pre-line text-fg-muted">{description}</p> : null}
      {outline.length > 0 ? (
        <pre className="overflow-auto font-mono text-caption-1" aria-label={t(($) => $.docs.inputs)}>
          {outline.map((l) => l.replace("\t", "  ")).join("\n")}
        </pre>
      ) : null}
      {responses.length > 0 ? (
        <p className="font-mono text-caption-1" aria-label={t(($) => $.docs.responses)}>
          {responses.map((r, n) => (
            <span key={r.status}>
              {n > 0 ? " · " : ""}
              {r.status} {r.description}
              {r.mediaTypes.length > 0 ? ` (${r.mediaTypes.join(", ")})` : ""}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}
