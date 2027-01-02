import type { ApiRequestProtocol } from "@/gen/api";

// Apart from the tree, which opens dialogs that show methods too.
const METHOD_TEXT: Record<string, string> = { GET: "text-success-fg", POST: "text-info-fg", PUT: "text-warning-fg", PATCH: "text-warning-fg", DELETE: "text-danger-fg" };

/** What stands for a request where its method does: a WebSocket and GraphQL have a word of their own. */
export const badgeOf = ({ protocol, method }: { protocol?: ApiRequestProtocol | null | undefined; method?: string | null | undefined }): string | null | undefined => (protocol === "websocket" ? "WS" : protocol === "graphql" ? "GQL" : method);

/** An HTTP method in its colour, in the row's icon place. */
export function Method({ method }: { method: string }) {
  return <span className={`min-w-control-sm shrink-0 font-mono text-caption-1-strong ${METHOD_TEXT[method] ?? "text-fg-muted"}`}>{method}</span>;
}
