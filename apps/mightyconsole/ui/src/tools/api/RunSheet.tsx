// Run {name} (DOC-39 §5.1; mockup u-start, u-data, u-bad, u-prod): which requests, in which order,
// where and with which data. What works as it is stays in closed sections that say their values.
import { type DragEvent, type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useGateFor } from "@/app/access-ui";
import type { MightyClient } from "@/app/client";
import { Fold, useFormMarks } from "@/app/form-parts";
import { describeError } from "@/app/messages";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox, CheckboxGroup } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldItem, FieldLabel, FieldLegend } from "@/components/ui/field";
import { FileInput } from "@/components/ui/file-input";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { InfoHint } from "@/components/ui/info-hint";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiRunDataPreview, ApiRunFile } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { cn } from "@/lib/cn";
import { Dismiss, Play } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import { EnvName } from "./page-parts";
import { environmentsOf } from "./profile";
import { type RunPreset, heldBack, runOrder, startRun } from "./runs";
import { NotSent, useRunStops } from "./SendStops";
import { useApiState } from "./state";
import type { DescribedError } from "../types";
import { Method, badgeOf } from "./method";

const MAX_FILE = 5 * 1024 * 1024;
const MAX_REPEATS = 1000;
const MAX_DELAY = 60_000;

export interface RunSheetProps {
  client: MightyClient;
  connId: string;
  profile: ProfileRecord;
  /** What the run is called: its folder, or the API. */
  name: string;
  folder?: string | undefined;
  /** The requests and folders it is about; null for everything. */
  among: readonly string[] | null;
  preset?: RunPreset | undefined;
  onClose(): void;
  onStarted(runId: string): void;
}

export function RunSheet({ client, connId, profile, name, folder, among, preset, onClose, onStarted }: RunSheetProps) {
  const { t } = useTranslation("api");
  const fmt = useFormat();
  const { items, prefs } = useApiState(connId);
  const writeRefused = useGateFor("api.runs.startWrite", t(($) => $.send.refusal), profile);
  const envs = environmentsOf(profile.fields);
  const [envId, setEnvId] = useState(preset?.environment && envs.some((e) => e.id === preset.environment) ? preset.environment : (prefs?.activeEnvironment ?? envs[0]?.id ?? ""));
  const env = envs.find((e) => e.id === envId);
  const stops = useRunStops(connId, profile, envId);
  const [order, setOrder] = useState<string[]>(() => {
    const all = runOrder(items, among).map((i) => i.id);
    const first = preset?.requests?.filter((id) => all.includes(id)) ?? [];
    return [...first, ...all.filter((id) => !first.includes(id))];
  });
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set(preset?.requests ? order.filter((id) => !preset.requests!.includes(id)) : []));
  const [data, setData] = useState<ApiRunFile | null>(null);
  const [preview, setPreview] = useState<ApiRunDataPreview | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [repeats, setRepeats] = useState<number | null>(preset?.iterations ?? null);
  const [delay, setDelay] = useState<number | null>(preset?.delayMs || null);
  const [stop, setStop] = useState(preset?.stopOnFailure ?? false);
  const [bodies, setBodies] = useState(preset?.keepBodies ?? prefs?.historyBodies === true);
  const [variables, setVariables] = useState(preset?.keepVariables ?? false);
  const [startsOpen] = useState({ repeats: (repeats ?? 1) !== 1 || delay !== null, results: stop || bodies || variables });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(form);
  const dragged = useRef<string | null>(null);
  const asked = useRef(0);

  const rows = order.flatMap((id) => {
    const item = items.find((i) => i.id === id);
    return item ? [{ item, held: heldBack(item, env, items, profile.fields, writeRefused === null) }] : [];
  });
  const chosen = rows.filter(({ item, held }) => held === null && !off.has(item.id)).map(({ item }) => item.id);
  const rounds = repeats ?? preview?.rows ?? 1;
  const sends = chosen.length * rounds;

  const read = async (file: ApiRunFile | null) => {
    const mine = ++asked.current;
    setData(null);
    setPreview(null);
    setDataError(null);
    if (!file) return setReading(false);
    setReading(true);
    try {
      const seen = await client.api.runs.readData({ connId, data: file });
      if (mine !== asked.current) return;
      setData(file);
      setPreview(seen);
    } catch (e) {
      if (mine === asked.current) setDataError(describeError(e).title);
    } finally {
      if (mine === asked.current) setReading(false);
    }
  };
  const choose = async (file: File | undefined) => {
    if (file && file.size > MAX_FILE) {
      asked.current++;
      setReading(false);
      setData(null);
      setPreview(null);
      return setDataError(t(($) => $.run.fileTooLarge));
    }
    await read(file ? { name: file.name, text: await file.text() } : null);
  };
  useEffect(() => {
    if (preset?.data) void read(preset.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the run it repeats
  }, []);

  const move = (id: string, to: number) => {
    const next = order.filter((x) => x !== id);
    next.splice(Math.max(0, Math.min(next.length, to)), 0, id);
    setOrder(next);
  };
  const onRowKey = (e: KeyboardEvent, id: string) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    move(id, order.indexOf(id) + (e.key === "ArrowUp" ? -1 : 1));
  };
  const onDragOver = (e: DragEvent, id: string) => {
    if (!dragged.current) return;
    e.preventDefault();
    if (dragged.current !== id) move(dragged.current, order.indexOf(id));
  };

  const errors = {
    ...(chosen.length === 0 ? { requests: t(($) => $.run.chooseOne) } : {}),
    ...(dataError ? { data: dataError } : preset?.fileAgain && !data ? { data: t(($) => $.run.fileAgain, { name: preset.fileAgain }) } : {}),
  };
  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || reading || !marks.press(errors)) return;
    setBusy(true);
    setError(null);
    try {
      const input = { environment: envId, name, folder: folder ?? null, requests: chosen, iterations: repeats, data, delayMs: delay, stopOnFailure: stop, keepBodies: bodies, keepVariables: variables };
      const run = await stops.through((said) => startRun(client, connId, { ...input, ...said }, { items, fields: profile.fields, mayWrite: writeRefused === null }), stops.hostsOf(chosen));
      if (run === null) return setBusy(false);
      onStarted(run);
      onClose();
    } catch (err) {
      const d = describeError(err);
      setError(d.code === "Conflict" ? { ...d, title: t(($) => $.run.busy) } : d);
      setBusy(false);
    }
  };

  const columns = Object.keys(preview?.first[0] ?? {});
  const cell = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  const tick = (label: string, on: boolean, set: (on: boolean) => void) => (
    <label className="flex items-center gap-inline-sm self-start text-body-1">
      <Checkbox checked={on} onCheckedChange={set} />
      {label}
    </label>
  );
  const kept = [stop ? t(($) => $.run.stops) : t(($) => $.run.goesOn), bodies ? t(($) => $.run.keepsBodies) : null, variables ? t(($) => $.run.keepsVariables) : null].filter((x) => x !== null);
  return (
    <Sheet open size="md" onOpenChange={(open) => !open && !busy && onClose()}>
      <SheetContent>
        <form ref={form} className="contents" onSubmit={(e) => void start(e)} onBlur={() => marks.settle(errors)}>
          <SheetHeader>
            <SheetTitle className="truncate" title={name}>
              {t(($) => $.run.title, { name })}
            </SheetTitle>
          </SheetHeader>
          <SheetBody className="flex flex-col gap-stack-lg">
            {env?.protected ? (
              <Alert intent="warning" data-testid="run-protected">
                <AlertTitle>{t(($) => $.run.protectedTitle, { name: env.name })}</AlertTitle>
                <AlertDescription>{t(($) => $.run.protectedLine)}</AlertDescription>
              </Alert>
            ) : writeRefused && rows.some(({ held }) => held) ? (
              <Alert intent="info">
                <AlertTitle>{t(($) => $.run.readOnlyTitle)}</AlertTitle>
                <AlertDescription>{t(($) => $.run.readOnlyLine)}</AlertDescription>
              </Alert>
            ) : null}
            <Field invalid={marks.has("requests") && chosen.length === 0}>
              <CheckboxGroup
                value={chosen}
                onValueChange={(next) => {
                  // One that is held back here keeps its tick for another environment.
                  const held = rows.filter((r) => r.held !== null && off.has(r.item.id)).map((r) => r.item.id);
                  setOff(new Set([...held, ...rows.filter((r) => r.held === null && !next.includes(r.item.id)).map((r) => r.item.id)]));
                }}
              >
                <div className="flex items-center gap-inline-xs">
                  <FieldLegend>{t(($) => $.folder.requests)}</FieldLegend>
                  <InfoHint label={t(($) => $.run.aboutOrder)}>{t(($) => $.run.orderHint)}</InfoHint>
                  <span className="ps-inline-xs text-caption-1 text-fg-muted">{t(($) => $.run.chosen, { n: chosen.length, m: rows.length })}</span>
                </div>
                <div className="max-h-panel-xs overflow-auto rounded-md border border-border-subtle">
                  {rows.map(({ item, held }) => (
                    <FieldItem
                      key={item.id}
                      draggable
                      data-request={item.id}
                      onKeyDown={(e) => onRowKey(e, item.id)}
                      onDragStart={(e) => {
                        dragged.current = item.id;
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", item.name);
                      }}
                      onDragOver={(e) => onDragOver(e, item.id)}
                      onDrop={(e) => e.preventDefault()}
                      onDragEnd={() => {
                        dragged.current = null;
                      }}
                      className="border-b border-border-subtle last:border-b-0"
                    >
                      <FieldLabel className={cn("w-full min-w-0 px-inset-sm py-inset-xs", !chosen.includes(item.id) && "text-fg-muted")}>
                        <Checkbox size="small" value={item.id} disabled={held !== null} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" />
                        <Method method={badgeOf(item) ?? "GET"} />
                        <span className="min-w-0 flex-1 truncate" title={item.name}>
                          {item.name}
                        </span>
                        {held ? <span className="shrink-0 text-caption-1 text-fg-muted">{held === "writes" ? t(($) => $.run.writes) : t(($) => $.run.hasScripts)}</span> : null}
                      </FieldLabel>
                    </FieldItem>
                  ))}
                  {rows.length === 0 ? <p className="p-inset-sm text-body-1 text-fg-muted">{t(($) => $.run.noRequests)}</p> : null}
                </div>
              </CheckboxGroup>
              {marks.has("requests") && chosen.length === 0 ? <FieldError match>{t(($) => $.run.chooseOne)}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel>{t(($) => $.request.environment)}</FieldLabel>
              <Select aria-label={t(($) => $.request.environment)} items={envs.map((e) => ({ value: e.id, label: <EnvName env={e} id={e.id} /> }))} value={envId || null} onValueChange={(id) => id && setEnvId(String(id))}>
                {envs.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    <EnvName env={e} id={e.id} />
                  </SelectItem>
                ))}
              </Select>
            </Field>
            <Field invalid={dataError !== null || marks.has("data")}>
              <FieldLabel>{t(($) => $.run.data)}</FieldLabel>
              {data && preview ? (
                <>
                  <div className="flex items-center gap-inline-sm rounded-md border border-border-subtle ps-inset-sm text-body-1" data-testid="data-file">
                    <span className="min-w-0 truncate" title={data.name}>
                      {data.name}
                    </span>
                    <span className="flex-1 shrink-0 text-caption-1 text-fg-muted">{t(($) => $.run.rows, { count: preview.rows, n: fmt.count(preview.rows) })}</span>
                    <IconButton size="small" appearance="subtle" aria-label={t(($) => $.run.removeFile)} onClick={() => void read(null)}>
                      <Icon icon={Dismiss} />
                    </IconButton>
                  </div>
                  <Table aria-label={t(($) => $.run.firstRows)} size="small" className="max-h-panel-xs">
                    <TableHeader>
                      <TableRow>
                        {columns.map((c) => (
                          <TableHead key={c}>{c}</TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {preview.first.map((r, i) => (
                        <TableRow key={i}>
                          {columns.map((c) => (
                            <TableCell key={c} className="max-w-panel-xs font-mono" title={cell(r[c])}>
                              {cell(r[c])}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </>
              ) : (
                <>
                  <FileInput accept=".csv,.json" onFilesChange={(files) => void choose(files[0])} />
                  {dataError ? (
                    <FieldError match>{dataError}</FieldError>
                  ) : preset?.fileAgain ? (
                    <FieldError match>{t(($) => $.run.fileAgain, { name: preset.fileAgain })}</FieldError>
                  ) : (
                    <FieldDescription>{t(($) => $.run.dataLine)}</FieldDescription>
                  )}
                </>
              )}
            </Field>
            <Fold open={startsOpen.repeats} title={t(($) => $.run.repeatsAndDelay)} value={[rounds === 1 ? t(($) => $.run.once) : t(($) => $.run.times, { count: rounds, n: fmt.count(rounds) }), delay ? `${fmt.count(delay)} ms` : t(($) => $.run.noDelay)].join(", ")}>
              <div className="flex gap-inline-lg">
                <Field className="w-field">
                  <FieldLabel>{t(($) => $.run.repeats)}</FieldLabel>
                  <NumberInput min={1} max={MAX_REPEATS} step={1} value={repeats} placeholder={String(preview?.rows ?? 1)} onValueChange={(n) => setRepeats(n === null ? null : Math.round(n))} />
                </Field>
                <Field className="w-field">
                  <FieldLabel>{t(($) => $.run.delay)}</FieldLabel>
                  <NumberInput min={0} max={MAX_DELAY} step={100} value={delay} placeholder="0" onValueChange={(n) => setDelay(n ? Math.round(n) : null)} />
                </Field>
              </div>
            </Fold>
            <Fold open={startsOpen.results} title={t(($) => $.run.failuresAndResults)} value={kept.join(", ")}>
              {tick(t(($) => $.run.stop), stop, setStop)}
              {tick(t(($) => $.run.keepBodies), bodies, setBodies)}
              {tick(t(($) => $.run.keepVariables), variables, setVariables)}
            </Fold>
            {error ? (
              <NotSent error={error} client={client} variables={stops.variables} />
            ) : null}
          </SheetBody>
          <SheetFooter>
            <span role="status" className="mr-auto self-center text-body-1 text-fg-muted">
              {rounds > 1 && sends > 0 ? t(($) => $.run.sends, { count: sends, n: fmt.count(sends) }) : null}
            </span>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy || reading}>
              <Icon icon={Play} /> {t(($) => $.run.go, { count: chosen.length })}
            </Button>
          </SheetFooter>
        </form>
        {stops.dialog}
      </SheetContent>
    </Sheet>
  );
}
