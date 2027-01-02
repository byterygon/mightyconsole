// This request's sends (DOC-30 §3.16, OQ 23; mockup s-history, s-compare): each opens as it was
// written, with its kept response, and two kept responses compare side by side.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeEditor } from "@/components/ui/code-editor";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { RelativeTime } from "@/components/ui/relative-time";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiHistoryDetail, ApiHistoryEntry, ApiItemDraft } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ArrowLeft, Open } from "@/lib/icons";
import type { DescribedError } from "../types";
import { type LiveFeed, useLiveState } from "./live";
import { useWent } from "./LiveParts";
import { formatOf, languageOf, textAs } from "./formats";
import { bytesOf, toneOf } from "./send";
import { setHistoryBodies, useApiState } from "./state";

const TONE_TEXT = { success: "text-success-fg", info: "text-info-fg", warning: "text-warning-fg", danger: "text-danger-fg" } as const;

/** Whether a send was this request's: sent from it, or, never saved, to the same endpoint or the same method and path. */
export function isSendOf(e: ApiHistoryEntry, draft: Pick<ApiItemDraft, "id" | "endpoint" | "method" | "path">): boolean {
  if (draft.id && e.request) return e.request === draft.id;
  // The server names an endpoint for a send outside the spec too, so that one goes by its path.
  if (draft.endpoint) return e.endpoint === draft.endpoint;
  const path = e.url.replace(/^[a-z]+:\/\/[^/?#]*/i, "").split(/[?#]/)[0]!;
  return e.method === draft.method && path.endsWith(draft.path || "/");
}

export function RequestHistory({ client, connId, draft, sent, live, envNameOf, onOpen, note }: {
  client: MightyClient;
  connId: string;
  draft: ApiItemDraft;
  /** Changes when something was sent: the list is read again. */
  sent: unknown;
  /** The connection it opened: how it went is in the list soon after it is over. */
  live?: LiveFeed | undefined;
  envNameOf(id: string): string;
  onOpen(entry: ApiHistoryEntry): void;
  note(e: unknown): DescribedError;
}) {
  const { t } = useTranslation("api");
  const went = useWent();
  const fmt = useFormat();
  const prefs = useApiState(connId).prefs;
  const [entries, setEntries] = useState<ApiHistoryEntry[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [comparing, setComparing] = useState<[ApiHistoryDetail, ApiHistoryDetail] | null>(null);
  const over = useLiveState(live) === "over";
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!over) return;
    const timer = setTimeout(() => setAgain((n) => n + 1), 1000);
    return () => clearTimeout(timer);
  }, [over]);
  useEffect(() => {
    let gone = false;
    client.api.history
      .list({ connId })
      .then((list) => !gone && (setEntries(list.entries), setError(null)))
      .catch((e: unknown) => !gone && setError(note(e)));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- note only words an error
  }, [client, connId, sent, again]);

  if (comparing) return <Compare older={comparing[0]} newer={comparing[1]} onBack={() => setComparing(null)} />;
  const shown = (entries ?? []).filter((e) => isSendOf(e, draft));
  const two = shown.filter((e) => e.hasResponse && picked.includes(e.id));
  const compare = async () => {
    try {
      // The list is newest first.
      const [newer, older] = await Promise.all(two.map((e) => client.api.history.get({ connId, id: e.id })));
      setComparing([older!, newer!]);
      setError(null);
    } catch (e) {
      setError(note(e));
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-inline-md">
        <Button size="small" appearance="secondary" disabled={two.length !== 2} onClick={() => void compare()}>
          {t(($) => $.history.compare)}
        </Button>
        <span className="text-caption-1 text-fg-muted">{t(($) => $.history.compareLine)}</span>
        <span className="flex-1" />
        <label className="flex items-center gap-inline-sm text-body-1">
          <Switch checked={prefs?.historyBodies === true} disabled={!prefs} onCheckedChange={(on) => void setHistoryBodies(client, connId, on).catch((e: unknown) => setError(note(e)))} />
          {t(($) => $.history.keepBodies)}
        </label>
      </div>
      {error ? (
        <Alert intent="danger">
          <AlertTitle>{error.title}</AlertTitle>
        </Alert>
      ) : null}
      {!entries ? (
        error ? null : <p className="text-body-1 text-fg-muted">{t(($) => $.history.loading)}</p>
      ) : shown.length === 0 ? (
        <p className="text-body-1 text-fg-muted">{t(($) => $.history.emptyRequest)}</p>
      ) : (
        <Table aria-label={t(($) => $.history.table)}>
          <TableHeader>
            <TableRow>
              <TableHead>
                <span className="sr-only">{t(($) => $.history.compare)}</span>
              </TableHead>
              <TableHead>{t(($) => $.history.when)}</TableHead>
              <TableHead>{t(($) => $.history.status)}</TableHead>
              <TableHead>{t(($) => $.history.environment)}</TableHead>
              <TableHead className="text-end">{t(($) => $.history.time)}</TableHead>
              <TableHead>{t(($) => $.response.region)}</TableHead>
              <TableHead>
                <span className="sr-only">{t(($) => $.history.actions)}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((e) => {
              const what = `${e.status} ${e.reason}`;
              return (
                <TableRow key={e.id}>
                  <TableCell>
                    <Checkbox checked={e.hasResponse && picked.includes(e.id)} disabled={!e.hasResponse} aria-label={t(($) => $.history.pick, { what })} onCheckedChange={(on) => setPicked(on ? [...picked, e.id].slice(-2) : picked.filter((id) => id !== e.id))} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <RelativeTime date={e.at} />
                  </TableCell>
                  <TableCell className={TONE_TEXT[toneOf(e.status)]}>{what}</TableCell>
                  <TableCell>{envNameOf(e.environment)}</TableCell>
                  <TableCell className="text-end font-mono whitespace-nowrap">{e.live ? fmt.duration(e.live.durationMs) : `${Math.round(e.totalMs)} ms`}</TableCell>
                  <TableCell wrap={!!e.live} className={`text-fg-muted ${e.live ? "min-w-field" : ""}`}>{e.live ? went(e.live, e.status) : e.hasResponse ? t(($) => $.history.kept) : t(($) => $.history.notKept)}</TableCell>
                  <TableCell className="text-end">
                    <IconButton size="small" appearance="subtle" aria-label={t(($) => $.history.open, { what })} onClick={() => onOpen(e)}>
                      <Icon icon={Open} />
                    </IconButton>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </>
  );
}

function Compare({ older, newer, onBack }: { older: ApiHistoryDetail; newer: ApiHistoryDetail; onBack(): void }) {
  const { t } = useTranslation("api");
  const [count, setCount] = useState<number | null>(null);
  const sides = [older, newer].map((d) => {
    const bytes = bytesOf(d.bodyBase64 ?? "");
    return { bytes, format: formatOf(d.responseHeaders, bytes) };
  });
  const [a, b] = sides as [(typeof sides)[number], (typeof sides)[number]];
  const missing = older.bodyBase64 === undefined || newer.bodyBase64 === undefined;
  const head = (d: ApiHistoryDetail) => (
    <span className="min-w-0 flex-1 truncate text-caption-1 text-fg-muted">
      <RelativeTime date={d.entry.at} /> {`· ${d.entry.status} ${d.entry.reason} · ${Math.round(d.entry.totalMs)} ms`}
    </span>
  );
  return (
    <>
      <div className="flex items-center gap-inline-md">
        <Button size="small" appearance="subtle" onClick={onBack}>
          <Icon icon={ArrowLeft} /> {t(($) => $.history.back)}
        </Button>
        {count !== null && !missing ? (
          <span role="status" className="text-body-1 text-fg-muted">
            {count === 0 ? t(($) => $.history.same) : t(($) => $.history.differences, { count })}
          </span>
        ) : null}
      </div>
      {missing ? (
        <p className="text-body-1 text-fg-muted">{t(($) => $.history.tooLarge)}</p>
      ) : (
        <>
          <div className="flex gap-inline-md">
            {head(older)}
            {head(newer)}
          </div>
          <CodeEditor
            aria-label={t(($) => $.history.compared)}
            className="min-h-panel-sm flex-1"
            language={languageOf(b.format)}
            readOnly
            value={textAs(b.format, b.bytes)}
            diff={{ original: textAs(a.format, a.bytes) }}
            onEditorReady={(editor, monaco) => {
              const diff = monaco.editor.getDiffEditors().find((d) => d.getModifiedEditor() === editor);
              // Disposed with its editor.
              diff?.onDidUpdateDiff(() => setCount(diff.getLineChanges()?.length ?? null));
            }}
          />
        </>
      )}
    </>
  );
}
