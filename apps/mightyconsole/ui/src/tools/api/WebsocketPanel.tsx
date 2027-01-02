// The messages of a WebSocket request (DOC-41 §7; mockup api-protocols w-*): one in the editor, and the
// saved ones beside it. A click on a saved one puts it in the editor and sends nothing. What is in the
// editor belongs to the page and not to the request, so it stays while another part of it is open.
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Refusal, headline } from "@/app/access";
import type { MightyClient } from "@/app/client";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { CodeEditor, type CodeEditorProps } from "@/components/ui/code-editor";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ApiFileRef, ApiWebsocket, ApiWebsocketMessage } from "@/gen/api";
import { ArrowUpload, Checkmark, Delete, Edit, LockClosed, MoreHorizontal, Save, Send, Shield } from "@/lib/icons";
import type { DescribedError } from "../types";
import { FilePick, variableCompletion } from "./BodyPanel";
import { useFromWord } from "./from-word";
import { type Followed, useLiveState } from "./live";
import type { Environment } from "./profile";
import { type Said, useSendStops } from "./SendStops";
import { useVariableHover } from "./variable-hover";
import type { Given } from "./variables";
import { EMPTY, MAX_SAVED, MAX_SENT, type TextKind, type Typed, hasVariables, inFormat, isBlank, keptOf, sameMessage, typedOf, wrongWith, bytesOfText } from "./websocket";

/** The dialog that is open over the messages. */
type Asks = { kind: "save" } | { kind: "rename"; at: number } | { kind: "leave"; to: Typed };

export interface Messages {
  typed: Typed;
  setTyped(typed: Typed): void;
  /** The editor holds something that was neither sent nor saved. */
  unsent: boolean;
  /** It is this saved message. */
  same(m: Omit<Typed, "as">): boolean;
  /** What the editor holds has just left. */
  left: boolean;
  /** Says why something was not done. */
  refuse(why: string): void;
  sending: boolean;
  error: DescribedError | string | null;
  open: boolean;
  send(): Promise<void>;
  ask(what: Asks): void;
  /** Another request comes to the page: what was typed for this one goes. */
  leave(): void;
  /** The request is here: its first message goes into an empty editor. */
  start(ws: ApiWebsocket): void;
  dialogs: ReactNode;
}

/** The message in the editor and its way out. `live`: the connection of the page, open or over. */
export function useMessages({ client, connId, given, onChange, live, hosts, variables, note }: {
  client: MightyClient;
  connId: string | null;
  given: ApiWebsocket;
  onChange(given: ApiWebsocket): void;
  live: Followed | undefined;
  /** Where the connection goes, for the questions. */
  hosts: string;
  variables: readonly Given[];
  note(e: unknown): DescribedError;
}): Messages {
  const [typed, setNow] = useState<Typed | null>(null);
  // The last two: a file, and what was typed behind it.
  const [sent, setSent] = useState<readonly Typed[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<DescribedError | string | null>(null);
  // The files saved with the request: once it is saved, what comes back names them without their upload.
  const kept = useRef(new Set<string>()).current;
  for (const m of given.messages) if (m.file?.uploadId) kept.add(m.file.uploadId);
  const [asks, setAsks] = useState<Asks | null>(null);
  const stops = useSendStops({ variables });
  const state = useLiveState(live?.feed);
  const open = live !== undefined && state === "open";
  const now = useRef({ live, open });
  now.current = { live, open };
  const busy = useRef(false);
  // A question belongs to one message on one connection: it goes with either.
  useEffect(() => {
    if (!open) stops.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the connection ends
  }, [open]);
  useEffect(() => setError(null), [live]);
  const it = typed ?? EMPTY;
  const same = (m: Omit<Typed, "as">) => sameMessage(it, m, kept);
  const waits = (x: Typed) => !isBlank(x) && ![...sent, ...given.messages].some((m) => sameMessage(x, m, kept));
  // What was typed is still there behind a file.
  const unsent = typed !== null && (waits(it) || waits({ ...it, file: undefined }));

  const send = async () => {
    if (!live || !open || busy.current || connId === null) return;
    const { format, text, file } = it;
    // Of the connection it was typed for: another one, or another request, never gets it nor its error.
    const current = () => now.current.live === live;
    let listed: ReturnType<Followed["sends"]> | undefined;
    const call = ({ answers }: Said) => {
      listed = live.sends();
      return client.api.live.message({ connId, liveId: live.liveId, text: file ? "" : text, format, ...(file ? { uploadId: file.uploadId! } : {}), ...(answers ? { answers } : {}) });
    };
    try {
      const wrong = wrongWith(it);
      setError(wrong);
      if (wrong !== null) return;
      busy.current = true;
      setSending(true);
      if ((await stops.through(call, hosts, () => current() && now.current.open)) === null) return;
      const written = !file && hasVariables(text);
      const binary = format !== "text" && !written;
      const bytes = file ? file.size : (bytesOfText(format, text) ?? text.length);
      // Base64 may be written on several lines, and the list reads it from any place.
      listed?.({ text: file ? "" : binary ? inFormat(it, "base64").text.replace(/\s+/g, "") : text, bytes, ...(binary ? { binary } : {}), ...(file ? { file: file.fileName } : {}), ...(written ? { asWritten: format } : {}) });
      if (current()) setSent((was) => [it, ...was].slice(0, 2));
    } catch (e) {
      if (!current()) return;
      const said = note(e);
      setError(said.field === "vaults" ? t(($) => $.websocket.vaults) : said.field === "uploadId" && file ? t(($) => $.websocket.fileAgain, { name: file.fileName }) : said);
      // The file is gone from the server: the editor asks for it again.
      if (said.field === "uploadId" && file) setNow((was) => (was?.file === file ? { ...was, file: { fileName: file.fileName, size: file.size } } : was));
    } finally {
      busy.current = false;
      setSending(false);
    }
  };
  const { t } = useTranslation("api");
  const setTyped = (next: Typed) => (setNow(next), setError(null));
  const change = (messages: ApiWebsocketMessage[]) => onChange({ ...given, messages });

  return {
    typed: it,
    setTyped,
    unsent,
    same,
    left: open && !sending && sent[0] === typed,
    refuse: setError,
    sending,
    error,
    open,
    send,
    ask: (what) => (what.kind === "leave" && !unsent ? setTyped(what.to) : setAsks(what)),
    leave: () => {
      stops.cancel();
      setNow(null);
      setSent([]);
      setError(null);
      setAsks(null);
    },
    start: (ws) => setNow((was) => was ?? (ws.messages[0] ? typedOf(ws.messages[0]) : null)),
    dialogs: (
      <>
        {stops.dialog}
        {asks?.kind === "save" || asks?.kind === "rename" ? (
          <NameDialog
            messages={given.messages}
            at={asks.kind === "rename" ? asks.at : null}
            typed={it}
            onClose={() => setAsks(null)}
            onDone={(name, group) => {
              const named = { name, ...(group ? { group } : {}) };
              change(asks.kind === "rename" ? given.messages.map(({ name: _n, group: _g, ...m }, i) => (i === asks.at ? { ...m, ...named } : given.messages[i]!)) : [...given.messages, { ...named, ...keptOf(it) }]);
              setAsks(null);
            }}
          />
        ) : null}
        <AlertDialog open={asks?.kind === "leave"} onOpenChange={(o) => !o && setAsks(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => $.websocket.leaveTitle)}</AlertDialogTitle>
              <AlertDialogDescription>{t(($) => $.websocket.leaveLine)}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t(($) => $.auth.cancel)}</AlertDialogCancel>
              <AlertDialogAction
                appearance="danger"
                onClick={() => {
                  if (asks?.kind === "leave") setTyped(asks.to);
                  setAsks(null);
                }}
              >
                {t(($) => $.websocket.leave)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    ),
  };
}

const bytesIn = (messages: readonly { text: string }[]) => messages.reduce((n, m) => n + new TextEncoder().encode(m.text).length, 0);

/** A saved message's name and group: of a new one, or of the one at `at`. */
function NameDialog({ messages, at, typed, onClose, onDone }: { messages: readonly ApiWebsocketMessage[]; at: number | null; typed: Typed; onClose(): void; onDone(name: string, group: string): void }) {
  const { t } = useTranslation("api");
  const [name, setName] = useState(at === null ? "" : messages[at]!.name);
  const [group, setGroup] = useState(at === null ? "" : (messages[at]!.group ?? ""));
  const groups = [...new Set(messages.flatMap((m) => m.group ?? []))];
  const full = at !== null ? null : messages.length >= MAX_SAVED ? t(($) => $.websocket.most, { most: MAX_SAVED }) : bytesIn([...messages, keptOf(typed)]) > MAX_SENT ? t(($) => $.websocket.mostText) : null;
  const good = name.trim() !== "" && full === null;
  return (
    <Dialog open size="sm" onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (good) onDone(name.trim(), group.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>{at === null ? t(($) => $.websocket.saveTitle) : t(($) => $.websocket.renameTitle)}</DialogTitle>
            <DialogDescription>{t(($) => $.websocket.saveLine)}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Field>
              <FieldLabel>{t(($) => $.tree.name)}</FieldLabel>
              <Input autoComplete="off" maxLength={200} value={name} onValueChange={setName} />
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.websocket.group)}</FieldLabel>
              <Combobox<string> aria-label={t(($) => $.websocket.group)} items={groups} value={groups.includes(group) ? group : null} inputValue={group} onInputValueChange={(typed, { reason }) => (typed !== "" || reason === "input-change" || reason === "input-clear" || reason === "clear-press") && setGroup(typed.slice(0, 200))} emptyMessage={group.trim() === "" ? undefined : t(($) => $.websocket.newGroup)}>
                {(g: string) => (
                  <ComboboxItem key={g} value={g}>
                    {g}
                  </ComboboxItem>
                )}
              </Combobox>
            </Field>
            {full ? (
              <p role="alert" className="text-body-1 text-danger-fg">
                {full}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button appearance="secondary" onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" disabled={!good}>
              {at === null ? t(($) => $.websocket.add) : t(($) => $.websocket.apply)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function WebsocketPanel({ client, connId, given, onChange, messages, to, refused, refusal, variables, vaults, onSubmit, onBusy }: {
  client: MightyClient;
  connId: string;
  given: ApiWebsocket;
  onChange(given: ApiWebsocket): void;
  messages: Messages;
  /** The environment of the open connection, which is not always the one chosen now. */
  to: Environment | undefined;
  /** Why this person may not connect. */
  refused: Refusal | null;
  /** An error with a way out of it. */
  refusal(error: DescribedError): ReactNode;
  variables: readonly Given[];
  vaults: readonly string[];
  /** Ctrl+Enter in the editor. */
  onSubmit(): void;
  /** As of FilePick. */
  onBusy(more: 1 | -1): void;
}) {
  const { t } = useTranslation("api");
  const { typed, setTyped, open, sending, error } = messages;
  const hover = useVariableHover(variables);
  const unmark = useRef<{ dispose(): void } | null>(null);
  const onReady = useCallback<NonNullable<CodeEditorProps["onEditorReady"]>>(
    (of, monaco) => {
      hover(of, monaco);
      // A message is often one long line: it goes on below, not out of sight.
      of.updateOptions({ wordWrap: "on" });
      // Anything may be sent: what is not JSON is no error here, only not coloured.
      const model = of.getModel();
      const clear = () => model && monaco.editor.getModelMarkers({ resource: model.uri, owner: "json" }).length > 0 && monaco.editor.setModelMarkers(model, "json", []);
      unmark.current?.dispose();
      // After the event: Monaco forgets a change made while it tells of one.
      unmark.current = monaco.editor.onDidChangeMarkers(() => queueMicrotask(clear));
    },
    [hover],
  );
  useEffect(() => () => unmark.current?.dispose(), []);
  const id = useId();
  const from = useFromWord();
  const about = useRef(from);
  about.current = from;
  const completion = useMemo(() => variableCompletion(variables, (g) => [g.value, about.current(g)].filter(Boolean).join(" · "), vaults), [variables, vaults]);
  const kinds = [
    { value: "json", label: "JSON" },
    { value: "xml", label: "XML" },
    { value: "plaintext", label: t(($) => $.websocket.plain) },
    { value: "binary", label: t(($) => $.websocket.binary) },
  ];
  const binary = typed.format !== "text";
  const inFile = typed.file !== undefined;
  /** A file came or went, and with it the control that had the focus. */
  const take = ([file]: ApiFileRef[]) => {
    setTyped({ ...typed, file: file ?? null });
    const at = document.activeElement;
    if (at === document.body || picker.current?.contains(at)) mode.current?.focus();
  };
  const setKind = (kind: string) => {
    if (kind === "binary") return setTyped(inFormat(typed, typed.format === "base64" ? "base64" : "hex"));
    const next = inFormat(typed, "text");
    if (next) setTyped({ ...next, as: kind as TextKind });
    else messages.refuse(t(($) => $.websocket.notText));
  };
  const mode = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const why = refused ? (
    <span className="flex items-center gap-inline-xs" data-testid="may-not-connect">
      <Icon icon={LockClosed} size="sm" /> {headline(refused)}
    </span>
  ) : (
    t(($) => $.websocket.first)
  );
  return (
    <div ref={panel} className="flex flex-col gap-stack-sm">
      <div className="flex flex-wrap items-center gap-inline-md">
        <Select size="small" className="w-auto" aria-label={t(($) => $.websocket.kind)} items={kinds} value={binary ? "binary" : typed.as} onValueChange={(v) => v && setKind(String(v))}>
          {kinds.map((k) => (
            <SelectItem key={k.value} value={k.value}>
              {k.label}
            </SelectItem>
          ))}
        </Select>
        {binary && !inFile ? (
          <ToggleGroup aria-label={t(($) => $.websocket.encoding)} size="small" value={[typed.format]} onValueChange={(v) => v[0] && setTyped(inFormat(typed, v[0] === "base64" ? "base64" : "hex"))}>
            <ToggleGroupItem value="hex">Hex</ToggleGroupItem>
            <ToggleGroupItem value="base64">Base64</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        {binary ? (
          <Button ref={mode} size="small" appearance="subtle" onClick={() => setTyped(inFile ? (({ file: _f, ...rest }) => rest)(typed) : { ...typed, file: null })}>
            {inFile ? <Icon icon={Edit} /> : <Icon icon={ArrowUpload} />} {inFile ? t(($) => $.websocket.typeInstead) : t(($) => $.websocket.fromFile)}
          </Button>
        ) : null}
        <span className="ms-auto flex min-w-0 items-center gap-inline-md">
        {/* A list that is held, as while a message is open in it, does not show it yet. */}
        <span role="status" className="flex items-center gap-inline-xs text-caption-1 text-fg-muted" data-testid="message-left">
          {messages.left ? (
            <>
              <Icon icon={Checkmark} size="sm" /> {t(($) => $.live.sent)}
            </>
          ) : null}
        </span>
        <span className={`flex items-center gap-inline-xs text-caption-1 ${open && to?.protected ? "text-danger-fg" : "text-fg-muted"}`} data-testid="sends-to" id={id}>
          {open && to ? (
            <>
              {to.protected ? <Icon icon={Shield} size="sm" label={t(($) => $.env.protected)} /> : null}
              {t(($) => $.websocket.sendsTo, { name: to.name })}
            </>
          ) : (
            why
          )}
        </span>
        <Button size="small" appearance={open ? "primary" : "secondary"} disabled={!open} focusableWhenDisabled aria-describedby={id} loading={sending} onClick={() => void messages.send()}>
          <Icon icon={Send} /> {t(($) => $.websocket.send)}
        </Button>
        </span>
      </div>
      {/* Above the editor: below it the panel would have to be scrolled to read it. */}
      {error === null ? null : typeof error !== "string" && error.field?.startsWith("variables.") ? (
        refusal(error)
      ) : (
        <p role="alert" className="text-caption-1 wrap-anywhere text-danger-fg" data-testid="message-error">
          {typeof error === "string" ? error : error.title}
        </p>
      )}
      <div className="flex flex-wrap items-stretch gap-inline-lg gap-y-stack-md">
        <div ref={picker} className="flex min-w-0 grow-3 basis-panel-sm flex-col gap-stack-xs">
          {inFile ? (
            <FilePick key={typed.file ? `${typed.file.fileName} ${typed.file.size}` : ""} onBusy={onBusy} client={client} connId={connId} files={typed.file ? [typed.file] : []} onFiles={take} label={t(($) => $.websocket.chooseFile)} most={{ bytes: MAX_SENT, line: t(($) => $.websocket.tooLarge) }} />
          ) : (
            <CodeEditor aria-label={t(($) => $.websocket.message)} language={binary ? "plaintext" : typed.as} value={typed.text} onValueChange={(text) => setTyped({ ...typed, text })} className="min-h-panel-xs flex-1" completion={completion} onEditorReady={onReady} onSubmit={onSubmit} />
          )}
        </div>
        <SavedMessages given={given} onChange={onChange} messages={messages} onPick={(list) => list.offsetTop > picker.current!.offsetTop && panel.current?.scrollIntoView?.({ block: "start" })} />
      </div>
    </div>
  );
}

/** The request's saved messages, by group in the order they came. */
function SavedMessages({ given, onChange, messages: { typed, same, ask }, onPick }: { given: ApiWebsocket; onChange(given: ApiWebsocket): void; messages: Messages; /** Where the list stands below the editor, the editor comes back into view. */ onPick(list: HTMLElement): void }) {
  const { t } = useTranslation("api");
  const list = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  // After a removal the focus goes to the row that took its place.
  const focusAt = useRef<number | null>(null);
  const groups = new Map<string, number[]>([["", []]]);
  given.messages.forEach((m, n) => groups.set(m.group ?? "", [...(groups.get(m.group ?? "") ?? []), n]));
  const order = [...groups.values()].flat();
  useEffect(() => {
    const at = focusAt.current;
    if (at === null) return;
    focusAt.current = null;
    const rows = list.current?.querySelectorAll<HTMLElement>("[data-message]") ?? [];
    (rows[Math.min(at, rows.length - 1)] ?? add.current)?.focus();
  }, [given.messages]);
  const row = (n: number) => {
    const m = given.messages[n]!;
    const here = same(m);
    return (
      <li key={n} className="flex min-w-0 items-center">
        <Button size="small" appearance="subtle" data-message={n} aria-current={here || undefined} title={m.name} className={`min-w-0 flex-1 justify-start ${here ? "bg-accent-subtle" : ""}`} onClick={(e) => (ask({ kind: "leave", to: typedOf(m) }), onPick(e.currentTarget.closest("section")!))}>
          <span className="truncate">{m.name}</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.websocket.more, { name: m.name })} />}>
            <Icon icon={MoreHorizontal} />
          </DropdownMenuTrigger>
          <DropdownMenuContent aria-label={t(($) => $.websocket.more, { name: m.name })}>
            <DropdownMenuItem disabled={here} onClick={() => onChange({ ...given, messages: given.messages.map(({ file: _f, ...x }, i) => (i === n ? { ...x, ...keptOf(typed) } : given.messages[i]!)) })}>
              <Icon icon={Save} /> {t(($) => $.websocket.replace)}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => ask({ kind: "rename", at: n })}>
              <Icon icon={Edit} /> {t(($) => $.websocket.rename)}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                focusAt.current = order.indexOf(n);
                onChange({ ...given, messages: given.messages.filter((_, i) => i !== n) });
              }}
            >
              <Icon icon={Delete} /> {t(($) => $.websocket.delete)}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </li>
    );
  };
  return (
    <section aria-label={t(($) => $.websocket.saved)} className="flex min-w-0 grow basis-panel-xs flex-col gap-stack-xs">
      <div className="flex flex-wrap items-center gap-inline-sm">
        <h3 className="flex-1 text-caption-1-strong whitespace-nowrap text-fg-muted">{t(($) => $.websocket.saved)}</h3>
        <Button ref={add} size="small" appearance="subtle" disabled={isBlank(typed)} onClick={() => ask({ kind: "save" })}>
          <Icon icon={Save} /> {t(($) => $.websocket.save)}
        </Button>
      </div>
      {given.messages.length === 0 ? (
        <p className="text-caption-1 text-fg-muted">{t(($) => $.websocket.noneSaved)}</p>
      ) : (
        <div ref={list} className="flex max-h-panel-sm flex-col gap-stack-xs overflow-y-auto">
          {[...groups].map(([group, at]) =>
            at.length === 0 ? null : (
              <div key={group} className="flex flex-col">
                {group ? (
                  <h4 className="truncate px-inline-sm text-caption-1 text-fg-muted" title={group}>
                    {group}
                  </h4>
                ) : null}
                <ul aria-label={group || t(($) => $.websocket.saved)}>{at.map(row)}</ul>
              </div>
            ),
          )}
        </div>
      )}
    </section>
  );
}

