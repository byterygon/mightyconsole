// A container's Files, read only (TSK-81 batch 4c, mockup frame docker-files, DOC-21 Open question
// 45 q): a folder at a time from `docker.containers.files.list`, which reads the folder's tar
// headers through `/containers/{id}/archive` (no shell in the image needed, stopped containers
// too). The path bar goes back up; a folder opens, a symlink goes to its target, a file opens in
// the preview beside (text up to 1 MiB in Monaco, read only, with Copy). A file or a folder
// downloads as the .tar Docker makes of it. A listing stops at 2,000 entries or 64 MiB read and
// says so. Nothing is ever written to the container.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type SortTab, columnWidths, useTableSort } from "@/app/table-prefs";
import { liveTimeout } from "@/app/client";
import { CopyButton, LinkButton, PageBar, PageFooter, gutterTable } from "@/app/page";
import { EmptyPart, ErrorState, LoadingRows } from "@/app/states";
import * as api from "@/gen/api";
import type { FileEntry, FileKind, FileReadOutput, FilesListOutput } from "@/gen/api";
import { ArrowDownload, Document, Folder, Link } from "@/lib/icons";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import type { DescribedError, TabProps } from "../types";
import { formatBytes, formatCreated } from "./format";

/** `/app/media` + `logo.png`. */
export function joinPath(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

/** `/app/media/../x/./y` as `/app/x/y`; never above `/`. */
export function normalPath(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/** Where a symlink in `dir` points: its target, absolute or relative to `dir`. */
export function resolveLink(dir: string, target: string): string {
  return normalPath(target.startsWith("/") ? target : `${dir}/${target}`);
}

/** The path bar's steps: `/`, `/app`, `/app/media`. */
export function pathSteps(path: string): { label: string; path: string }[] {
  const parts = normalPath(path).split("/").filter(Boolean);
  return [{ label: "/", path: "/" }, ...parts.map((p, i) => ({ label: p, path: `/${parts.slice(0, i + 1).join("/")}` }))];
}

/** `drwxr-xr-x` from the kind and the permission bits (set-id and sticky bits as `ls` shows them). */
export function modeText(kind: FileKind, mode: number): string {
  const type = kind === "dir" ? "d" : kind === "symlink" ? "l" : kind === "other" ? "?" : "-";
  const bits = ["r", "w", "x", "r", "w", "x", "r", "w", "x"].map((c, i) => ((mode >> (8 - i)) & 1 ? c : "-"));
  const special = (at: number, bit: number, set: string, unset: string) => {
    if (mode & bit) bits[at] = bits[at] === "x" ? set : unset;
  };
  special(2, 0o4000, "s", "S");
  special(5, 0o2000, "s", "S");
  special(8, 0o1000, "t", "T");
  return type + bits.join("");
}

/** The Monaco language of a preview by the file's name. */
export function previewLanguage(name: string): "json" | "yaml" | "plaintext" {
  if (/\.json$/i.test(name)) return "json";
  if (/\.ya?ml$/i.test(name)) return "yaml";
  return "plaintext";
}

const baseName = (path: string) => (path === "/" ? "root" : (path.split("/").filter(Boolean).pop() ?? "root"));

export interface FilesPanelProps extends Pick<TabProps, "client" | "connId" | "note" | "useTabActions">, SortTab {
  container: string;
}

type Preview = { path: string; entry: FileEntry } & ({ state: "loading" } | { state: "ready"; out: FileReadOutput } | { state: "error"; error: DescribedError });

export function FilesPanel({ client, connId, note, useTabActions, container, tab, navigate }: FilesPanelProps) {
  const [path, setPath] = useState("/");
  const [list, setList] = useState<FilesListOutput | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [downloading, setDownloading] = useState<{ path: string; bytes: number; cancel(): void } | null>(null);
  const generation = useRef(0);
  const pathRef = useRef(path);
  pathRef.current = path;
  const { t } = useTranslation("docker");
  const sort = useTableSort<FileEntry>({ tab, navigate }, "files", {
    name: (e) => e.name,
    size: (e) => (e.kind === "dir" ? null : e.size),
    mode: (e) => modeText(e.kind, e.mode),
    modified: (e) => e.mtimeMs,
  });

  const show = useCallback(
    async (file: string, entry: FileEntry) => {
      if (connId === null) return;
      setPreview({ path: file, entry, state: "loading" });
      try {
        const out = await client.docker.containers.files.read({ connId, id: container, path: file });
        setPreview((p) => (p?.path === file ? { path: file, entry, state: "ready", out } : p));
      } catch (e) {
        const d = note(e);
        setPreview((p) => (p?.path === file ? { path: file, entry, state: "error", error: d } : p));
      }
    },
    [client, connId, container, note],
  );

  const open = useCallback(
    async (next: string) => {
      if (connId === null) return;
      const mine = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const out = await client.docker.containers.files.list({ connId, id: container, path: next });
        if (mine !== generation.current) return;
        // A symlink to a folder lists the folder; to a file, the file opens beside the parent.
        if (out.kind === "symlink" && out.linkTarget) {
          const parent = normalPath(`${next}/..`);
          void open(resolveLink(parent, out.linkTarget));
          return;
        }
        if (out.kind !== "dir") {
          const parent = normalPath(`${next}/..`);
          if (parent !== pathRef.current) void open(parent);
          const name = baseName(next);
          void show(next, { name, kind: out.kind, size: 0, mode: 0, mtimeMs: 0 });
          return;
        }
        setPath(out.path);
        setList(out);
      } catch (e) {
        if (mine === generation.current) setError(note(e));
      } finally {
        if (mine === generation.current) setLoading(false);
      }
    },
    [client, connId, container, note, show],
  );

  useEffect(() => {
    setPreview(null);
    void open("/");
  }, [open]);
  useTabActions({ refresh: () => void open(path) });

  const download = async (target: string) => {
    if (connId === null) return;
    const call = client.docker.containers.files.download({ connId, id: container, path: target, streamId: crypto.randomUUID() }, liveTimeout(api.procedures.docker.containers.files.download));
    let cancelled = false;
    setDownloading({
      path: target,
      bytes: 0,
      cancel: () => {
        cancelled = true;
        call.cancel();
      },
    });
    const parts: Uint8Array[] = [];
    let bytes = 0;
    try {
      for await (const chunk of call.chunks()) {
        parts.push(chunk);
        bytes += chunk.byteLength;
        setDownloading((d) => (d ? { ...d, bytes } : d));
      }
      await call.result;
      const url = URL.createObjectURL(new Blob(parts as BlobPart[], { type: "application/x-tar" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${baseName(target)}.tar`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (!cancelled) setError(note(e));
    } finally {
      setDownloading(null);
    }
  };

  const ordered = sort.rows(list?.entries ?? []);
  const entries = [...ordered.filter((e) => e.kind === "dir"), ...ordered.filter((e) => e.kind !== "dir")];
  const activate = (entry: FileEntry) => {
    const full = joinPath(path, entry.name);
    if (entry.kind === "dir") {
      setPreview(null);
      void open(full);
    } else if (entry.kind === "symlink" && entry.linkTarget) void open(resolveLink(path, entry.linkTarget));
    else void show(full, entry);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar aria-label={t(($) => $.files.path)} className="pb-stack-sm">
        <nav aria-label={t(($) => $.files.folder)} className="flex min-w-0 flex-wrap items-center gap-inline-xs font-mono text-code">
          {pathSteps(path).map((step, i, all) => (
            <span key={step.path} className="flex items-center gap-inline-xs">
              {i > 1 ? <span className="text-fg-muted">/</span> : null}
              {i === all.length - 1 ? (
                <span aria-current="location" className="text-fg">
                  {step.label}
                </span>
              ) : (
                <LinkButton
                  className="font-mono text-code"
                  onClick={() => {
                    setPreview(null);
                    void open(step.path);
                  }}
                >
                  {step.label}
                </LinkButton>
              )}
            </span>
          ))}
        </nav>
        <CopyButton value={path} what={t(($) => $.files.pathWhat)} />
        <span className="flex-1" />
        <span className="text-body-1 text-fg-muted">{t(($) => $.files.readOnly)}</span>
        {downloading ? (
          <Button appearance="subtle" size="small" onClick={downloading.cancel}>
            {t(($) => $.files.cancel, { bytes: formatBytes(downloading.bytes) })}
          </Button>
        ) : (
          <Button appearance="secondary" size="small" disabled={list === null} onClick={() => void download(path)}>
            <Icon icon={ArrowDownload} /> {t(($) => $.files.downloadFolder)}
          </Button>
        )}
      </PageBar>
      <div className="flex min-h-0 flex-1 border-t border-border-subtle">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {error ? (
            <div className="px-inset-lg pt-stack-md">
              <ErrorState error={error} onRetry={() => void open(path)} />
            </div>
          ) : null}
          {loading && list === null ? <LoadingRows label={t(($) => $.files.reading)} /> : null}
          {list !== null && entries.length === 0 && !error ? <EmptyPart icon={Folder} title={t(($) => $.files.empty)} className="px-inset-lg" /> : null}
          {entries.length > 0 ? (
            <Table aria-label={t(($) => $.files.table)} size="small" className={cn("min-h-0 flex-1", gutterTable)} {...columnWidths("docker.files")}>
              <TableHeader>
                <TableRow>
                  <TableHead {...sort.head("name")}>{t(($) => $.column.name)}</TableHead>
                  <TableHead align="end" {...sort.head("size")}>{t(($) => $.column.size)}</TableHead>
                  <TableHead {...sort.head("mode")}>{t(($) => $.column.mode)}</TableHead>
                  <TableHead {...sort.head("modified")}>{t(($) => $.column.modified)}</TableHead>
                  <TableHead align="end" resizable={false}>
                    <span className="sr-only">{t(($) => $.column.actions)}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => {
                  const full = joinPath(path, entry.name);
                  const picked = preview?.path === full;
                  return (
                    <TableRow key={entry.name} selected={picked}>
                      <TableCell className="max-w-panel-sm">
                        <button type="button" className={cn("flex min-w-0 items-center gap-inline-sm rounded-sm text-start text-fg hover:underline", focusRing)} onClick={() => activate(entry)}>
                          <Icon icon={entry.kind === "dir" ? Folder : entry.kind === "symlink" ? Link : Document} className="shrink-0 text-fg-muted" />
                          <span className="truncate">{entry.name}</span>
                          {entry.linkTarget ? <span className="truncate font-mono text-code text-fg-muted">→ {entry.linkTarget}</span> : null}
                        </button>
                      </TableCell>
                      <TableCell align="end" className="whitespace-nowrap tabular-nums">
                        {entry.kind === "dir" ? <span className="text-fg-muted">—</span> : formatBytes(entry.size)}
                      </TableCell>
                      <TableCell className="font-mono text-code text-fg-muted">{modeText(entry.kind, entry.mode)}</TableCell>
                      <TableCell className="whitespace-nowrap text-fg-muted">{formatCreated(entry.mtimeMs / 1000)}</TableCell>
                      <TableCell align="end">
                        {entry.kind === "file" ? (
                          <IconButton size="small" appearance="subtle" aria-label={t(($) => $.files.download, { name: entry.name })} title={t(($) => $.files.downloadTar, { name: entry.name })} disabled={downloading !== null} onClick={() => void download(full)}>
                            <Icon icon={ArrowDownload} />
                          </IconButton>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : null}
          <PageFooter>
            <span className="shrink-0">
              {list ? t(($) => $.files.entries, { count: entries.length }) : ""}
              {list?.truncated === "entries" ? ` · ${t(($) => $.files.stoppedEntries)}` : list?.truncated === "bytes" ? ` · ${t(($) => $.files.stoppedBytes)}` : ""}
              {list?.truncated && sort.active ? ` · ${t(($) => $.table.sortedLoadedOnly, { ns: "common" })}` : ""}
            </span>
            <span className="flex-1" />
            <span className="truncate" title={t(($) => $.files.tarTitle)}>
              {t(($) => $.files.tarNote)}
            </span>
          </PageFooter>
        </div>
        {preview ? (
          <aside aria-label={t(($) => $.files.preview, { name: preview.entry.name })} className="flex w-panel-pane max-w-1/2 min-w-0 shrink-0 flex-col gap-stack-sm overflow-auto border-s border-border-subtle px-inset-md py-inset-md">
            <div className="flex flex-col gap-stack-xs">
              <h3 className="truncate text-body-1-strong text-fg">{preview.entry.name}</h3>
              <p className="text-caption-1 text-fg-muted">
                {preview.state === "ready"
                  ? `${formatBytes(preview.out.size)} · ${preview.out.text !== undefined ? t(($) => $.files.text) : preview.out.tooLarge ? t(($) => $.files.tooLarge) : t(($) => $.files.binary)}`
                  : preview.state === "loading"
                    ? t(($) => $.files.loading)
                    : ""}
              </p>
            </div>
            {preview.state === "error" ? <ErrorState error={preview.error} onRetry={() => void show(preview.path, preview.entry)} /> : null}
            {preview.state === "ready" && preview.out.text !== undefined ? (
              <CodeEditor aria-label={t(($) => $.files.readOnlyName, { name: preview.entry.name })} language={previewLanguage(preview.entry.name)} value={preview.out.text} readOnly lineNumbers rows={20} />
            ) : null}
            {preview.state === "ready" && preview.out.text === undefined ? (
              <p className="text-body-1 text-fg-muted">{preview.out.tooLarge ? t(($) => $.files.tooLargeText) : t(($) => $.files.notText)}</p>
            ) : null}
            <div className="flex items-center gap-inline-md">
              <Button appearance="secondary" size="small" disabled={downloading !== null} onClick={() => void download(preview.path)}>
                <Icon icon={ArrowDownload} /> {t(($) => $.files.downloadOne)}
              </Button>
              {preview.state === "ready" && preview.out.text !== undefined ? <CopyButton value={preview.out.text} what={t(($) => $.files.textWhat)} /> : null}
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
