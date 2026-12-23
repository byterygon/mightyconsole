// `nats.object { bucket }` (§6.3 "Object Store", §6.4; TSK-345, mockup nats-info-tables w-*): the
// object store's header with Refresh, Edit, Upload and a ⋯ menu (add a link, seal, delete), then two
// views as a KV bucket has. Objects: the list (name, size, chunks, modified, digest, description; a
// filter on the name) and the selected object's pane: Info (every field the
// metadata holds: chunks and their size, digest, nuid, headers, metadata, a link) with Download
// (progress, cancel) and Delete. Upload is a Sheet with a dropzone: the file goes in parts of
// 4 MiB with the progress per part and Cancel, which purges what was written (objects-io.ts). Watch:
// ObjectWatch, mounted while the store is open, so a run goes on in the other view.
import { describeError as describe } from "@/app/messages";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { linkTo, useTabView } from "@/app/tab-view";
import { useSheetGuard } from "@/app/leave-guard";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DescriptionList } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { SearchInput } from "@/components/ui/search-input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { MightyClient } from "@/app/client";
import { CopyButton, NoticeContext, Page, PageBar, PageHeader, gutterTable } from "@/app/page";
import { DisconnectedState, EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import type * as api from "@/gen/api";
import { describeError } from "@/messaging/compose-helpers";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ArrowClockwise, ArrowDownload, ArrowUpload, Cube, Delete, Dismiss, Edit, Link, List, LockClosed, MoreHorizontal } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError, TabProps } from "../types";
import { ConfirmDialog, useAction } from "./JetStreamDialogs";
import { LinkDialog, MetadataSheet, validateObjectName } from "./ObjectEdit";
import { ObjectStoreSheet } from "./ObjectBuckets";
import { ObjectWatchView } from "./ObjectWatch";
import { bucketPlace, useViewDecoding } from "./SchemasTab";
import { formatCount, formatDuration, formatSize, formatUs } from "./format";
import { Trans, useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18n";
import { MAX_OBJECT_BYTES, downloadObject, fileNameOf, saveBlob, uploadObject, type UploadProgress } from "./objects-io";
import { Ago, Fact, FirstUse, Gone, NothingFound, isMissing, useNarrow, useReloadWhenShown } from "./parts";
import { reloadStreams } from "./tree-data";
import { Gated, deniedItem, useGateFor } from "@/app/access-ui";

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The object store's views, the last word of its URL (DOC-21 §3.7). */
export const OBJECT_VIEWS = ["objects", "watch"] as const;

export function objectTitle(params: Record<string, unknown>): string {
  return text(params["bucket"]) || i18n.t(($) => $.term.objectStore, { ns: "nats" });
}

/** "SHA-256=ab12…ef90": enough of a digest to tell two apart. */
export function shortDigest(digest: string | undefined): string {
  if (!digest) return "";
  const [algo, value] = digest.includes("=") ? [digest.slice(0, digest.indexOf("=")), digest.slice(digest.indexOf("=") + 1)] : ["", digest];
  const short = value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-6)}` : value;
  return algo ? `${algo} ${short}` : short;
}

export { validateObjectName };

function UploadSheet({ open, onOpenChange, bucket, profile, connId, client, existing, onUploaded }: { open: boolean; onOpenChange(open: boolean): void; bucket: string; profile: ProfileRecord; connId: string; client: MightyClient; existing: ReadonlySet<string>; onUploaded(info: api.NatsObjectInfo): void }) {
  const { t } = useTranslation("nats");
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState("");
  const releaseGuard = useSheetGuard(open, { file: file?.name ?? null, name, description });
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [error, setError] = useState<{ title: string; field: string | null } | null>(null);
  const [tried, setTried] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open) return;
    setFile(null);
    setName("");
    setNameTouched(false);
    setDescription("");
    setProgress(null);
    setError(null);
    setTried(false);
  }, [open]);
  const busy = progress !== null;
  const nameProblem = validateObjectName(name);
  const fileProblem = file === null ? t(($) => $.upload.chooseFile) : file.size > MAX_OBJECT_BYTES ? t(($) => $.upload.tooLarge) : null;
  const close = (o: boolean) => {
    if (!o) abort.current?.abort();
    onOpenChange(o);
  };
  const start = async () => {
    setTried(true);
    if (nameProblem || fileProblem || !file) return;
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setProgress({ part: 0, parts: Math.max(1, Math.ceil(file.size / (4 * 1024 * 1024))), sent: 0, total: file.size });
    try {
      const info = await uploadObject(client, { connId, bucket, name, description, file }, setProgress, controller.signal);
      releaseGuard();
      onUploaded(info);
      onOpenChange(false);
    } catch (e) {
      if (controller.signal.aborted) {
        setError({ title: t(($) => $.upload.cancelled), field: null });
      } else {
        const d = describeError(e);
        setError({ title: d.title, field: d.field ?? null });
      }
    } finally {
      abort.current = null;
      setProgress(null);
    }
  };
  const showName = (tried || nameTouched) && nameProblem ? nameProblem : error?.field === "name" ? error.title : null;
  return (
    <Sheet open={open} onOpenChange={close} size="md">
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{t(($) => $.upload.title, { bucket })}</SheetTitle>
          <SheetDescription>{t(($) => $.upload.subtitle, { profile: profile.name })}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="upload-form"
            aria-label={t(($) => $.upload.formLabel)}
            className="flex flex-col gap-stack-md"
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
          >
            <Field invalid={tried && fileProblem !== null}>
              <FieldLabel>{t(($) => $.field.file)}</FieldLabel>
              <FileInput
                variant="dropzone"
                disabled={busy}
                onFilesChange={(files) => {
                  const f = files[0] ?? null;
                  setFile(f);
                  if (f && !nameTouched) setName(f.name);
                }}
              />
              {file ? <FieldDescription>{formatSize(file.size)}</FieldDescription> : null}
              {tried && fileProblem ? <FieldError match>{fileProblem}</FieldError> : null}
            </Field>
            <Field invalid={showName !== null}>
              <FieldLabel>{t(($) => $.upload.objectName)}</FieldLabel>
              <Input
                value={name}
                onValueChange={(v) => {
                  setName(v);
                  setNameTouched(true);
                }}
                disabled={busy}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
              />
              {existing.has(name) ? <FieldDescription>{t(($) => $.upload.replaces)}</FieldDescription> : null}
              {showName ? <FieldError match>{showName}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.field.description)}</FieldLabel>
              <Input value={description} onValueChange={setDescription} disabled={busy} autoComplete="off" />
            </Field>
          </form>
          {progress ? (
            <div className="mt-stack-md flex flex-col gap-stack-xs">
              <Progress label={t(($) => $.upload.part, { part: Math.min(progress.part + 1, progress.parts), parts: progress.parts })} value={progress.total === 0 ? null : (progress.sent / progress.total) * 100} showValue />
              <p className="text-caption-1 tabular-nums text-fg-muted">
                {t(($) => $.upload.stored, { sent: formatSize(progress.sent), total: formatSize(progress.total) })}
              </p>
            </div>
          ) : null}
          {error && error.field !== "name" ? (
            <p role="alert" className="mt-stack-md text-body-1 text-danger-fg">
              {error.title}
            </p>
          ) : null}
        </SheetBody>
        <SheetFooter>
          {busy ? (
            <Button appearance="secondary" onClick={() => abort.current?.abort()}>
              <Icon icon={Dismiss} /> {t(($) => $.upload.cancel)}
            </Button>
          ) : (
            <Button appearance="secondary" onClick={() => close(false)}>{t(($) => $.action.cancel, { ns: "common" })}</Button>
          )}
          <Button appearance="primary" type="submit" form="upload-form" loading={busy}>
            <Icon icon={ArrowUpload} /> {t(($) => $.upload.action)}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function ObjectPane({ bucket, object, profile, connId, client, note, sealed, onDeleted, onEdited, onLink }: { bucket: string; object: api.NatsObjectInfo; profile: ProfileRecord; connId: string; client: MightyClient; note(e: unknown): DescribedError; sealed: boolean; onDeleted(): void; onEdited(info: api.NatsObjectInfo): void; onLink(): void }) {
  const { t } = useTranslation("nats");
  const deleteObjectGate = useGateFor("nats.obj.delete", t(($) => $.refusal.deleteObject), profile);
  const notify = useContext(NoticeContext);
  const updateGate = useGateFor("nats.obj.updateMetadata", t(($) => $.refusal.editObject), profile);
  const linkGate = useGateFor("nats.obj.addLink", t(($) => $.refusal.addLink), profile);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [received, setReceived] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<DescribedError | null>(null);
  const abort = useRef<AbortController | null>(null);
  const action = useAction(note);
  useEffect(() => () => abort.current?.abort(), []);
  const download = async () => {
    const controller = new AbortController();
    abort.current = controller;
    setDownloadError(null);
    setReceived(0);
    try {
      const { blob, summary } = await downloadObject(client, { connId, bucket, name: object.name }, setReceived, controller.signal);
      saveBlob(blob, fileNameOf(object.name));
      notify({ title: t(($) => $.object.downloaded, { name: object.name }), description: formatSize(summary.size), type: "success" });
    } catch (e) {
      if (!controller.signal.aborted) setDownloadError(note(e));
    } finally {
      abort.current = null;
      setReceived(null);
    }
  };
  const link = object.link;
  return (
    <aside aria-label={t(($) => $.object.pane, { name: object.name })} className="flex w-panel-md shrink-0 flex-col gap-stack-sm overflow-auto border-s border-border-subtle px-inset-lg py-inset-md">
      <div className="flex items-center gap-inline-sm">
        <h3 className="min-w-0 truncate font-mono text-body-1-strong text-fg" title={object.name}>{object.name}</h3>
        <CopyButton value={object.name} what={t(($) => $.copy.objectName)} />
      </div>
      <p className="text-caption-1 text-fg-muted">
        <Trans t={t} i18nKey={($) => $.object.summary} values={{ size: formatSize(object.size), chunks: t(($) => $.count.chunks, { count: object.chunks }) }} components={{ ago: <Ago us={object.modifiedUs} /> }} />
      </p>
      <div className="flex flex-wrap gap-inline-sm">
        {received === null ? (
          <Button size="small" appearance="primary" onClick={() => void download()} disabled={link !== undefined && link.name === undefined}>
            <Icon icon={ArrowDownload} /> {t(($) => $.object.download)}
          </Button>
        ) : (
          <Button appearance="secondary" size="small" onClick={() => abort.current?.abort()}>
            <Icon icon={Dismiss} /> {t(($) => $.object.cancelDownload)}
          </Button>
        )}
        <Gated refusal={updateGate}>
          <Button size="small" appearance="secondary" onClick={() => setEditing(true)} disabled={sealed} title={sealed ? t(($) => $.object.sealedTitle, { bucket }) : undefined}>
            <Icon icon={Edit} /> {t(($) => $.metadata.edit)}
          </Button>
        </Gated>
        {link === undefined ? (
          <Gated refusal={linkGate}>
            <Button size="small" appearance="subtle" onClick={onLink} disabled={sealed} title={sealed ? t(($) => $.object.sealedTitle, { bucket }) : undefined}>
              <Icon icon={Link} /> {t(($) => $.link.addToIt)}
            </Button>
          </Gated>
        ) : null}
        <Gated refusal={deleteObjectGate}>
          <Button size="small" appearance="subtle" onClick={() => setDeleting(true)} disabled={received !== null || sealed}>
            <Icon icon={Delete} /> {t(($) => $.action.delete)}
          </Button>
        </Gated>
      </div>
      {received !== null ? <Progress label={t(($) => $.object.downloading)} value={object.size > 0 ? (received / object.size) * 100 : null} showValue /> : null}
      {downloadError ? <ErrorState error={downloadError} onRetry={() => void download()} /> : null}
      <DescriptionList aria-label={t(($) => $.term.info)}>
        <Fact term={t(($) => $.field.size)}>{t(($) => $.object.sizeBytes, { size: formatSize(object.size), bytes: formatCount(object.size) })}</Fact>
        <Fact term={t(($) => $.term.chunksTitle)}>{object.chunkSize ? t(($) => $.object.chunksOfUpTo, { n: formatCount(object.chunks), size: formatSize(object.chunkSize) }) : formatCount(object.chunks)}</Fact>
        <Fact term={t(($) => $.field.modified)}>{formatUs(object.modifiedUs)}</Fact>
        {object.description ? <Fact term={t(($) => $.field.description)}>{object.description}</Fact> : null}
        <Fact term={t(($) => $.term.digest)}>
          <span className="break-all font-mono">{object.digest ?? t(($) => $.value.none)}</span>
        </Fact>
        <Fact term="NUID">
          <span className="font-mono">{object.nuid}</span>
        </Fact>
        {link ? <Fact term={t(($) => $.object.linkTitle)}>{link.name ? `${link.bucket} / ${link.name}` : t(($) => $.object.wholeStore, { bucket: link.bucket })}</Fact> : null}
      </DescriptionList>
      <section aria-label={t(($) => $.field.headers)} className="flex flex-col gap-stack-xs">
        <h4 className="text-body-1-strong text-fg">{t(($) => $.field.headers)}</h4>
        {object.headers.length === 0 ? (
          <EmptyPart icon={List} title={t(($) => $.object.noHeaders)} className="px-0" />
        ) : (
          <Table aria-label={t(($) => $.object.headersTable)} size="small">
            <TableBody>
              {object.headers.map((h, i) => (
                <TableRow key={`${h.name}:${i}`}>
                  <TableCell className="font-mono">{h.name}</TableCell>
                  <TableCell className="break-all font-mono text-fg-muted">{h.value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      {Object.keys(object.metadata).length > 0 ? (
        <section aria-label={t(($) => $.field.metadata)} className="flex flex-col gap-stack-xs">
          <h4 className="text-body-1-strong text-fg">{t(($) => $.field.metadata)}</h4>
          <Table aria-label={t(($) => $.object.metadataTable)} size="small">
            <TableBody>
              {Object.entries(object.metadata).map(([k, v]) => (
                <TableRow key={k}>
                  <TableCell className="font-mono">{k}</TableCell>
                  <TableCell className="break-all font-mono text-fg-muted">{v}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
      <MetadataSheet open={editing} onOpenChange={setEditing} bucket={bucket} object={object} profileName={profile.name} connId={connId} client={client} onSaved={onEdited} />
      <ConfirmDialog
        open={deleting}
        onOpenChange={(o) => {
          setDeleting(o);
          action.clear();
        }}
        title={t(($) => $.kv.deleteTitle, { name: object.name, bucket, profile: profile.name })}
        description={t(($) => $.object.deleteDescription, { size: formatSize(object.size), chunks: t(($) => $.count.chunks, { count: object.chunks }) })}
        confirm={t(($) => $.object.deleteConfirm)}
        disabled={false}
        busy={action.busy}
        error={action.error}
        onConfirm={() =>
          void action.run(
            async () => {
              await client.nats.obj.delete({ connId, bucket, name: object.name });
              notify({ title: t(($) => $.toast.deleted, { name: object.name }), type: "success" });
            },
            () => {
              setDeleting(false);
              onDeleted();
            },
          )
        }
      />
    </aside>
  );
}

export function ObjectTab({ tab, navigate, profile, connId, client, active, useTabActions, onLive, note, openTab, go: goProp, updateProfile }: TabProps) {
  const { t } = useTranslation("nats");
  const deleteBucketGate = useGateFor("nats.obj.buckets.delete", t(($) => $.refusal.deleteObjectStore), profile);
  const editBucketGate = useGateFor("nats.obj.buckets.update", t(($) => $.refusal.editObjectStore), profile);
  const sealGate = useGateFor("nats.obj.buckets.seal", t(($) => $.refusal.sealBucket), profile);
  const linkGate = useGateFor("nats.obj.addLink", t(($) => $.refusal.addLink), profile);
  const bucket = text(tab.params["bucket"]);
  const place = useCallback(() => bucketPlace(bucket), [bucket]);
  const decoding = useViewDecoding({ client, connId, profile, updateProfile, openTab }, place);
  const notify = useContext(NoticeContext);
  const [info, setInfo] = useState<api.NatsObjBucketInfo | null>(null);
  const [list, setList] = useState<api.NatsObjListOutput | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [section, setSection] = useTabView({ tab, navigate }, OBJECT_VIEWS, "objects");
  const live = useRef<{ primary?: () => void; stop?: () => void; pause?: () => void }>({});
  const [listRef, narrow] = useNarrow();
  const [sealing, setSealing] = useState(false);
  const [linking, setLinking] = useState<{ target: string | null } | null>(null);
  const [typed, setTyped] = useState("");
  const action = useAction(note);
  const generation = useRef(0);
  const sort = useTableSort<api.NatsObjectInfo>({ tab, navigate }, "objects", {
    name: (o) => o.name,
    size: (o) => o.size,
    chunks: (o) => o.chunks,
    modified: (o) => o.modifiedUs,
    digest: (o) => o.digest,
    description: (o) => o.description,
  });
  // The store no longer exists: its view and dialogs go, and an answer still on its way is dropped.
  const [gone, setGone] = useState(false);
  const markGone = useCallback((described: DescribedError) => {
    generation.current += 1;
    setLoading(false);
    setUploading(false);
    setDeleting(false);
    setEditing(false);
    setSealing(false);
    setLinking(null);
    setInfo(null);
    setList(null);
    setError(described);
    setGone(true);
  }, []);
  // `quiet`: the auto refresh (no skeleton, the objects and the selection stay, a failure is thrown).
  const load = useCallback(async (quiet = false) => {
    if (connId === null || bucket === "") return;
    const mine = quiet ? generation.current : ++generation.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
      setGone(false);
    }
    // Only the store's info says that it is gone: the list answers NotFound for any failure to open it.
    let exists = false;
    try {
      const listing = client.nats.obj.list({ connId, bucket });
      listing.catch(() => undefined);
      const i = await client.nats.obj.buckets.info({ connId, bucket });
      exists = true;
      const l = await listing;
      if (mine !== generation.current) return;
      setInfo(i);
      setList(l);
      setSelected((s) => (s !== null && l.objects.some((o) => o.name === s) ? s : (l.objects[0]?.name ?? null)));
    } catch (e) {
      if (mine !== generation.current) return;
      const missing = !exists && isMissing(describe(e), "bucket");
      if (quiet && !missing) throw e;
      const described = note(e);
      if (missing) markGone(described);
      else setError(described);
    } finally {
      if (!quiet && mine === generation.current) setLoading(false);
    }
  }, [client, connId, bucket, note, markGone]);
  // A step to another bucket keeps this component: what was read, picked and asked of the last one
  // goes with it. An effect, not a reset while rendering: the new Watch has to mount first, which
  // takes the last one's live status off the shell.
  useEffect(() => {
    setInfo(null);
    setList(null);
    setFilter("");
    setSelected(null);
    setUploading(false);
    setDeleting(false);
    setEditing(false);
    setSealing(false);
    setLinking(null);
    action.clear();
    // `action` is new on every render: only a step to another bucket runs this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bucket]);
  useEffect(() => {
    void load();
  }, [load]);
  useReloadWhenShown(gone, active, load);
  useTabActions({
    refresh: () => void load(),
    primary: () => {
      if (section === "watch") live.current.primary?.();
      else if (info && !info.sealed) setUploading(true);
    },
    stop: () => live.current.stop?.(),
    pause: () => live.current.pause?.(),
  });
  const auto = useAutoRefresh({ kind: tab.kind, defaultMs: 0, active, enabled: connId !== null && !loading && list !== null, data: list, run: () => load(true), note });
  const objects = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (list?.objects ?? []).filter((o) => f === "" || o.name.toLowerCase().includes(f));
  }, [list, filter]);
  const names = useMemo(() => new Set((list?.objects ?? []).map((o) => o.name)), [list]);
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const total = (list?.objects ?? []).reduce((n, o) => n + o.size, 0);
  const subtitle = info
    ? [profile.name, list ? t(($) => $.object.count, { objects: t(($) => $.count.objects, { count: list.objects.length }), size: formatSize(total) }) : null, info.ttlMs !== undefined ? t(($) => $.value.ttl, { ttl: formatDuration(info.ttlMs) }) : t(($) => $.value.noTtl), t(($) => $.value.storageReplicas, { storage: info.storage, replicas: t(($) => $.count.replicas, { count: info.replicas }) }), t(($) => $.object.bytesStored, { size: formatSize(info.bytes) })].filter(Boolean).join(" · ")
    : profile.name;
  const current = list?.objects.find((o) => o.name === selected) ?? null;
  const firstUse = info !== null && list !== null && list.objects.length === 0 && !error;
  const upload = (
    <Button appearance="primary" onClick={() => setUploading(true)} disabled={!info || info.sealed}>
      <Icon icon={ArrowUpload} /> {t(($) => $.upload.action)}
    </Button>
  );
  // Beside the pane there may be no room for the digest and the description, which the pane shows.
  const wide = !narrow || current === null;
  const widths = `nats.objects${wide ? "" : ".narrow"}`;
  return (
    <Page>
      <PageHeader
        wrapActions
        title={bucket}
        adornment={
          <>
            <CopyButton value={bucket} what={t(($) => $.copy.objectStoreName)} />
            <Badge className="shrink-0" appearance="tint" variant="neutral">
              {t(($) => $.term.objectStore)}
            </Badge>
            {info?.sealed ? (
              <Badge className="shrink-0" appearance="tint" variant="warning">
                {t(($) => $.value.sealed)}
              </Badge>
            ) : null}
          </>
        }
        subtitle={subtitle}
        actions={
          <>
            <AutoRefreshControl auto={auto} />
            <Button appearance="subtle" onClick={() => void load()} loading={loading}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.action.refresh, { ns: "common" })}
            </Button>
            <Gated refusal={editBucketGate}>
              <Button appearance="secondary" onClick={() => setEditing(true)} disabled={!info || info.sealed} title={info?.sealed ? t(($) => $.object.sealedTitle, { bucket }) : undefined}>
                <Icon icon={Edit} /> {t(($) => $.object.editStore)}
              </Button>
            </Gated>
            {/* On first use the empty state has it. */}
            {firstUse && section === "objects" ? null : upload}
            <DropdownMenu>
              <DropdownMenuTrigger render={<IconButton appearance="subtle" aria-label={t(($) => $.action.more, { name: bucket })} disabled={!info} />}>
                <Icon icon={MoreHorizontal} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={info?.sealed ?? false} title={info?.sealed ? t(($) => $.object.sealedTitle, { bucket }) : undefined} {...deniedItem(linkGate)} onClick={() => setLinking({ target: null })}>
                  <Icon icon={Link} /> {t(($) => $.link.addMenu)}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={info?.sealed ?? false} title={info?.sealed ? t(($) => $.object.sealedTitle, { bucket }) : undefined} {...deniedItem(sealGate)} onClick={() => { setTyped(""); setSealing(true); }}>
                  <Icon icon={LockClosed} /> {t(($) => $.object.sealMenu)}
                </DropdownMenuItem>
                <DropdownMenuItem
                  {...deniedItem(deleteBucketGate)}
                  onClick={() => {
                    setTyped("");
                    setDeleting(true);
                  }}
                >
                  <Icon icon={Delete} /> {t(($) => $.object.deleteStoreAction)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {gone ? (
        <Gone name={bucket} onBack={() => linkTo({ openTab, ...(goProp ? { go: goProp } : {}) })({ kind: "nats.objects", params: {}, title: t(($) => $.term.objectStore) })} />
      ) : error ? (
        <div className="px-inset-lg py-inset-md">
          <ErrorState error={error} onRetry={() => void load()} onRefresh={() => void load()} />
        </div>
      ) : null}
      {!info && loading && !error ? <LoadingRows label={t(($) => $.object.loading)} /> : null}
      {info && info.description ? <p className="px-inset-lg text-body-1 text-fg-muted">{info.description}</p> : null}
      {info?.sealed ? (
        <div className="px-inset-lg">
          <Alert intent="warning">
            <AlertDescription>{t(($) => $.object.sealedNote, { ttl: info.ttlMs !== undefined ? formatDuration(info.ttlMs) : t(($) => $.value.none) })}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {info ? (
        <Tabs value={section} onValueChange={(v) => setSection(v as (typeof OBJECT_VIEWS)[number])} className="mt-stack-md flex min-h-0 flex-1 flex-col">
          <TabsList aria-label={t(($) => $.object.storeViews)} className="gap-inline-xs px-inset-lg [&_[data-slot=tabs-trigger]]:h-control-lg [&_[data-slot=tabs-trigger]]:px-inline-md [&_[data-slot=tabs-item]:first-child]:-ms-inline-md">
            <TabsTrigger value="objects" {...(list ? { count: list.objects.length, countLabel: [t(($) => $.term.objectNoun, { count: 1 }), t(($) => $.term.objectNoun, { count: 2 })] as [string, string], showZero: true } : {})}>
              {t(($) => $.term.objectsTitle)}
            </TabsTrigger>
            <TabsTrigger value="watch">{t(($) => $.term.watchTitle)}</TabsTrigger>
          </TabsList>
          <TabsContent value="objects" className="flex min-h-0 flex-1 flex-col">
            {firstUse ? null : (
              <PageBar aria-label={t(($) => $.object.filterBar)}>
                <SearchInput aria-label={t(($) => $.object.filter)} value={filter} onValueChange={setFilter} placeholder={t(($) => $.object.filterPlaceholder)} className="max-w-panel-md flex-1 font-mono" />
              </PageBar>
            )}
            {list?.truncated ? <p className="px-inset-lg py-inset-xs text-body-1 text-warning-fg">{t(($) => $.object.truncated, { n: formatCount(list.objects.length) })}{sort.active ? ` ${t(($) => $.table.sortedLoadedOnly, { ns: "common" })}` : ""}</p> : null}
            <div className={cn("flex min-h-0 flex-1", !firstUse && "mt-stack-sm border-t border-border-subtle")}>
              <div ref={listRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
                {firstUse ? (
                  <FirstUse icon={Cube} title={t(($) => $.object.none, { bucket })}>
                    {upload}
                  </FirstUse>
                ) : list !== null && objects.length === 0 && filter.trim() !== "" && !error ? (
                  <NothingFound title={t(($) => $.object.noMatch, { filter: filter.trim() })} onClear={() => setFilter("")} />
                ) : null}
                {objects.length > 0 ? (
                  <Table key={widths} aria-label={t(($) => $.term.objectsTitle)} size="small" className={gutterTable} {...columnWidths(widths)}>
                    <TableHeader>
                      <TableRow>
                        <TableHead {...sort.head("name")}>{t(($) => $.field.name)}</TableHead>
                        <TableHead align="end" {...sort.head("size")}>{t(($) => $.field.size)}</TableHead>
                        <TableHead align="end" {...sort.head("chunks")}>{t(($) => $.term.chunksTitle)}</TableHead>
                        <TableHead {...sort.head("modified")}>{t(($) => $.field.modified)}</TableHead>
                        {wide ? <TableHead {...sort.head("digest")}>{t(($) => $.term.digest)}</TableHead> : null}
                        {wide ? <TableHead {...sort.head("description")}>{t(($) => $.field.description)}</TableHead> : null}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sort.rows(objects).map((o) => (
                        <TableRow key={o.name} selected={o.name === selected}>
                          <TableCell title={o.name}>
                            <button type="button" onClick={() => setSelected(o.name)} className={cn("max-w-full cursor-pointer truncate rounded-sm text-start font-mono text-fg-link hover:underline", focusRing)}>
                              {o.name}
                            </button>
                            {o.link ? (
                              <Badge appearance="tint" variant="info" className="ms-inline-xs">
                                {t(($) => $.object.link)}
                              </Badge>
                            ) : null}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {formatSize(o.size)}
                          </TableCell>
                          <TableCell align="end" className="tabular-nums">
                            {formatCount(o.chunks)}
                          </TableCell>
                          <TableCell><Ago many us={o.modifiedUs} /></TableCell>
                          {wide ? <TableCell className="font-mono text-fg-muted">{shortDigest(o.digest)}</TableCell> : null}
                          {wide ? <TableCell className="max-w-panel-xs truncate text-fg-muted">{o.description ?? ""}</TableCell> : null}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : null}
              </div>
              {current ? (
                <ObjectPane
                  key={`${current.name}:${current.nuid}`}
                  sealed={info.sealed}
                  onEdited={(o) => {
                    setSelected(o.name);
                    void load();
                  }}
                  onLink={() => setLinking({ target: current.name })}
                  bucket={bucket}
                  object={current}
                  profile={profile}
                  connId={connId}
                  client={client}
                  note={note}
                  onDeleted={() => {
                    setSelected(null);
                    void load();
                  }}
                />
              ) : null}
            </div>
          </TabsContent>
          <TabsContent value="watch" keepMounted className="flex min-h-0 flex-1 flex-col">
            {/* Keyed: a run of another bucket is cancelled with its view. */}
            <ObjectWatchView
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
      <UploadSheet
        open={uploading}
        onOpenChange={setUploading}
        bucket={bucket}
        profile={profile}
        connId={connId}
        client={client}
        existing={names}
        onUploaded={(o) => {
          notify({ title: t(($) => $.upload.done, { name: o.name }), description: t(($) => $.upload.doneDescription, { size: formatSize(o.size), chunks: t(($) => $.count.chunks, { count: o.chunks }) }), type: "success" });
          setSelected(o.name);
          void load();
        }}
      />
      <ObjectStoreSheet
        open={editing}
        onOpenChange={setEditing}
        edit={info}
        profileName={profile.name}
        connId={connId}
        client={client}
        onCreated={(updated) => {
          notify({ title: t(($) => $.object.updatedStore, { bucket: updated.bucket }), type: "success" });
          void load();
          void reloadStreams(connId, client);
        }}
      />
      <LinkDialog
        open={linking !== null}
        onOpenChange={(o) => !o && setLinking(null)}
        bucket={bucket}
        target={linking?.target ?? null}
        connId={connId}
        client={client}
        note={note}
        onAdded={(o) => {
          notify({ title: t(($) => $.link.added, { name: o.name }), type: "success" });
          setSelected(o.name);
          void load();
        }}
      />
      <ConfirmDialog
        open={sealing}
        onOpenChange={(o) => {
          setSealing(o);
          action.clear();
        }}
        title={t(($) => $.object.sealTitle, { bucket, profile: profile.name })}
        description={t(($) => $.object.sealDescription)}
        confirm={t(($) => $.object.sealConfirm, { bucket })}
        disabled={typed !== bucket}
        busy={action.busy}
        error={action.error}
        onConfirm={() =>
          void action.run(
            async () => {
              await client.nats.obj.buckets.seal({ connId, bucket });
              notify({ title: t(($) => $.object.sealed, { bucket }), type: "success" });
            },
            () => {
              setSealing(false);
              void load();
            },
          )
        }
      >
        <ul className="list-disc ps-inset-lg text-body-1 text-fg-muted">
          <li>{t(($) => $.object.sealEffectRead)}</li>
          <li>{t(($) => $.object.sealEffectOneWay)}</li>
          <li>{t(($) => $.object.sealEffectTtl)}</li>
        </ul>
        <Field>
          <FieldLabel>{t(($) => $.toast.typeToConfirm, { name: bucket })}</FieldLabel>
          <Input value={typed} onValueChange={setTyped} className="font-mono" autoComplete="off" spellCheck={false} placeholder={bucket} />
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        open={deleting}
        onOpenChange={(o) => {
          setDeleting(o);
          action.clear();
        }}
        title={t(($) => $.object.deleteStoreTitle, { bucket, profile: profile.name })}
        description={t(($) => $.object.deleteStoreDescription, { bucket })}
        confirm={t(($) => $.object.deleteStoreConfirm)}
        disabled={typed !== bucket}
        busy={action.busy}
        error={action.error}
        onConfirm={() =>
          void action.run(
            async () => {
              await client.nats.obj.buckets.delete({ connId, bucket });
              notify({ title: t(($) => $.object.deletedStore, { bucket }), type: "success" });
            },
            () => {
              markGone({ title: t(($) => $.gone.title, { name: bucket }), kind: "NotFound", resource: "bucket" });
              void reloadStreams(connId, client);
              openTab({ kind: "nats.objects", params: {}, title: t(($) => $.term.objectStore) });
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
