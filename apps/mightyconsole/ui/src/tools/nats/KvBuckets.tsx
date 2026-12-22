// `nats.kvs {}`: the account's KV buckets as a table (`nats.kv.buckets.list`: values, bytes, TTL,
// storage, created; the history is in the bucket's header), and New bucket (§6.4: history, TTL, max value size, storage, replicas). The tree's
// Key-Value group opens it, as Streams opens the streams (DOC-21 Open question 47).
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { useSheetGuard } from "@/app/leave-guard";
import type { LinkEvent } from "../types";
import { linkTo, useCreateRequest } from "@/app/tab-view";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MightyClient } from "@/app/client";
import { parseDuration } from "@/app/duration";
import { FormSection, MarkedContext, Required, useFormMarks } from "@/app/form-parts";
import { LinkButton, NoticeContext, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import type { NatsKvBucketInfo, NatsKvConfig, NatsStorage } from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { Add, ArrowClockwise, Braces, Checkmark, LockClosed } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, TabProps } from "../types";
import { formatCount, formatDuration, formatSize } from "./format";
import { durationText, parseCount, parseSize, sizeText } from "./stream-form";
import { reloadStreams } from "./tree-data";
import { PlaceRowButton } from "@/app/place-link";
import { useLiveConfig } from "./live-config";
import { Ago, ChangedMeanwhile, FirstUse } from "./parts";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

export interface BucketDraft {
  bucket: string;
  description: string;
  history: string;
  ttl: string;
  maxValueSize: string;
  maxBytes: string;
  storage: NatsStorage;
  replicas: string;
  compression: boolean;
  /** A TTL on each key (limit markers, NATS 2.11): cannot be turned off once on. */
  perKeyTtl: boolean;
  /** How long an expired key's delete marker stays. */
  markerTtl: string;
}

export const EMPTY_BUCKET: BucketDraft = { bucket: "", description: "", history: "1", ttl: "", maxValueSize: "", maxBytes: "", storage: "file", replicas: "1", compression: false, perKeyTtl: false, markerTtl: "" };

const BUCKET = /^[A-Za-z0-9_-]+$/;

/** The form's text for an existing bucket (Edit bucket). */
export function bucketDraftOf(b: NatsKvBucketInfo): BucketDraft {
  return {
    bucket: b.bucket,
    description: b.description ?? "",
    history: String(b.history),
    ttl: durationText(b.ttlMs),
    maxValueSize: sizeText(b.maxValueSize),
    maxBytes: sizeText(b.maxBytes),
    storage: b.storage,
    replicas: String(b.replicas),
    compression: b.compression,
    perKeyTtl: b.allowTtl,
    markerTtl: durationText(b.limitMarkersMs),
  };
}

export function bucketErrors(d: BucketDraft): Partial<Record<keyof BucketDraft, string>> {
  const out: Partial<Record<keyof BucketDraft, string>> = {};
  if (d.bucket.trim() === "") out.bucket = i18n.t(($) => $.invalid.bucketRequired, { ns: "nats" });
  else if (!BUCKET.test(d.bucket.trim())) out.bucket = i18n.t(($) => $.invalid.bucketCharacters, { ns: "nats" });
  const h = parseCount(d.history);
  if (h === null || Number.isNaN(h) || h < 1 || h > 64) out.history = i18n.t(($) => $.invalid.history, { ns: "nats" });
  const ttl = parseDuration(d.ttl);
  if (ttl === "invalid" || ttl === 0) out.ttl = i18n.t(($) => $.invalid.ttl, { ns: "nats" });
  for (const f of ["maxValueSize", "maxBytes"] as const) {
    const n = parseSize(d[f]);
    if (n !== null && (Number.isNaN(n) || n <= 0)) out[f] = i18n.t(($) => $.invalid.valueSize, { ns: "nats" });
  }
  if (d.perKeyTtl) {
    const marker = parseDuration(d.markerTtl);
    if (marker === "invalid" || marker === 0 || (marker !== null && marker < 1000)) out.markerTtl = i18n.t(($) => $.invalid.markerTtl, { ns: "nats" });
  }
  const r = parseCount(d.replicas);
  if (r === null || Number.isNaN(r) || r < 1 || r > 5) out.replicas = i18n.t(($) => $.invalid.replicas, { ns: "nats" });
  return out;
}

export function bucketConfigOf(d: BucketDraft): NatsKvConfig {
  const ttl = parseDuration(d.ttl);
  const marker = parseDuration(d.markerTtl);
  const size = (t: string) => {
    const n = parseSize(t);
    return n === null || Number.isNaN(n) ? null : n;
  };
  return {
    bucket: d.bucket.trim(),
    description: d.description.trim() || null,
    history: parseCount(d.history) ?? 1,
    ttlMs: typeof ttl === "number" ? ttl : null,
    maxValueSize: size(d.maxValueSize),
    maxBytes: size(d.maxBytes),
    storage: d.storage,
    replicas: parseCount(d.replicas) ?? 1,
    compression: d.compression,
    limitMarkersMs: d.perKeyTtl ? (typeof marker === "number" ? marker : 10 * 60_000) : null,
  };
}

/** New bucket, or Edit bucket when `edit` is a bucket: its name and storage are fixed, a TTL on each key stays on once on. */
export function BucketSheet({ open, onOpenChange, profileName, connId, client, onCreated, edit = null }: { open: boolean; onOpenChange(open: boolean): void; profileName: string; connId: string; client: MightyClient; onCreated(info: NatsKvBucketInfo): void; edit?: NatsKvBucketInfo | null }) {
  const { t } = useTranslation("nats");
  const [d, setD] = useState<BucketDraft>(EMPTY_BUCKET);
  // The draft as the sheet opened: an edit that changes nothing is not sent.
  const [start, setStart] = useState<BucketDraft>(EMPTY_BUCKET);
  const releaseGuard = useSheetGuard(open, d);
  const formRef = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(formRef);
  // Bumped when the sheet opens: the form remounts, so its sections start from the new draft.
  const [opened, setOpened] = useState(0);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ title: string; field: string | null } | null>(null);
  const { live, changed, take: takeLive, news } = useLiveConfig(edit, (b) => JSON.stringify(bucketConfigOf(bucketDraftOf(b))));
  const take = (value: typeof edit) => {
    const taken = value ? bucketDraftOf(value) : EMPTY_BUCKET;
    takeLive(value);
    setD(taken);
    setStart(taken);
    setOpened((n) => n + 1);
    marks.clear();
    setServer(null);
  };
  useEffect(() => {
    if (open) take(edit);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the draft is taken when the sheet opens
  }, [open]);
  const set = (patch: Partial<BucketDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setServer(null);
  };
  const errors = bucketErrors(d);
  const map: Record<string, keyof BucketDraft> = { ttlMs: "ttl", limitMarkersMs: "markerTtl" };
  const errorOf = (f: keyof BucketDraft): string | null => (server && (map[server.field ?? ""] ?? server.field) === f ? server.title : marks.has(f) ? (errors[f] ?? null) : null);
  const wrong = (...fields: (keyof BucketDraft)[]) => fields.some((f) => errorOf(f) !== null);
  const message = (f: keyof BucketDraft) => (errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null);
  const save = async () => {
    if (busy || !marks.press(errors)) return;
    const config = bucketConfigOf(d);
    if (edit && JSON.stringify(config) === JSON.stringify(bucketConfigOf(start))) {
      releaseGuard();
      onOpenChange(false);
      return;
    }
    setBusy(true);
    try {
      // The save sends the whole configuration: it must not undo a change nobody has seen here.
      if (edit && news(await client.nats.kv.buckets.info({ connId, bucket: edit.bucket }))) {
        setServer(null);
        return;
      }
      const info = edit ? await client.nats.kv.buckets.update({ connId, config }) : await client.nats.kv.buckets.create({ connId, config });
      releaseGuard();
      onCreated(info);
      onOpenChange(false);
    } catch (e) {
      const err = describeError(e);
      setServer({ title: err.title, field: err.field ?? null });
      if (err.field) marks.focus();
    } finally {
      setBusy(false);
    }
  };
  const text = (f: keyof BucketDraft, label: string, placeholder: string, description?: string, required = false, locked = false) => (
    <Field invalid={errorOf(f) !== null}>
      <FieldLabel>
        {label}
        {required ? <Required /> : null}
      </FieldLabel>
      <Input value={d[f] as string} onValueChange={(v) => set({ [f]: v } as Partial<BucketDraft>)} placeholder={placeholder} autoComplete="off" spellCheck={false} className="font-mono" disabled={locked} />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null}
    </Field>
  );
  // What each section holds beside its defaults, for its header (guidelines §4.2).
  const line = (...parts: (string | false)[]) => parts.filter((p) => p !== false && p !== "").join(" · ");
  const replicas = d.replicas.trim();
  const storageLine = line(
    d.storage !== "file" && t(($) => $.field.memory),
    replicas !== "" && replicas !== "1" && t(($) => $.streamForm.line.replicas, { count: 2, n: replicas }),
    d.compression && t(($) => $.value.s2Compression),
  );
  const sizeLine = line(
    d.maxValueSize.trim() !== "" && t(($) => $.kvBucketForm.line.value, { value: d.maxValueSize }),
    d.maxBytes.trim() !== "" && t(($) => $.streamForm.line.bytes, { value: d.maxBytes }),
  );
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{edit ? t(($) => $.kvBucketForm.editTitle, { bucket: edit.bucket }) : t(($) => $.kvBucketForm.title)}</SheetTitle>
          <SheetDescription>{profileName}</SheetDescription>
        </SheetHeader>
        {changed ? <ChangedMeanwhile title={t(($) => $.kvBucketForm.changedTitle)} onReload={() => take(live)} /> : null}
        <SheetBody>
          <form
            key={opened}
            ref={formRef}
            id="bucket-form"
            noValidate
            aria-label={edit ? t(($) => $.kvBucketForm.editTitle, { bucket: edit.bucket }) : t(($) => $.kvBucketForm.title)}
            className="flex flex-col gap-stack-md"
            onBlur={() => marks.settle(errors)}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {edit ? (
              <p className="flex items-center gap-inline-xs text-fg-muted">
                <Icon icon={LockClosed} size="sm" aria-hidden /> {t(($) => $.kvBucketForm.lockLine)}
              </p>
            ) : null}
            <MarkedContext.Provider value={marks.marked}>
              {text("bucket", t(($) => $.term.bucketTitle), "", undefined, true, edit !== null)}
              <Field invalid={errorOf("description") !== null}>
                <FieldLabel>{t(($) => $.field.description)}</FieldLabel>
                <Input value={d.description} onValueChange={(description) => set({ description })} autoComplete="off" />
                {message("description")}
              </Field>
              {text("history", t(($) => $.field.history), "1", t(($) => $.kvBucketForm.historyDescription))}
              {text("ttl", "TTL", t(($) => $.connection.none), t(($) => $.kvBucketForm.ttlDescription))}
              <FormSection title={t(($) => $.kvBucketForm.sizeLimits)} changed={sizeLine !== ""} summary={sizeLine} invalid={wrong("maxValueSize", "maxBytes")}>
                {text("maxValueSize", t(($) => $.kvBucketForm.maxValueSize), t(($) => $.field.noLimit))}
                {text("maxBytes", t(($) => $.field.maxBytes), t(($) => $.field.noLimit))}
              </FormSection>
              <FormSection title={t(($) => $.kvBucketForm.storageReplicas)} changed={storageLine !== ""} summary={storageLine} invalid={wrong("storage", "replicas", "compression")}>
                <Field invalid={errorOf("storage") !== null}>
                  <FieldLabel>{t(($) => $.field.storage)}</FieldLabel>
                  <ToggleGroup aria-label={t(($) => $.field.storage)} disabled={edit !== null} value={[d.storage]} onValueChange={(v) => v[0] && set({ storage: v[0] as NatsStorage })}>
                    <ToggleGroupItem value="file">{t(($) => $.field.file)}</ToggleGroupItem>
                    <ToggleGroupItem value="memory">{t(($) => $.field.memory)}</ToggleGroupItem>
                  </ToggleGroup>
                  {message("storage")}
                </Field>
                {text("replicas", t(($) => $.field.replicas), "1")}
                <Field invalid={errorOf("compression") !== null}>
                  <FieldLabel>
                    <Checkbox checked={d.compression} onCheckedChange={(compression) => set({ compression })} /> {t(($) => $.value.s2CompressionLabel)}
                  </FieldLabel>
                  <FieldDescription>{t(($) => $.streamForm.fileOnly)}</FieldDescription>
                  {message("compression")}
                </Field>
              </FormSection>
              <FormSection title={t(($) => $.kvBucketForm.keyTtl)} changed={d.perKeyTtl} summary={d.markerTtl.trim() !== "" ? t(($) => $.kvBucketForm.line.marker, { marker: d.markerTtl }) : t(($) => $.value.on)} invalid={wrong("perKeyTtl", "markerTtl")}>
                <Field invalid={errorOf("perKeyTtl") !== null}>
                  <FieldLabel>
                    <Checkbox checked={d.perKeyTtl} disabled={edit?.allowTtl === true} onCheckedChange={(perKeyTtl) => set({ perKeyTtl })} /> {t(($) => $.kvBucketForm.perKeyTtl)}
                  </FieldLabel>
                  <FieldDescription>{t(($) => $.kvBucketForm.perKeyTtlDescription)}</FieldDescription>
                  {d.perKeyTtl ? (
                    <Alert intent="warning" className="mt-stack-xs">
                      <AlertDescription>{t(($) => $.kvBucketForm.perKeyTtlOneWay)}</AlertDescription>
                    </Alert>
                  ) : null}
                  {message("perKeyTtl")}
                </Field>
                {d.perKeyTtl ? <div className="ps-inline-xl">{text("markerTtl", t(($) => $.kvBucketForm.markerTtl), "10m", t(($) => $.kvBucketForm.markerTtlDescription))}</div> : null}
              </FormSection>
            </MarkedContext.Provider>
          </form>
          {server ? (
            <Alert intent="danger" className="mt-stack-md">
              <AlertDescription>
                {server.field ? <strong className="font-mono">{server.field}: </strong> : null}
                <span lang="en">{server.title}</span>
              </AlertDescription>
            </Alert>
          ) : null}
        </SheetBody>
        <SheetFooter>
          <Button appearance="secondary" onClick={() => onOpenChange(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
          <Button appearance="primary" type="submit" form="bucket-form" loading={busy}>
            <Icon icon={edit ? Checkmark : Add} /> {edit ? t(($) => $.action.save) : t(($) => $.kvBucketForm.create)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function KvBucketsTab({ tab, profile, connId, client, useTabActions, note, openTab, go: goProp, navigate }: TabProps) {
  const { t } = useTranslation("nats");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });

  const notify = useContext(NoticeContext);
  const [buckets, setBuckets] = useState<NatsKvBucketInfo[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  useCreateRequest({ tab, navigate }, () => setCreating(true));
  const generation = useRef(0);
  const sort = useTableSort<NatsKvBucketInfo>({ tab, navigate }, "kvBuckets", {
    bucket: (b) => b.bucket,
    values: (b) => b.values,
    bytes: (b) => b.bytes,
    ttl: (b) => b.ttlMs,
    storage: (b) => `${b.storage} ${b.replicas}`,
    created: (b) => b.createdUs,
  });
  const load = useCallback(async () => {
    if (connId === null) return;
    const mine = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const list = await client.nats.kv.buckets.list({ connId });
      if (mine === generation.current) setBuckets(list);
    } catch (e) {
      if (mine === generation.current) setError(note(e));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [client, connId, note]);
  useEffect(() => {
    void load();
  }, [load]);
  useTabActions({ refresh: () => void load(), primary: () => setCreating(true) });
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const bucketPlace = (bucket: string) => ({ kind: "nats.kv", params: { bucket }, title: bucket });
  const open = (bucket: string, event?: LinkEvent) => go(bucketPlace(bucket), event);
  const firstUse = buckets !== null && buckets.length === 0 && !error;
  const create = (
    <Button appearance="primary" onClick={() => setCreating(true)}>
      <Icon icon={Add} /> {t(($) => $.kvBucketForm.new)}
    </Button>
  );
  return (
    <Page>
      <PageHeader
        title={t(($) => $.term.keyValue)}
        subtitle={[profile.name, buckets ? t(($) => $.count.buckets, { count: buckets.length }) : null].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            {/* On first use the empty state has it; after a read that failed nothing says what is there. */}
            {firstUse || (error !== null && buckets === null) ? null : create}
          </>
        }
      />
      <PageRegion className="mt-stack-md">
        {error ? (
          <div className="px-inset-lg">
            <ErrorState error={error} onRetry={() => void load()} />
          </div>
        ) : null}
        {buckets === null && loading ? <LoadingRows label={t(($) => $.kv.loadingBuckets)} /> : null}
        {firstUse ? (
          <FirstUse icon={Braces} title={t(($) => $.kv.noBuckets, { profile: profile.name })}>
            {create}
          </FirstUse>
        ) : null}
        {buckets !== null && buckets.length > 0 ? (
          <Table aria-label={t(($) => $.term.bucketsTitle)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("nats.kvBuckets.6")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("bucket")}>{t(($) => $.term.bucketTitle)}</TableHead>
                <TableHead align="end" {...sort.head("values")}>{t(($) => $.kv.values)}</TableHead>
                <TableHead align="end" {...sort.head("bytes")}>{t(($) => $.term.bytesTitle)}</TableHead>
                <TableHead {...sort.head("ttl")}>TTL</TableHead>
                <TableHead {...sort.head("storage")}>{t(($) => $.field.storage)}</TableHead>
                <TableHead {...sort.head("created")}>{t(($) => $.field.created)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sort.rows(buckets).map((b) => (
                <TableRow key={b.bucket}>
                  {/* The name takes what the others leave. */}
                  <TableCell className="w-full max-w-0">
                    <span className="flex items-center gap-inline-xs">
                      <LinkButton className="font-mono" title={b.bucket} place={bucketPlace(b.bucket)} onOpen={(e) => open(b.bucket, e)}>
                        {b.bucket}
                      </LinkButton>
                      <PlaceRowButton place={bucketPlace(b.bucket)} />
                    </span>
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {formatCount(b.values)}
                  </TableCell>
                  <TableCell align="end" className="tabular-nums">
                    {formatSize(b.bytes)}
                  </TableCell>
                  <TableCell>{b.ttlMs !== undefined ? formatDuration(b.ttlMs) : t(($) => $.value.none)}</TableCell>
                  <TableCell>
                    {t(($) => $.value.storageReplicas, { storage: b.storage, replicas: t(($) => $.count.replicas, { count: b.replicas }) })}
                  </TableCell>
                  <TableCell><Ago us={b.createdUs} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </PageRegion>
      <BucketSheet
        open={creating}
        onOpenChange={setCreating}
        profileName={profile.name}
        connId={connId}
        client={client}
        onCreated={(info) => {
          notify({ title: t(($) => $.toast.createdBucket, { bucket: info.bucket }), type: "success", action: { label: t(($) => $.action.openBucket), onClick: () => open(info.bucket) } });
          void load();
          void reloadStreams(connId, client);
        }}
      />
    </Page>
  );
}
