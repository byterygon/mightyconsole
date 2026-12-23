// `nats.objects {}`: the account's object stores as a table (`nats.obj.buckets.list`: bytes, TTL,
// storage, sealed), and New object store (§6.4: description, TTL, max bytes, storage, replicas,
// compression). The tree's Object Store group opens it, as Key-Value opens the KV buckets.
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import type { MightyClient } from "@/app/client";
import { useSheetGuard } from "@/app/leave-guard";
import { linkTo, useCreateRequest } from "@/app/tab-view";
import { parseDuration } from "@/app/duration";
import { FormSection, MarkedContext, Required, useFormMarks } from "@/app/form-parts";
import { LinkButton, NoticeContext, Page, PageHeader, PageRegion, gutterTable } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import type { NatsObjBucketInfo, NatsObjConfig, NatsStorage } from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { Add, ArrowClockwise, Checkmark, Cube, LockClosed } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { DescribedError, TabProps, LinkEvent } from "../types";
import { formatDuration, formatSize } from "./format";
import { durationText, parseCount, parseSize, sizeText } from "./stream-form";
import { reloadStreams } from "./tree-data";
import { PlaceRowButton } from "@/app/place-link";
import { useLiveConfig } from "./live-config";
import { Ago, ChangedMeanwhile, FirstUse } from "./parts";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";

export interface ObjectStoreDraft {
  bucket: string;
  description: string;
  ttl: string;
  maxBytes: string;
  storage: NatsStorage;
  replicas: string;
  compression: boolean;
}

export const EMPTY_OBJECT_STORE: ObjectStoreDraft = { bucket: "", description: "", ttl: "", maxBytes: "", storage: "file", replicas: "1", compression: false };

const BUCKET = /^[A-Za-z0-9_-]+$/;

/** The form's text for an existing object store (Edit object store). */
export function objectStoreDraftOf(b: NatsObjBucketInfo): ObjectStoreDraft {
  return { bucket: b.bucket, description: b.description ?? "", ttl: durationText(b.ttlMs), maxBytes: sizeText(b.maxBytes), storage: b.storage, replicas: String(b.replicas), compression: b.compression };
}

export function objectStoreErrors(d: ObjectStoreDraft): Partial<Record<keyof ObjectStoreDraft, string>> {
  const out: Partial<Record<keyof ObjectStoreDraft, string>> = {};
  if (d.bucket.trim() === "") out.bucket = i18n.t(($) => $.invalid.objectNameRequired, { ns: "nats" });
  else if (!BUCKET.test(d.bucket.trim())) out.bucket = i18n.t(($) => $.invalid.bucketCharacters, { ns: "nats" });
  const ttl = parseDuration(d.ttl);
  if (ttl === "invalid" || ttl === 0) out.ttl = i18n.t(($) => $.invalid.ttl, { ns: "nats" });
  const n = parseSize(d.maxBytes);
  if (n !== null && (Number.isNaN(n) || n <= 0)) out.maxBytes = i18n.t(($) => $.invalid.storeSize, { ns: "nats" });
  const r = parseCount(d.replicas);
  if (r === null || Number.isNaN(r) || r < 1 || r > 5) out.replicas = i18n.t(($) => $.invalid.replicas, { ns: "nats" });
  return out;
}

export function objectStoreConfigOf(d: ObjectStoreDraft): NatsObjConfig {
  const ttl = parseDuration(d.ttl);
  const max = parseSize(d.maxBytes);
  return {
    bucket: d.bucket.trim(),
    description: d.description.trim() || null,
    ttlMs: typeof ttl === "number" ? ttl : null,
    maxBytes: max === null || Number.isNaN(max) ? null : max,
    storage: d.storage,
    replicas: parseCount(d.replicas) ?? 1,
    compression: d.compression,
  };
}

/** New object store, or Edit bucket when `edit` is a store: its name and storage are fixed. */
export function ObjectStoreSheet({ open, onOpenChange, profileName, connId, client, onCreated, edit = null }: { open: boolean; onOpenChange(open: boolean): void; profileName: string; connId: string; client: MightyClient; onCreated(info: NatsObjBucketInfo): void; edit?: NatsObjBucketInfo | null }) {
  const { t } = useTranslation("nats");
  const [d, setD] = useState<ObjectStoreDraft>(EMPTY_OBJECT_STORE);
  // The draft as the sheet opened: an edit that changes nothing is not sent.
  const [start, setStart] = useState<ObjectStoreDraft>(EMPTY_OBJECT_STORE);
  const releaseGuard = useSheetGuard(open, d);
  const formRef = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(formRef);
  // Bumped when the sheet opens: the form remounts, so its sections start from the new draft.
  const [opened, setOpened] = useState(0);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ title: string; field: string | null } | null>(null);
  const { live, changed, take: takeLive, news } = useLiveConfig(edit, (b) => JSON.stringify(objectStoreConfigOf(objectStoreDraftOf(b))));
  const take = (value: typeof edit) => {
    const taken = value ? objectStoreDraftOf(value) : EMPTY_OBJECT_STORE;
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
  const set = (patch: Partial<ObjectStoreDraft>) => {
    setD((x) => ({ ...x, ...patch }));
    setServer(null);
  };
  const errors = objectStoreErrors(d);
  const map: Record<string, keyof ObjectStoreDraft> = { ttlMs: "ttl" };
  const errorOf = (f: keyof ObjectStoreDraft): string | null => (server && (map[server.field ?? ""] ?? server.field) === f ? server.title : marks.has(f) ? (errors[f] ?? null) : null);
  const wrong = (...fields: (keyof ObjectStoreDraft)[]) => fields.some((f) => errorOf(f) !== null);
  const message = (f: keyof ObjectStoreDraft) => (errorOf(f) ? <FieldError match>{errorOf(f)}</FieldError> : null);
  const save = async () => {
    if (busy || !marks.press(errors)) return;
    const config = objectStoreConfigOf(d);
    if (edit && JSON.stringify(config) === JSON.stringify(objectStoreConfigOf(start))) {
      releaseGuard();
      onOpenChange(false);
      return;
    }
    setBusy(true);
    try {
      // The save sends the whole configuration: it must not undo a change nobody has seen here.
      if (edit && news(await client.nats.obj.buckets.info({ connId, bucket: edit.bucket }))) {
        setServer(null);
        return;
      }
      const info = edit ? await client.nats.obj.buckets.update({ connId, config }) : await client.nats.obj.buckets.create({ connId, config });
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
  const text = (f: keyof ObjectStoreDraft, label: string, placeholder: string, description?: string, required = false, locked = false) => (
    <Field invalid={errorOf(f) !== null}>
      <FieldLabel>
        {label}
        {required ? <Required /> : null}
      </FieldLabel>
      <Input value={d[f] as string} onValueChange={(v) => set({ [f]: v } as Partial<ObjectStoreDraft>)} placeholder={placeholder} autoComplete="off" spellCheck={false} className="font-mono" disabled={locked} />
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
  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent className="max-w-panel-sheet">
        <SheetHeader>
          <SheetTitle>{edit ? t(($) => $.objectForm.editTitle, { bucket: edit.bucket }) : t(($) => $.objectForm.title)}</SheetTitle>
          <SheetDescription>{profileName}</SheetDescription>
        </SheetHeader>
        {changed ? <ChangedMeanwhile title={t(($) => $.objectForm.changedTitle)} onReload={() => take(live)} /> : null}
        <SheetBody>
          <form
            key={opened}
            ref={formRef}
            id="object-store-form"
            noValidate
            aria-label={edit ? t(($) => $.objectForm.editTitle, { bucket: edit.bucket }) : t(($) => $.objectForm.title)}
            className="flex flex-col gap-stack-md"
            onBlur={() => marks.settle(errors)}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {edit ? (
              <p className="flex items-center gap-inline-xs text-fg-muted">
                <Icon icon={LockClosed} size="sm" aria-hidden /> {t(($) => $.objectForm.lockLine)}
              </p>
            ) : null}
            <MarkedContext.Provider value={marks.marked}>
              {text("bucket", t(($) => $.field.name), "", undefined, true, edit !== null)}
              <Field invalid={errorOf("description") !== null}>
                <FieldLabel>{t(($) => $.field.description)}</FieldLabel>
                <Input value={d.description} onValueChange={(description) => set({ description })} autoComplete="off" />
                {message("description")}
              </Field>
              {text("ttl", "TTL", t(($) => $.connection.none), t(($) => $.objectForm.ttlDescription))}
              {text("maxBytes", t(($) => $.field.maxBytes), t(($) => $.field.noLimit))}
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
          <Button appearance="primary" type="submit" form="object-store-form" loading={busy}>
            <Icon icon={edit ? Checkmark : Add} /> {edit ? t(($) => $.action.save) : t(($) => $.objectForm.create)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function ObjectBucketsTab({ tab, profile, connId, client, useTabActions, note, openTab, go: goProp, navigate }: TabProps) {
  const { t } = useTranslation("nats");
  const go = linkTo({ openTab, ...(goProp ? { go: goProp } : {}) });
  const notify = useContext(NoticeContext);
  const [buckets, setBuckets] = useState<NatsObjBucketInfo[] | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  useCreateRequest({ tab, navigate }, () => setCreating(true));
  const generation = useRef(0);
  const sort = useTableSort<NatsObjBucketInfo>({ tab, navigate }, "objectStores", {
    bucket: (b) => b.bucket,
    description: (b) => b.description,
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
      const list = await client.nats.obj.buckets.list({ connId });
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
  const bucketPlace = (bucket: string) => ({ kind: "nats.object", params: { bucket }, title: bucket });
  const open = (bucket: string, event?: LinkEvent) => go(bucketPlace(bucket), event);
  const firstUse = buckets !== null && buckets.length === 0 && !error;
  const create = (
    <Button appearance="primary" onClick={() => setCreating(true)}>
      <Icon icon={Add} /> {t(($) => $.objectForm.title)}
    </Button>
  );
  return (
    <Page>
      <PageHeader
        title={t(($) => $.term.objectStore)}
        subtitle={[profile.name, buckets ? t(($) => $.count.objectStores, { count: buckets.length }) : null].filter(Boolean).join(" · ")}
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
        {buckets === null && loading ? <LoadingRows label={t(($) => $.object.loadingStores)} /> : null}
        {firstUse ? (
          <FirstUse icon={Cube} title={t(($) => $.object.noStores, { profile: profile.name })}>
            {create}
          </FirstUse>
        ) : null}
        {buckets !== null && buckets.length > 0 ? (
          <Table aria-label={t(($) => $.term.objectStores)} className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("nats.objectStores")}>
            <TableHeader>
              <TableRow>
                <TableHead {...sort.head("bucket")}>{t(($) => $.field.name)}</TableHead>
                <TableHead {...sort.head("description")}>{t(($) => $.field.description)}</TableHead>
                <TableHead align="end" {...sort.head("bytes")}>{t(($) => $.term.bytesTitle)}</TableHead>
                <TableHead {...sort.head("ttl")}>TTL</TableHead>
                <TableHead {...sort.head("storage")}>{t(($) => $.field.storage)}</TableHead>
                <TableHead {...sort.head("created")}>{t(($) => $.field.created)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sort.rows(buckets).map((b) => (
                <TableRow key={b.bucket}>
                  <TableCell>
                    <span className="flex items-center gap-inline-sm">
                      <LinkButton className="font-mono" place={bucketPlace(b.bucket)} onOpen={(e) => open(b.bucket, e)}>
                        {b.bucket}
                      </LinkButton>
                      <PlaceRowButton place={bucketPlace(b.bucket)} />
                      {b.sealed ? (
                        <Badge appearance="tint" variant="warning">
                          {t(($) => $.value.sealed)}
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className="text-fg-muted">{b.description ?? ""}</TableCell>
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
      <ObjectStoreSheet
        open={creating}
        onOpenChange={setCreating}
        profileName={profile.name}
        connId={connId}
        client={client}
        onCreated={(info) => {
          notify({ title: t(($) => $.object.createdStore, { bucket: info.bucket }), type: "success", action: { label: t(($) => $.object.openStore), onClick: () => open(info.bucket) } });
          void load();
          void reloadStreams(connId, client);
        }}
      />
    </Page>
  );
}
