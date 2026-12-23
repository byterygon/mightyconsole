// `nats.kv { bucket }` (§6.3 "Key-Value", §6.4; mockup frame nats-kv): the bucket's header with
// Refresh, Edit bucket, Put key and a ⋯ menu (Delete bucket), then two views.
// - Keys: the key list with a filter (up to 10,000 keys, then "Narrow with a filter"), revision,
//   operation, update and a preview; deleted keys struck through when "Show deleted" is on. The
//   selected key's pane: Entry (the value through the codecs) and History (every revision kept;
//   pick one to compare with the latest and "Put revision n back", sent with the latest revision
//   expected so a concurrent change fails as Conflict: DOC-21 Open question 45 (o)); Put a new
//   value, Delete key (a delete marker) and Purge key (its history goes).
// - Watch: the messaging core's MessageViewer live over the bucket or a key pattern, with the
//   history first when asked.
// The mockup draws Watch beside the key; a message list needs the width, so it is a view of its
// own here (DOC-21 Open question 48).
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type SortTab, columnWidths, useTableSort } from "@/app/table-prefs";
import { JsonView } from "@/app/json-view";
import { CodeBlock } from "@/components/ui/code-block";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableVirtualBody } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { liveTimeout, useServices, type MightyClient } from "@/app/client";
import { CopyButton, NoticeContext, Page, PageBar, PageHeader, gutterTable } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { useStore } from "@/app/store";
import { linkTo, useTabView, viewOf } from "@/app/tab-view";
import * as api from "@/gen/api";
import { CodecMenu } from "@/messaging/schemas/CodecMenu";
import { FilterBar } from "@/messaging/FilterBar";
import { MessageViewer, RunButton } from "@/messaging/MessageViewer";
import { useLiveTail } from "@/messaging/useLiveTail";
import { Add, ArrowClockwise, ArrowCounterclockwise, Delete, Edit, Key, MoreHorizontal } from "@/lib/icons";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError, LiveState, TabProps } from "../types";
import { ConfirmDialog, useAction } from "./JetStreamDialogs";
import { KvPutSheet } from "./KvPutSheet";
import { BucketSheet } from "./KvBuckets";
import { diffLines } from "@/lib/diff";
import { formatCount, formatDuration, formatSize } from "./format";
import { Ago, FirstUse, Gone, NothingFound, isMissing, useReloadWhenShown } from "./parts";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { validatePattern } from "./profile";
import { reloadStreams } from "./tree-data";
import { type ViewDecoding, bucketPlace, useViewDecoding } from "./SchemasTab";
import { Gated, deniedItem, useGateFor } from "@/app/access-ui";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The bucket's views, the last word of its URL (DOC-21 §3.7). */
export const KV_VIEWS = ["keys", "watch"] as const;

export function kvTitle(params: Record<string, unknown>): string {
  return text(params["bucket"]) || i18n.t(($) => $.term.keyValue, { ns: "nats" });
}

/** The entry's value: JSON that parses in the JSON view (Text first, as a value is read), anything else as plain text. */
function KvValue({ record, deleted }: { record: api.MessageRecord; deleted: boolean }) {
  const { t } = useTranslation("nats");
  const text = record.payloadText;
  const json = useMemo(() => {
    if (deleted || record.payloadCodec !== "json" || text === undefined) return false;
    try {
      JSON.parse(text);
      return true;
    } catch {
      return false;
    }
  }, [deleted, record.payloadCodec, text]);
  return json ? (
    <JsonView modeKey="nats.kv.value" defaultMode="text" text={text!} aria-label={t(($) => $.field.value)} className="max-h-panel-sm" />
  ) : (
    <CodeBlock aria-label={t(($) => $.field.value)} code={valueText(record)} language="text" copyable wrap className="max-h-panel-sm" />
  );
}

/** A record's value as text: pretty JSON, other text, or what it is when it is not text. */
export function valueText(r: Pick<api.MessageRecord, "payloadText" | "payloadCodec" | "payloadSize" | "operation">): string {
  if (r.operation === "delete") return i18n.t(($) => $.kv.deletedValue, { ns: "nats" });
  if (r.operation === "purge") return i18n.t(($) => $.kv.purgedValue, { ns: "nats" });
  if (r.payloadText === undefined) return i18n.t(($) => $.kv.notText, { ns: "nats", size: formatSize(r.payloadSize) });
  if (r.payloadCodec === "json") {
    try {
      return JSON.stringify(JSON.parse(r.payloadText), null, 2);
    } catch {
      return r.payloadText;
    }
  }
  return r.payloadText;
}

/** Whether a time (microseconds since the epoch) has passed. */
const isPast = (us: number) => us / 1000 <= Date.now();

const revisionOf = (r: api.MessageRecord) => Number(r.sequence ?? 0);

type Dialog = { kind: "delete" | "purge" } | { kind: "back"; record: api.MessageRecord; latest: number } | { kind: "deleteBucket" } | null;

function KeyPane({ bucket, keyName, expiresUs, profile, connId, client, note, onChanged, onPutNew }: { bucket: string; keyName: string; expiresUs?: number | undefined; profile: ProfileRecord; connId: string; client: MightyClient; note(e: unknown): DescribedError; onChanged(): void; onPutNew(revision: number | undefined): void }) {
  const { t } = useTranslation("nats");
  const deleteKeyGate = useGateFor("nats.kv.delete", t(($) => $.refusal.deleteKey), profile);
  const purgeKeyGate = useGateFor("nats.kv.purge", t(($) => $.refusal.purgeKey), profile);
  const notify = useContext(NoticeContext);
  const [section, setSection] = useState<"entry" | "history">("entry");
  const [history, setHistory] = useState<api.MessageRecord[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [from, setFrom] = useState<number | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const action = useAction(note);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const mine = ++generation.current;
    setError(null);
    try {
      const h = await client.nats.kv.history({ connId, bucket, key: keyName });
      if (mine !== generation.current) return;
      setHistory(h);
      setFrom((f) => (f !== null && h.some((r) => revisionOf(r) === f) ? f : h.length > 1 ? revisionOf(h[h.length - 2]!) : null));
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    }
  }, [client, connId, bucket, keyName, note]);
  useEffect(() => {
    setHistory(null);
    setFrom(null);
    void load();
  }, [load]);
  const latest = history?.[history.length - 1];
  const base = history?.find((r) => revisionOf(r) === from);
  // `t` changes with the language, which re-words a deleted or binary value.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const diff = useMemo(() => (base && latest ? diffLines(valueText(base), valueText(latest)) : []), [base, latest, t]);
  const deleted = latest?.operation === "delete" || latest?.operation === "purge";
  return (
    <aside aria-label={t(($) => $.kv.keyPane, { key: keyName })} className="flex w-panel-md shrink-0 flex-col gap-stack-sm overflow-auto border-s border-border-subtle px-inset-lg py-inset-md">
      <div className="flex items-center gap-inline-sm">
        <h3 className="min-w-0 truncate font-mono text-body-1-strong text-fg" title={keyName}>{keyName}</h3>
        <CopyButton value={keyName} what={t(($) => $.copy.key)} />
      </div>
      {latest ? (
        <p className="text-caption-1 text-fg-muted">
          <Trans t={t} i18nKey={($) => $.kv.latest} values={{ revision: String(revisionOf(latest)), operation: latest.operation ?? "put", codec: latest.payloadCodec }} components={{ ago: <Ago us={latest.timestampUs} /> }} />
          {expiresUs !== undefined ? (
            <>
              {" · "}
              {isPast(expiresUs) ? t(($) => $.time.expired) : <Trans t={t} i18nKey={($) => $.kv.goes} components={{ when: <Ago future us={expiresUs} /> }} />}
            </>
          ) : null}
        </p>
      ) : null}
      {error ? <ErrorState error={error} onRetry={() => void load()} /> : null}
      {!history && !error ? <LoadingRows label={t(($) => $.kv.loadingKey)} /> : null}
      {history && latest ? (
        <Tabs value={section} onValueChange={(v) => setSection(v as "entry" | "history")} className="flex min-h-0 flex-col">
          <TabsList aria-label={t(($) => $.kv.keyViews)}>
            <TabsTrigger value="entry">{t(($) => $.term.entryTitle)}</TabsTrigger>
            <TabsTrigger value="history" count={history.length} countLabel={[t(($) => $.term.revisionNoun, { count: 1 }), t(($) => $.term.revisionNoun, { count: 2 })]}>
              {t(($) => $.field.history)}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="entry" className="flex flex-col gap-stack-sm pt-stack-sm">
            {latest.decodeError ? <p className="text-caption-1 text-warning-fg">{latest.decodeError}</p> : null}
            <KvValue record={latest} deleted={deleted} />
          </TabsContent>
          <TabsContent value="history" className="flex flex-col gap-stack-sm pt-stack-sm">
            <Table aria-label={t(($) => $.kv.revisions)} size="small" {...columnWidths("nats.revisions")}>
              <TableHeader>
                <TableRow>
                  <TableHead align="end">{t(($) => $.term.rev)}</TableHead>
                  <TableHead>{t(($) => $.kv.when)}</TableHead>
                  <TableHead>{t(($) => $.field.value)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...history].reverse().map((r) => {
                  const rev = revisionOf(r);
                  const isLatest = r === latest;
                  return (
                    <TableRow key={rev} selected={rev === from || isLatest}>
                      <TableCell align="end" className="tabular-nums">
                        {isLatest ? (
                          rev
                        ) : (
                          <Button size="small" appearance="subtle" aria-pressed={rev === from} aria-label={t(($) => $.kv.compare, { revision: String(rev) })} onClick={() => setFrom(rev)}>
                            {rev}
                          </Button>
                        )}
                      </TableCell>
                      <TableCell><Ago us={r.timestampUs} /></TableCell>
                      <TableCell className="max-w-panel-xs truncate font-mono text-fg-muted">{r.operation === "put" || r.operation === undefined ? (r.payloadText ?? `(${formatSize(r.payloadSize)})`) : `(${r.operation})`}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {base && base !== latest ? (
              <section aria-label={t(($) => $.kv.diffLabel, { from: String(revisionOf(base)), to: String(revisionOf(latest)) })} className="flex flex-col gap-stack-xs">
                <h4 className="text-body-1-strong text-fg">
                  {revisionOf(base)} → {revisionOf(latest)}
                </h4>
                <pre className="overflow-auto rounded-md border border-border-subtle bg-layer font-mono text-code" data-slot="diff">
                  {diff.map((l, i) => (
                    <div key={i} data-kind={l.kind} className={cn("px-inset-xs", l.kind === "removed" && "bg-danger-subtle text-danger-fg", l.kind === "added" && "bg-success-subtle text-success-fg")}>
                      {l.kind === "removed" ? "- " : l.kind === "added" ? "+ " : "  "}
                      {l.text}
                    </div>
                  ))}
                </pre>
                <div className="flex flex-wrap gap-inline-sm">
                  <Button appearance="secondary" size="small" onClick={() => setDialog({ kind: "back", record: base, latest: revisionOf(latest) })} disabled={base.operation !== undefined && base.operation !== "put"}>
                    <Icon icon={ArrowCounterclockwise} /> {t(($) => $.kv.putBack, { revision: String(revisionOf(base)) })}
                  </Button>
                </div>
              </section>
            ) : history.length === 1 ? (
              <p className="text-body-1 text-fg-muted">{t(($) => $.kv.oneRevision)}</p>
            ) : null}
          </TabsContent>
        </Tabs>
      ) : null}
      {history ? (
        <div className="flex flex-wrap gap-inline-sm border-t border-border-subtle pt-stack-sm">
          <Button appearance="secondary" size="small" onClick={() => onPutNew(latest ? revisionOf(latest) : undefined)}>
            <Icon icon={Edit} /> {t(($) => $.kv.putNewValue)}
          </Button>
          <Gated refusal={deleteKeyGate}>
            <Button size="small" appearance="subtle" onClick={() => setDialog({ kind: "delete" })} disabled={deleted}>
              <Icon icon={Delete} /> {t(($) => $.kv.deleteKeyAction)}
            </Button>
          </Gated>
          <Gated refusal={purgeKeyGate}>
            <Button size="small" appearance="subtle" onClick={() => setDialog({ kind: "purge" })}>
              <Icon icon={Delete} /> {t(($) => $.kv.purgeKeyAction)}
            </Button>
          </Gated>
        </div>
      ) : null}
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(o) => !o && (setDialog(null), action.clear())}
        title={t(($) => $.kv.deleteTitle, { name: keyName, bucket, profile: profile.name })}
        description={t(($) => $.kv.deleteDescription)}
        confirm={t(($) => $.kv.deleteConfirm)}
        disabled={false}
        busy={action.busy}
        error={action.error}
        onConfirm={() =>
          void action.run(
            async () => {
              await client.nats.kv.delete({ connId, bucket, key: keyName });
              notify({ title: t(($) => $.toast.deleted, { name: keyName }), type: "success" });
            },
            () => {
              setDialog(null);
              void load();
              onChanged();
            },
          )
        }
      />
      <ConfirmDialog
        open={dialog?.kind === "purge"}
        onOpenChange={(o) => !o && (setDialog(null), action.clear())}
        title={t(($) => $.kv.purgeTitle, { name: keyName, bucket, profile: profile.name })}
        description={t(($) => $.kv.purgeDescription)}
        confirm={t(($) => $.kv.purgeConfirm)}
        disabled={false}
        busy={action.busy}
        error={action.error}
        onConfirm={() =>
          void action.run(
            async () => {
              await client.nats.kv.purge({ connId, bucket, key: keyName });
              notify({ title: t(($) => $.kv.purged, { name: keyName }), type: "success" });
            },
            () => {
              setDialog(null);
              void load();
              onChanged();
            },
          )
        }
      />
      {dialog?.kind === "back" ? (
        <ConfirmDialog
          open
          danger={false}
          onOpenChange={(o) => !o && (setDialog(null), action.clear())}
          title={t(($) => $.kv.backTitle, { revision: String(revisionOf(dialog.record)), key: keyName })}
          description={t(($) => $.kv.backDescription, { latest: String(dialog.latest) })}
          confirm={t(($) => $.kv.backConfirm, { revision: String(revisionOf(dialog.record)) })}
          disabled={false}
          busy={action.busy}
          error={action.error}
          onConfirm={() =>
            void action.run(
              async () => {
                const out = await client.nats.kv.put({ connId, bucket, key: keyName, payload: { codec: "base64", text: dialog.record.payloadRaw }, expectRevision: dialog.latest });
                notify({ title: t(($) => $.kv.backDone, { revision: String(revisionOf(dialog.record)), as: String(out.revision) }), type: "success" });
              },
              () => {
                setDialog(null);
                void load();
                onChanged();
              },
            )
          }
        />
      ) : null}
    </aside>
  );
}

/** Rows past which the list renders only the rows in view: a bucket lists up to 10,000 keys. */
const VIRTUAL_FROM = 200;

function KeysView({ bucket, ttl, stored, profile, connId, client, note, refreshKey, onPut, onFirstUse, place }: { place: SortTab; /** Whether the bucket holds nothing yet: the empty state then has the only Put key. */ onFirstUse(first: boolean): void; bucket: string; ttl: boolean; /** The bucket holds entries, if only delete markers. */ stored: boolean; profile: ProfileRecord; connId: string; client: MightyClient; note(e: unknown): DescribedError; refreshKey: number; onPut(key?: string, revision?: number): void }) {
  const { t } = useTranslation("nats");
  const [filter, setFilter] = useState("");
  const [showDeleted, setShowDeleted] = useState(false);
  const [keys, setKeys] = useState<api.NatsKvKeysOutput | null>(null);
  // What `keys` was asked for: the fields may already hold something else.
  const [listed, setListed] = useState("");
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const generation = useRef(0);
  const sort = useTableSort<api.NatsKvKeysOutput["keys"][number]>(place, "keys", {
    key: (k) => k.key,
    revision: (k) => k.revision,
    op: (k) => k.operation,
    updated: (k) => k.createdUs,
    expires: (k) => k.expiresUs,
    value: (k) => k.preview,
  });
  const filterProblem = filter.trim() === "" ? null : validatePattern(filter.trim());
  const load = useCallback(async () => {
    if (filterProblem) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const out = await client.nats.kv.keys({ connId, bucket, filter: filter.trim() || null, includeDeleted: showDeleted });
      if (mine !== generation.current) return;
      setKeys(out);
      setListed(filter.trim());
      setSelected((s) => s ?? out.keys.find((k) => k.operation === "put")?.key ?? null);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, bucket, filter, showDeleted, filterProblem, note]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load, refreshKey, version]);
  const rows = useMemo(() => sort.rows(keys?.keys ?? []), [keys, sort.order]); // eslint-disable-line react-hooks/exhaustive-deps
  const virtual = rows.length > VIRTUAL_FROM;
  // Only the rows in view size the columns: without a width of its own Key would jump when a longer key scrolls in.
  const longest = useMemo(() => (virtual ? rows.reduce((n, k) => Math.max(n, k.key.length), 0) : 0), [rows, virtual]);
  const keyWidth = !virtual ? "" : longest > 26 ? "min-w-panel-sm" : "min-w-panel-xs";
  const none = keys !== null && keys.keys.length === 0 && !error;
  const firstUse = none && listed === "" && filter.trim() === "";
  // No filter over nothing: only while deleted keys may be there does the bar stay with its switch.
  const bare = (firstUse && !stored && !showDeleted) || (error !== null && keys === null);
  useEffect(() => {
    onFirstUse(firstUse);
    return () => onFirstUse(false);
  }, [firstUse, onFirstUse]);
  const row = (k: (typeof rows)[number]) => (
    <TableRow key={k.key} selected={k.key === selected}>
      <TableCell>
        <button type="button" onClick={() => setSelected(k.key)} title={k.key} className={cn("max-w-full cursor-pointer truncate rounded-sm text-start font-mono text-fg-link hover:underline", focusRing, k.operation !== "put" && "text-fg-muted line-through")}>
          {k.key}
        </button>
      </TableCell>
      <TableCell align="end" className="tabular-nums">
        {k.revision}
      </TableCell>
      <TableCell>
        <Badge appearance="tint" variant={k.operation === "put" ? "neutral" : "danger"}>
          {k.operation}
        </Badge>
      </TableCell>
      <TableCell>
        <Ago many us={k.createdUs} />
      </TableCell>
      {ttl ? <TableCell>{k.expiresUs !== undefined && isPast(k.expiresUs) ? t(($) => $.time.expired) : <Ago many future us={k.expiresUs} />}</TableCell> : null}
      <TableCell className="max-w-panel-sm truncate font-mono text-fg-muted">{k.preview ?? (k.operation === "put" ? `(${formatSize(k.size)})` : "")}</TableCell>
    </TableRow>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {bare ? null : (
        <PageBar aria-label={t(($) => $.kv.keysFilter)}>
          <SearchInput aria-label={t(($) => $.kv.filterKeys)} value={filter} onValueChange={setFilter} placeholder={t(($) => $.kv.filterPlaceholder)} className="max-w-panel-md flex-1 font-mono" />
          {filterProblem ? <span className="text-caption-1 text-danger-fg">{filterProblem}</span> : null}
          <label className="flex items-center gap-inline-sm text-body-1 text-fg">
            <Switch checked={showDeleted} onCheckedChange={setShowDeleted} /> {t(($) => $.kv.showDeleted)}
          </label>
          {loading ? <span className="text-caption-1 text-fg-muted">{t(($) => $.value.loading)}</span> : null}
        </PageBar>
      )}
      {error ? (
        <div className="px-inset-lg py-inset-sm">
          <ErrorState error={error} onRetry={() => void load()} />
        </div>
      ) : null}
      {keys?.truncated ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.kv.truncated, { n: formatCount(keys.keys.length) })}{sort.active ? ` ${t(($) => $.table.sortedLoadedOnly, { ns: "common" })}` : ""}</p> : null}
      <div className={cn("flex min-h-0 flex-1", !bare && "mt-stack-sm border-t border-border-subtle")}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {keys === null && !error ? <LoadingRows label={t(($) => $.kv.loadingKeys)} /> : null}
          {none ? (
            listed ? (
              <NothingFound title={t(($) => $.kv.noMatch, { filter: listed })} onClear={() => setFilter("")} />
            ) : (
              <FirstUse icon={Key} title={t(($) => $.kv.noKeys, { bucket })}>
                {/* With text in the filter the header has it. */}
                {filter.trim() === "" ? (
                  <Button appearance="primary" onClick={() => onPut()}>
                    <Icon icon={Add} /> {t(($) => $.kv.putKey)}
                  </Button>
                ) : null}
              </FirstUse>
            )
          ) : null}
          {rows.length > 0 ? (
            <Table aria-label={t(($) => $.term.keysTitle)} size="small" className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("nats.keys")}>
              <TableHeader>
                <TableRow>
                  <TableHead {...sort.head("key")} className={keyWidth}>{t(($) => $.term.keyTitle)}</TableHead>
                  <TableHead align="end" {...sort.head("revision")}>{t(($) => $.term.revisionTitle)}</TableHead>
                  <TableHead {...sort.head("op")}>{t(($) => $.term.op)}</TableHead>
                  <TableHead {...sort.head("updated")}>{t(($) => $.field.updated)}</TableHead>
                  {ttl ? <TableHead {...sort.head("expires")}>{t(($) => $.kv.expires)}</TableHead> : null}
                  <TableHead {...sort.head("value")}>{t(($) => $.field.value)}</TableHead>
                </TableRow>
              </TableHeader>
              {virtual ? <TableVirtualBody count={rows.length} renderRow={(i) => row(rows[i]!)} /> : <TableBody>{rows.map(row)}</TableBody>}
            </Table>
          ) : null}
        </div>
        {selected ? (
          <KeyPane
            key={`${selected}:${refreshKey}`}
            bucket={bucket}
            keyName={selected}
            expiresUs={keys?.keys.find((k) => k.key === selected)?.expiresUs}
            profile={profile}
            connId={connId}
            client={client}
            note={note}
            onChanged={() => setVersion((v) => v + 1)}
            onPutNew={(revision) => onPut(selected, revision)}
          />
        ) : null}
      </div>
    </div>
  );
}

function WatchView({ bucket, connId, client, note, onLive, registerActions, decoding, active }: { active: boolean; bucket: string; connId: string; client: MightyClient; note(e: unknown): DescribedError; onLive(live: LiveState | null): void; registerActions(a: { primary: () => void; stop: () => void; pause: () => void }): void; decoding: ViewDecoding }) {
  const { t } = useTranslation("nats");
  const services = useServices();
  const { state } = useStore();
  const jqTimeoutMs = state.settings.jqFilterTimeoutMs;
  const [keys, setKeys] = useState(">");
  const [history, setHistory] = useState(false);
  const [decode, setDecode] = useState<api.DecodeOptions>({ value: { codec: "auto" } });
  const [filter, setFilter] = useState<api.Filter>({});
  const problem = keys.trim() === "" ? null : validatePattern(keys.trim());
  const open = useMemo(
    () =>
      problem
        ? null
        : (streamId: string, resume: readonly api.LastPosition[] | null) => {
            const last = resume?.find((p) => p.sequence !== undefined)?.sequence;
            return client.nats.kv.watch(
              { connId, streamId, bucket, keys: keys.trim() || ">", includeHistory: history, fromRevision: last !== undefined ? Number(BigInt(last) + 1n) : null, decode, filter, jqTimeoutMs },
              liveTimeout(api.procedures.nats.kv.watch),
            );
          },
    [client, connId, bucket, keys, history, decode, filter, jqTimeoutMs, problem],
  );
  const tail = useLiveTail(services, open, note, onLive, active);
  registerActions({ primary: () => tail.start(tail.status === "ended"), stop: tail.stop, pause: tail.pause });
  const check = useCallback((f: api.Filter) => client.messaging.filter.check({ filter: f }), [client]);
  const running = tail.status === "live" || tail.status === "paused";
  const controls = (
    <>
      <div data-slot="message-source" className="flex flex-wrap items-end gap-x-inline-lg gap-y-stack-sm border-b border-border-subtle px-inset-sm py-inset-sm" aria-label={t(($) => $.term.watchTitle)}>
        <Field className="w-auto" invalid={problem !== null}>
          <FieldLabel>{t(($) => $.term.keysTitle)}</FieldLabel>
          <Input size="small" className="font-mono" value={keys} onValueChange={setKeys} placeholder=">" disabled={running} autoComplete="off" spellCheck={false} />
        </Field>
        <Field className="h-control-sm w-auto justify-center">
          <FieldLabel>
            <Switch checked={history} onCheckedChange={setHistory} disabled={running} /> {t(($) => $.kv.historyFirst)}
          </FieldLabel>
        </Field>
        <CodecMenu label={t(($) => $.field.valueCodec)} value={decode.value ?? { codec: "auto" }} onChange={(value) => setDecode((d) => ({ ...d, value }))} schemas={decoding.choices} onManage={decoding.onManage} />
        <span className="flex-1" />
        <RunButton tail={tail} label={t(($) => $.term.watchTitle)} fresh disabled={problem !== null} />
      </div>
      {problem ? (
        <p role="alert" className="px-inset-sm py-inset-xs text-caption-1 text-danger-fg">
          {t(($) => $.kv.keysProblem, { problem })}
        </p>
      ) : null}
      <FilterBar system="kv" applied={filter} onApply={setFilter} check={check} />
    </>
  );
  return <MessageViewer paneKey="nats.kv" system="kv" tail={tail} maxMessages={state.settings.liveBuffer} controls={controls} onLoadFull={null} {...(decoding.decodeAs ? { decodeAs: decoding.decodeAs } : {})} query={decoding.query} />;
}

export function KvTab({ tab, profile, connId, client, useTabActions, onLive, note, openTab, go: goProp, navigate, updateProfile, active }: TabProps) {
  const { t } = useTranslation("nats");
  const deleteBucketGate = useGateFor("nats.kv.buckets.delete", t(($) => $.refusal.deleteBucket), profile);
  const editBucketGate = useGateFor("nats.kv.buckets.update", t(($) => $.refusal.editBucket), profile);
  const bucket = text(tab.params["bucket"]);
  const place = useCallback(() => bucketPlace(bucket), [bucket]);
  const decoding = useViewDecoding({ client, connId, profile, updateProfile, openTab }, place);
  const notify = useContext(NoticeContext);
  const [info, setInfo] = useState<api.NatsKvBucketInfo | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  // Tabs saved before the routes kept the view as `section`.
  const [section, setSection] = useTabView({ tab, navigate }, KV_VIEWS, viewOf({ view: tab.params["section"] }, KV_VIEWS, "keys"));
  const [firstUse, setFirstUse] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [put, setPut] = useState<{ key?: string; revision?: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [typed, setTyped] = useState("");
  const action = useAction(note);
  const live = useRef<{ primary?: () => void; stop?: () => void; pause?: () => void }>({});
  const generation = useRef(0);
  // The bucket no longer exists: its view and dialogs go, and an answer still on its way is dropped.
  const gone = isMissing(error, "bucket");
  const markGone = useCallback((described: DescribedError) => {
    generation.current += 1;
    setLoading(false);
    setDeleting(false);
    setEditing(false);
    setPut(null);
    setInfo(null);
    setError(described);
  }, []);
  const load = useCallback(async () => {
    if (connId === null || bucket === "") return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const i = await client.nats.kv.buckets.info({ connId, bucket });
      if (mine === generation.current) setInfo(i);
    } catch (e) {
      if (mine !== generation.current) return;
      const described = note(e);
      if (isMissing(described, "bucket")) markGone(described);
      else setError(described);
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, bucket, note, markGone]);
  // A step to another bucket keeps this component: what was read and asked of the last one goes with
  // it. An effect, not a reset while rendering: the new Watch has to mount first, which takes the
  // last one's live status off the shell.
  useEffect(() => {
    setInfo(null);
    setPut(null);
    setDeleting(false);
    setEditing(false);
    action.clear();
    // `action` is new on every render: only a step to another bucket runs this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bucket]);
  useEffect(() => {
    void load();
  }, [load]);
  useReloadWhenShown(gone, active, load);
  const refresh = () => {
    void load();
    setRefreshKey((k) => k + 1);
  };
  useTabActions({ refresh, primary: () => (section === "watch" ? live.current.primary?.() : setPut({})), stop: () => live.current.stop?.(), pause: () => live.current.pause?.() });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const subtitle = info
    ? [profile.name, t(($) => $.count.entries, { count: info.values }), t(($) => $.kv.historyDepth, { n: String(info.history) }), info.ttlMs !== undefined ? t(($) => $.value.ttl, { ttl: formatDuration(info.ttlMs) }) : t(($) => $.value.noTtl), t(($) => $.value.storageReplicas, { storage: info.storage, replicas: t(($) => $.count.replicas, { count: info.replicas }) }), formatSize(info.bytes)].join(" · ")
    : profile.name;
  return (
    <Page>
      <PageHeader
        title={bucket}
        adornment={
          <>
            <CopyButton value={bucket} what={t(($) => $.copy.bucketName)} />
            <Badge className="shrink-0" appearance="tint" variant="neutral">
              KV
            </Badge>
            {info?.mirror ? (
              <Badge appearance="tint" variant="info">
                {t(($) => $.value.mirrorOf, { name: info.mirror })}
              </Badge>
            ) : null}
          </>
        }
        subtitle={subtitle}
        actions={
          <>
            <Button appearance="subtle" onClick={refresh} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <Gated refusal={editBucketGate}>
              <Button appearance="secondary" onClick={() => setEditing(true)} disabled={!info || info.mirror !== undefined}>
                <Icon icon={Edit} /> {t(($) => $.kv.editBucket)}
              </Button>
            </Gated>
            {/* On first use the empty state has it. */}
            {firstUse ? null : (
              <Button appearance="primary" onClick={() => setPut({})} disabled={!info}>
                <Icon icon={Add} /> {t(($) => $.kv.putKey)}
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.action.more, { name: bucket })} disabled={!info} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  {...deniedItem(deleteBucketGate)}
                  onClick={() => {
                    setTyped("");
                    setDeleting(true);
                  }}
                >
                  <Icon icon={Delete} /> {t(($) => $.action.deleteBucket)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {gone ? (
        <Gone name={bucket} onBack={() => linkTo({ openTab, ...(goProp ? { go: goProp } : {}) })({ kind: "nats.kvs", params: {}, title: t(($) => $.term.keyValue) })} />
      ) : error ? (
        <div className="px-inset-lg py-inset-md">
          <ErrorState error={error} onRetry={() => void load()} onRefresh={() => void load()} />
        </div>
      ) : null}
      {info ? (
        <Tabs value={section} onValueChange={(v) => setSection(v as "keys" | "watch")} className="mt-stack-md flex min-h-0 flex-1 flex-col">
          <TabsList aria-label={t(($) => $.kv.bucketViews)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="keys">{t(($) => $.term.keysTitle)}</TabsTrigger>
            <TabsTrigger value="watch">{t(($) => $.term.watchTitle)}</TabsTrigger>
          </TabsList>
          <TabsContent value="keys" className="flex min-h-0 flex-1 flex-col">
            <KeysView key={bucket} place={{ tab, navigate }} bucket={bucket} ttl={info.allowTtl} stored={info.values > 0} onFirstUse={setFirstUse} profile={profile} connId={connId} client={client} note={note} refreshKey={refreshKey} onPut={(key, revision) => setPut({ ...(key !== undefined ? { key } : {}), ...(revision !== undefined ? { revision } : {}) })} />
          </TabsContent>
          <TabsContent value="watch" keepMounted className="flex min-h-0 flex-1 flex-col">
            {/* Keyed: a run of another bucket is cancelled with its view. */}
            <WatchView
              key={bucket}
              active={active && section === "watch"}
              bucket={bucket}
              decoding={decoding}
              connId={connId}
              client={client}
              note={note}
              onLive={onLive}
              registerActions={(a) => {
                live.current = a;
              }}
            />
          </TabsContent>
        </Tabs>
      ) : null}
      <KvPutSheet
        open={put !== null}
        onOpenChange={(o) => !o && setPut(null)}
        bucket={bucket}
        perKeyTtl={{ allowed: info?.allowTtl ?? false, markerMs: info?.limitMarkersMs }}
        onEditBucket={() => {
          setPut(null);
          setEditing(true);
        }}
        {...(put?.key !== undefined ? { initial: { key: put.key, ...(put.revision !== undefined ? { revision: put.revision } : {}) } } : {})}
        profile={profile}
        connId={connId}
        client={client}
        onPut={(key, revision) => {
          notify({ title: t(($) => $.kv.putDone, { key, revision: String(revision) }), type: "success" });
          setPut(null);
          refresh();
        }}
      />
      <BucketSheet
        open={editing}
        onOpenChange={setEditing}
        edit={info}
        profileName={profile.name}
        connId={connId}
        client={client}
        onCreated={(updated) => {
          notify({ title: t(($) => $.toast.updatedBucket, { bucket: updated.bucket }), type: "success" });
          refresh();
          void reloadStreams(connId, client);
        }}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={(o) => {
          setDeleting(o);
          action.clear();
        }}
        title={t(($) => $.kv.deleteBucketTitle, { bucket, profile: profile.name })}
        description={t(($) => $.kv.deleteBucketDescription, { bucket })}
        confirm={t(($) => $.action.deleteBucketConfirm)}
        disabled={typed !== bucket}
        busy={action.busy}
        error={action.error}
        onConfirm={() =>
          void action.run(
            async () => {
              await client.nats.kv.buckets.delete({ connId, bucket });
              notify({ title: t(($) => $.toast.deletedBucket, { bucket }), type: "success" });
            },
            () => {
              markGone({ title: t(($) => $.gone.title, { name: bucket }), kind: "NotFound", resource: "bucket" });
              void reloadStreams(connId, client);
              openTab({ kind: "nats.kvs", params: {}, title: t(($) => $.term.keyValue) });
            },
          )
        }
      >
        <Field>
          <FieldLabel>{t(($) => $.toast.typeToConfirm, { name: bucket })}</FieldLabel>
          <Input value={typed} onValueChange={setTyped} className="font-mono" autoComplete="off" spellCheck={false} placeholder={bucket} />
        </Field>
      </ConfirmDialog>
    </Page>
  );
}
