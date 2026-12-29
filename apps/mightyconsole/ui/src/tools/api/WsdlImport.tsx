// Import a WSDL (DOC-41 §6; mockup api-protocols s-import, s-ops, s-dtd). The server reads the files
// and gives one request per operation; what is ticked is saved here as ordinary requests. A file that
// is missing is named and never fetched, the address in the WSDL is shown and never used, and an
// operation that is there already gets a second request only when it is ticked.
import { type FormEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccessNotice, useGateFor } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiWsdlBinding, ApiWsdlOperation, ApiWsdlReadOutput, ApiWsdlRefused, ApiWsdlUnable } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { Dismiss, Document, ErrorCircle } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { upload } from "./BodyPanel";
import { folderIdOf, folderPaths } from "./FolderField";
import { environmentsOf } from "./profile";
import { reloadItems, stateOf, useApiState } from "./state";

/** The server's limits (DOC-41 §6). */
const MAX_FILES = 50;
const MAX_BYTES = 32 * 1024 * 1024;

const canAdd = (b: ApiWsdlBinding) => b.operations.some((o) => o.request);

export function WsdlImport({ client, connId, profile, onClose }: { client: MightyClient; connId: string; profile: ProfileRecord; onClose(): void }) {
  const { t, i18n } = useTranslation("api");
  const fmt = useFormat();
  const { items, prefs } = useApiState(connId);
  const envs = environmentsOf(profile.fields);
  const env = envs.find((e) => e.id === prefs?.activeEnvironment) ?? envs[0];
  const refusal = useGateFor("api.wsdl.read", t(($) => $.wsdl.title), profile);
  const [from, setFrom] = useState<"files" | "address">("files");
  const [address, setAddress] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  /** A new input after each choice: it keeps the names it was given last. Past 0 what is new takes the focus, whose place is gone. */
  const [chosen, setChosen] = useState(0);
  const [read, setRead] = useState<ApiWsdlReadOutput | null>(null);
  /** The operations are shown: every file is there, or the person went on without. */
  const [ready, setReady] = useState(false);
  const [at, setAt] = useState(0);
  const [folder, setFolder] = useState("");
  /** What the person ticked or unticked, by place in the binding. */
  const [ticks, setTicks] = useState<Record<number, boolean>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const size = (n: number) => new Intl.NumberFormat(i18n.language, { style: "unit", unit: n >= 1_048_576 ? "megabyte" : "kilobyte", maximumFractionDigits: 1 }).format(n >= 1_048_576 ? n / 1_048_576 : n / 1024);
  const paths = folderPaths(items);
  const binding = ready ? read?.bindings[at] : undefined;
  const folderId = paths.find((f) => f.path === folder.trim())?.id;
  const here = (o: ApiWsdlOperation) => (folderId === undefined ? [] : o.existing.filter((e) => e.folder === folderId));
  const ticked = (o: ApiWsdlOperation, n: number) => o.request !== undefined && (ticks[n] ?? here(o).length === 0);
  const adding = binding ? binding.operations.filter(ticked).length : 0;
  const missing = read?.missing ?? [];
  const over = files.length + (from === "address" ? 1 : 0) > MAX_FILES || files.reduce((sum, f) => sum + f.size, 0) > MAX_BYTES;
  const given = from === "files" ? files.length > 0 : address.trim() !== "";
  const source = from === "address" ? address.trim() : (files.find((f) => /\.wsdl$/i.test(f.name)) ?? files[0])?.name;
  const others = from === "address" ? files.length : files.length - 1;

  const setFilesTo = (next: File[]) => {
    setFiles(next);
    setRead(null);
    setFailed(null);
  };
  const show = (out: ApiWsdlReadOutput, n: number) => {
    const next = out.bindings[n];
    // A second import goes where the first one went.
    const known = next?.operations.flatMap((o) => o.existing).find((e) => e.folder !== undefined)?.folder;
    setAt(n);
    setTicks({});
    setFolder(folderPaths(stateOf(connId).items).find((f) => f.id === known)?.path ?? next?.folder ?? "");
  };
  const readFiles = async () => {
    const uploadIds: string[] = [];
    try {
      for (const file of files) uploadIds.push((await upload(client, connId, file)).uploadId!);
      const out = await client.api.wsdl.read({ connId, environment: env!.id, uploadIds, address: from === "address" ? address.trim() : null });
      setRead(out);
      setReady(out.refused === undefined && out.missing.length === 0);
      show(out, Math.max(0, out.bindings.findIndex(canAdd)));
    } finally {
      for (const uploadId of uploadIds) void client.api.uploads.abort({ connId, uploadId }).catch(() => undefined);
    }
  };
  const add = async (from: ApiWsdlBinding) => {
    const parent = folderId ?? (await folderIdOf(client, connId, { create: folder }))!;
    const names = new Set(items.filter((i) => i.parent === parent).map((i) => i.name));
    try {
      for (const [n, o] of from.operations.entries()) {
        if (!o.request || !ticked(o, n)) continue;
        let name = o.name;
        for (let i = 2; names.has(name); i++) name = `${[...o.name].slice(0, 190).join("")} (${i})`;
        names.add(name);
        await client.api.requests.save({ connId, request: { ...o.request, name, parent }, etag: null });
        // After a failure the button adds the rest, not these again.
        setTicks((now) => ({ ...now, [n]: false }));
      }
    } finally {
      await reloadItems(client, connId).catch(() => undefined);
    }
    onClose();
  };
  const submit = async (e: FormEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (busy || refusal || !env || (binding ? adding === 0 || folder.trim() === "" : !given || over)) return;
    setBusy(true);
    setFailed(null);
    try {
      await (binding ? add(binding) : readFiles());
    } catch (err) {
      setFailed(describeError(err).title);
    } finally {
      setBusy(false);
    }
  };

  const whyNot = ({ why, line = 1 }: ApiWsdlRefused): string => {
    switch (why) {
      case "dtd":
        return t(($) => $.wsdl.dtd, { line });
      case "notXml":
        return t(($) => $.wsdl.notXml, { line });
      case "notUtf8":
        return t(($) => $.wsdl.notUtf8);
      case "tooDeep":
        return t(($) => $.wsdl.tooDeep);
      case "tooLarge":
        return t(($) => $.wsdl.tooLarge);
      case "neither":
        return t(($) => $.wsdl.neither);
      case "noWsdl":
        return t(($) => $.wsdl.noWsdl);
    }
  };
  const unable: Record<ApiWsdlUnable, string> = {
    encoded: t(($) => $.wsdl.unable.encoded),
    wsdl2: t(($) => $.wsdl.unable.wsdl2),
    notSoap: t(($) => $.wsdl.unable.notSoap),
    noInput: t(($) => $.wsdl.unable.noInput),
    notFound: t(($) => $.wsdl.unable.notFound),
    typePart: t(($) => $.wsdl.unable.typePart),
    badName: t(($) => $.wsdl.unable.badName),
    limits: t(($) => $.wsdl.unable.limits),
    tooLarge: t(($) => $.wsdl.unable.tooLarge),
    tooLargeTogether: t(($) => $.wsdl.unable.tooLargeTogether),
  };
  const noteOf = (o: ApiWsdlOperation): string | null => {
    if (o.unable) return unable[o.unable];
    const there = here(o);
    if (there.length === 0) return null;
    return there.every((e) => e.changed) ? t(($) => $.wsdl.changed) : t(($) => $.wsdl.there);
  };
  const row = (key: string, icon: typeof Document, name: string, end: ReactNode, danger = false) => (
    <li key={key} className="flex min-h-control-md items-center gap-inline-sm px-inset-sm">
      <Icon icon={icon} size="sm" className={danger ? "text-danger-fg" : ""} />
      <span className="min-w-0 flex-1 truncate" title={name}>
        {name}
      </span>
      {end}
    </li>
  );
  const list = "flex flex-col divide-y divide-border-subtle rounded-md border border-border-subtle text-body-1";

  return (
    <Sheet open size="lg" onOpenChange={(open) => !open && !busy && onClose()}>
      <SheetContent>
        <form className="contents" onSubmit={(e) => void submit(e)}>
          <SheetHeader>
            <SheetTitle>{t(($) => $.wsdl.title)}</SheetTitle>
          </SheetHeader>
          <SheetBody className="flex flex-col gap-stack-md">
            {refusal ? <AccessNotice refusal={refusal} /> : null}
            {failed ? (
              <Alert intent="danger" data-testid="wsdl-failed">
                <AlertTitle>{binding ? t(($) => $.wsdl.notAll) : t(($) => $.wsdl.unread)}</AlertTitle>
                <AlertDescription className="wrap-anywhere">{failed}</AlertDescription>
              </Alert>
            ) : null}
            {binding && read ? (
              <>
                <div className="flex items-center gap-inline-sm rounded-md border border-border-subtle p-inset-sm text-body-1">
                  <Icon icon={Document} size="sm" />
                  <span className="min-w-0 truncate" title={source}>
                    {source}
                  </span>
                  {others > 0 ? <span className="shrink-0 text-fg-muted">{t(($) => $.wsdl.others, { count: others })}</span> : null}
                  <span className="flex-1" />
                  <Button size="small" appearance="secondary" disabled={busy} onClick={() => (setReady(false), setRead(null), setFailed(null), setChosen(chosen + 1))}>
                    {t(($) => $.wsdl.change)}
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-inline-md">
                  <Field>
                    <FieldLabel>{t(($) => $.tree.folder)}</FieldLabel>
                    <Input value={folder} onValueChange={setFolder} disabled={busy} autoComplete="off" autoFocus list="wsdl-folders" />
                    <datalist id="wsdl-folders">
                      {paths.map((f) => (
                        <option key={f.id} value={f.path} />
                      ))}
                    </datalist>
                  </Field>
                  <Field>
                    <FieldLabel>{t(($) => $.wsdl.binding)}</FieldLabel>
                    <Select aria-label={t(($) => $.wsdl.binding)} disabled={busy} items={read.bindings.map((b, n) => ({ value: String(n), label: b.soap ? `${b.name} · SOAP ${b.soap}` : b.name }))} value={String(at)} onValueChange={(v) => show(read, Number(v))}>
                      {read.bindings.map((b, n) => (
                        <SelectItem key={n} value={String(n)}>
                          {b.soap ? `${b.name} · SOAP ${b.soap}` : b.name}
                        </SelectItem>
                      ))}
                    </Select>
                  </Field>
                </div>
                <p className="text-caption-1 text-fg-muted" role="status">
                  {t(($) => $.wsdl.count, { n: adding, count: binding.operations.length })}
                </p>
                <ul className={list} data-testid="wsdl-operations">
                  {binding.operations.map((o, n) => {
                    const note = noteOf(o);
                    return (
                      <li key={n}>
                        <label className={`flex min-h-control-md items-center gap-inline-sm px-inset-sm ${o.request ? "" : "text-fg-disabled"}`}>
                          <Checkbox checked={ticked(o, n)} disabled={busy || !o.request} onCheckedChange={(v) => setTicks((now) => ({ ...now, [n]: v === true }))} />
                          <span className="min-w-0 flex-1 truncate font-mono" title={o.name}>
                            {o.name}
                          </span>
                          {note ? <span className="shrink-0 text-fg-muted">{note}</span> : null}
                        </label>
                      </li>
                    );
                  })}
                </ul>
                {binding.address ? (
                  <Alert intent="info">
                    <AlertTitle>{t(($) => $.wsdl.baseUrl)}</AlertTitle>
                    <AlertDescription className="wrap-anywhere">{t(($) => $.wsdl.notUsed, { address: binding.address })}</AlertDescription>
                  </Alert>
                ) : null}
              </>
            ) : (
              <>
                {read && !read.refused && missing.length === 0 ? (
                  <Alert intent="warning" data-testid="wsdl-nothing">
                    <AlertTitle>{t(($) => $.wsdl.nothing)}</AlertTitle>
                    <AlertDescription>{t(($) => $.wsdl.nothingLine)}</AlertDescription>
                  </Alert>
                ) : null}
                {read?.refused ? (
                  <Alert intent="danger" data-testid="wsdl-refused">
                    <AlertTitle className="wrap-anywhere">{t(($) => $.wsdl.refused, { file: read.refused.file })}</AlertTitle>
                    <AlertDescription>{whyNot(read.refused)}</AlertDescription>
                  </Alert>
                ) : null}
                <ToggleGroup aria-label={t(($) => $.wsdl.from)} value={[from]} disabled={busy} onValueChange={(v) => v[0] && (setFrom(v[0] as "files" | "address"), setRead(null), setFailed(null), setChosen(0))}>
                  <ToggleGroupItem value="files">{t(($) => $.wsdl.files)}</ToggleGroupItem>
                  <ToggleGroupItem value="address">{t(($) => $.wsdl.address)}</ToggleGroupItem>
                </ToggleGroup>
                {from === "address" ? (
                  <Field>
                    <FieldLabel>{t(($) => $.wsdl.addressLabel)}</FieldLabel>
                    <Input value={address} disabled={busy} autoFocus={chosen > 0} autoComplete="off" spellCheck={false} className="font-mono" placeholder="/services/invoices?wsdl" onValueChange={(v) => (setAddress(v), setRead(null), setFailed(null))} />
                    <FieldDescription className="wrap-anywhere">{t(($) => $.wsdl.below, { url: env?.baseUrl ?? "" })}</FieldDescription>
                  </Field>
                ) : null}
                {from === "files" || files.length > 0 || missing.length > 0 ? (
                  <FileInput key={chosen} autoFocus={chosen > 0} variant="dropzone" multiple disabled={busy} aria-label={t(($) => $.wsdl.drop)} dropLabel={t(($) => $.wsdl.drop)} chooseLabel={t(($) => $.wsdl.choose)} emptyLabel="" onFilesChange={(more) => more.length > 0 && (setFilesTo([...files, ...more]), setChosen(chosen + 1))} />
                ) : null}
                {files.length + missing.length > 0 ? (
                  <ul className={list} data-testid="wsdl-files">
                    {/* Two files may have one name: types.xsd of two folders, or an old copy, which its time tells. */}
                    {files.map((f, n) =>
                      row(
                        `file ${n}`,
                        Document,
                        f.name,
                        <>
                          {files.some((other) => other !== f && other.name === f.name) ? <span className="shrink-0 text-fg-muted">{t(($) => $.wsdl.sameName, { time: fmt.dateTime(new Date(f.lastModified)) })}</span> : null}
                          <span className="shrink-0 text-fg-muted">{size(f.size)}</span>
                          <IconButton size="small" appearance="subtle" disabled={busy} aria-label={t(($) => $.body.removeFile, { name: f.name })} onClick={() => setFilesTo(files.filter((other) => other !== f))}>
                            <Icon icon={Dismiss} />
                          </IconButton>
                        </>,
                      ),
                    )}
                    {missing.map((m) => row(`missing ${m.name}`, ErrorCircle, m.name, <span className="shrink-0 text-danger-fg">{t(($) => $.wsdl.missing)}</span>, true))}
                  </ul>
                ) : null}
                {over ? (
                  <p role="alert" className="text-body-1 text-danger-fg">
                    {t(($) => $.wsdl.limits)}
                  </p>
                ) : null}
                {missing.length > 0 ? (
                  <Alert intent="warning" data-testid="wsdl-missing">
                    <AlertTitle>{t(($) => $.wsdl.missingTitle, { count: missing.length })}</AlertTitle>
                    <AlertDescription className="wrap-anywhere">
                      {missing.slice(0, 3).map((m) => (
                        <span key={m.name} className="block">
                          {t(($) => $.wsdl.needs, { file: m.neededBy, name: m.name })}
                        </span>
                      ))}
                      {t(($) => $.wsdl.notFetched)}
                    </AlertDescription>
                  </Alert>
                ) : null}
              </>
            )}
          </SheetBody>
          <SheetFooter>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            {!binding && missing.length > 0 && read && read.bindings.length > 0 ? (
              <Button appearance="secondary" disabled={busy} onClick={() => setReady(true)}>
                {t(($) => $.wsdl.without)}
              </Button>
            ) : null}
            <Button type="submit" appearance="primary" loading={busy} disabled={refusal !== null || (binding ? adding === 0 || folder.trim() === "" : !given || over)}>
              {binding ? t(($) => $.wsdl.add, { count: adding }) : from === "files" || files.length > 0 ? t(($) => $.wsdl.read) : t(($) => $.wsdl.readAddress)}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
