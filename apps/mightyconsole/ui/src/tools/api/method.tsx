// Apart from the tree, which opens dialogs that show methods too.
const METHOD_TEXT: Record<string, string> = { GET: "text-success-fg", POST: "text-info-fg", PUT: "text-warning-fg", PATCH: "text-warning-fg", DELETE: "text-danger-fg" };

/** An HTTP method in its colour, in the row's icon place. */
export function Method({ method }: { method: string }) {
  return <span className={`min-w-control-sm shrink-0 font-mono text-caption-1-strong ${METHOD_TEXT[method] ?? "text-fg-muted"}`}>{method}</span>;
}
