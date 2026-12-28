// A `.env` or netrc file dropped on my variables (DOC-40 §4.7; mockup api-auth i-drop to i-bad). The
// server reads the text and keeps nothing: what is in it is looked at first, name by name. A name
// that looks like a secret goes to my secrets, one that would hide another value is not ticked. Each
// netrc login whose host is one of the API's becomes a Basic method of mine.
import { type FormEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FileInput } from "@/components/ui/file-input";
import { Select, SelectItem } from "@/components/ui/select";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ApiEnvVariable, ApiMineSecret, ApiNetrcLogin } from "@/gen/api";
import { useFromWord } from "./from-word";
import { type Environment, mySchemeSecret } from "./profile";
import { secretField } from "./secrets";
import { EVERY, type Given, type Values } from "./variables";

type Keep = "mine" | "secret" | "every";
interface EnvRow extends ApiEnvVariable {
  on: boolean;
  keep: Keep;
  hides: Given | undefined;
}
interface LoginRow extends ApiNetrcLogin {
  on: boolean;
}
type Read = { kind: "env"; file: string; rows: EnvRow[]; unread: number[] } | { kind: "netrc"; file: string; rows: LoginRow[] };

/** The server's limit of a dropped file. */
const MAX_FILE = 1024 * 1024;
const isNetrc = (text: string) => /^\s*(#.*\n\s*)*(machine|default|macdef)\s/.test(text);
/** A method's name of a host: `api.example.org` as `api-example-org`. */
export const methodOfHost = (host: string) => host.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "netrc";

export function VariableImport({ client, connId, env, envs, given, variables, onVariables, onSecrets, onClose }: {
  client: MightyClient;
  connId: string;
  env: Environment;
  envs: readonly Environment[];
  /** What the table shows now: an imported name may hide one. */
  given: readonly Given[];
  /** My variables by environment id. */
  variables: Readonly<Record<string, Values>>;
  /** Keeps my variables; false when the server refused them, which the table says. */
  onVariables(next: Record<string, Values>): Promise<boolean>;
  onSecrets(saved: ApiMineSecret[]): void;
  onClose(): void;
}) {
  const { t } = useTranslation("api");
  const from = useFromWord();
  const [read, setRead] = useState<Read | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const chosen = read ? read.rows.filter((r) => r.on).length : 0;

  const take = async (file: File | undefined) => {
    setBad(null);
    setFailed(null);
    if (!file) return;
    if (file.size > MAX_FILE) return setBad(t(($) => $.run.fileTooLarge));
    setReading(true);
    try {
      const text = await file.text();
      if (isNetrc(text)) {
        const { logins } = await client.api.schemes.mine.importNetrc({ connId, text });
        if (logins.length === 0) return setBad(t(($) => $.vars.file.neither, { file: file.name }));
        return setRead({ kind: "netrc", file: file.name, rows: logins.map((l) => ({ ...l, on: l.environments.length > 0 })) });
      }
      const out = await client.api.variables.importEnv({ connId, text });
      if (out.variables.length === 0) return setBad(t(($) => $.vars.file.neither, { file: file.name }));
      setRead({
        kind: "env",
        file: file.name,
        unread: out.unread,
        rows: out.variables.map((v) => {
          const hides = given.find((g) => g.name === v.name);
          return { ...v, hides, on: v.problem === undefined && hides === undefined, keep: v.secret ? "secret" : "mine" };
        }),
      });
    } catch (e) {
      setBad(describeError(e).title);
    } finally {
      setReading(false);
    }
  };
  const change = (n: number, patch: { on?: boolean; keep?: Keep }) => setRead((now) => (now === null ? null : ({ ...now, rows: now.rows.map((r, i) => (i === n ? { ...r, ...patch } : r)) } as Read)));
  const off = (n: number) => change(n, { on: false });

  const keepEnv = async (rows: readonly EnvRow[]) => {
    const plain = rows.filter((r) => r.on && r.keep !== "secret");
    if (plain.length > 0) {
      const next: Record<string, Values> = { ...variables };
      for (const r of plain) {
        const scope = r.keep === "every" ? EVERY : env.id;
        next[scope] = { ...next[scope], [r.name]: r.value };
      }
      if (!(await onVariables(next))) throw new Error(t(($) => $.vars.file.refused));
      rows.forEach((r, n) => r.on && r.keep !== "secret" && off(n));
    }
    for (const [n, r] of rows.entries()) {
      if (!r.on || r.keep !== "secret") continue;
      onSecrets([await client.api.mine.secrets.set({ connId, field: secretField(env.id, r.name), value: r.value })]);
      off(n);
    }
  };
  const keepLogins = async (rows: readonly LoginRow[]) => {
    for (const [n, r] of rows.entries()) {
      if (!r.on || !r.machine) continue;
      const name = methodOfHost(r.machine);
      await client.api.schemes.mine.save({ connId, scheme: { type: "basic", name } });
      for (const id of r.environments) for (const part of ["username", "password"] as const) if (part === "username" || r.password !== "") onSecrets([await client.api.mine.secrets.set({ connId, field: mySchemeSecret(id, name, part), value: part === "username" ? r.login : r.password })]);
      off(n);
    }
  };
  const submit = async (e: FormEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!read || busy || chosen === 0) return;
    setBusy(true);
    setFailed(null);
    try {
      await (read.kind === "env" ? keepEnv(read.rows) : keepLogins(read.rows));
      onClose();
    } catch (err) {
      setFailed(describeError(err).title);
      setBusy(false);
    }
  };
  const keeps: { value: Keep; label: string }[] = [
    { value: "mine", label: from({ from: "mine" }) },
    { value: "every", label: from({ from: "every" }) },
    { value: "secret", label: from({ from: "secret" }) },
  ];
  const noteOf = (r: EnvRow): string | null =>
    r.problem ?? (r.hides ? (r.hides.value === undefined ? t(($) => $.vars.file.hidesSecret) : t(($) => $.vars.file.hides, { from: from(r.hides), value: r.hides.value })) : r.refers ? t(($) => $.vars.file.keptAsText, { name: /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/.exec(r.value)?.[0] ?? "$" }) : null);
  const row = (n: number, on: boolean, label: string, able: boolean, cells: ReactNode) => (
    <TableRow key={n} data-row={label}>
      <TableCell>
        <Checkbox checked={on} disabled={!able || busy} aria-label={t(($) => $.vars.file.take, { name: label })} onCheckedChange={(v) => change(n, { on: v === true })} />
      </TableCell>
      {cells}
    </TableRow>
  );
  const named = (name: string, note: string | null, mono = true) => (
    <TableCell title={name} wrap={note !== null}>
      <span className={`block truncate ${mono ? "font-mono" : ""}`}>{name}</span>
      {note ? <span className="block text-caption-1 text-fg-muted">{note}</span> : null}
    </TableCell>
  );
  const head = (labels: string[]) => (
    <TableHeader>
      <TableRow>
        <TableHead>
          <span className="sr-only">{t(($) => $.vars.file.import)}</span>
        </TableHead>
        {labels.map((l) => (
          <TableHead key={l}>{l}</TableHead>
        ))}
      </TableRow>
    </TableHeader>
  );
  const cols = (
    <colgroup>
      <col className="w-1/12" />
      <col className="w-1/3" />
      <col />
      <col className="w-1/3" />
    </colgroup>
  );
  const drop = <FileInput variant="dropzone" aria-label={t(($) => $.vars.file.drop)} dropLabel={t(($) => $.vars.file.drop)} disabled={reading} onFilesChange={(files) => void take(files[0])} />;

  return (
    <Sheet open size="lg" onOpenChange={(open) => !open && !busy && onClose()}>
      <SheetContent>
        <form className="contents" onSubmit={(e) => void submit(e)}>
          <SheetHeader>
            <SheetTitle>{t(($) => $.vars.file.title)}</SheetTitle>
            {read ? <SheetDescription className="truncate">{read.kind === "env" ? t(($) => $.vars.file.into, { file: read.file, env: env.name }) : read.file}</SheetDescription> : null}
          </SheetHeader>
          <SheetBody className="flex flex-col gap-stack-md">
            {failed ? (
              <Alert intent="danger" data-testid="import-failed">
                <AlertTitle>{t(($) => $.vars.file.notAll)}</AlertTitle>
                <AlertDescription>{failed}</AlertDescription>
              </Alert>
            ) : null}
            {read === null ? (
              <>
                {bad ? (
                  <Alert intent="danger" data-testid="import-bad">
                    <AlertTitle>{t(($) => $.vars.file.badTitle)}</AlertTitle>
                    <AlertDescription>{bad}</AlertDescription>
                  </Alert>
                ) : null}
                {drop}
                <p className="text-body-1 text-fg-muted">{t(($) => $.vars.file.lookFirst)}</p>
              </>
            ) : read.kind === "env" ? (
              <>
                <Table aria-label={t(($) => $.request.variables)} size="small" tableClassName="table-fixed" resizable={false}>
                  {cols}
                  {head([t(($) => $.request.colName), t(($) => $.request.colValue), t(($) => $.vars.keepIn)])}
                  <TableBody>
                    {read.rows.map((r, n) =>
                      row(
                        n,
                        r.on,
                        r.name,
                        r.problem === undefined,
                        <>
                          {named(r.name, noteOf(r))}
                          <TableCell className="font-mono" title={r.keep === "secret" ? undefined : r.value}>
                            {r.keep === "secret" ? "•••" : r.value.replace(/\r?\n/g, " ↵ ")}
                          </TableCell>
                          <TableCell>
                            {r.problem === undefined ? (
                              <Select size="small" aria-label={t(($) => $.vars.file.keepOf, { name: r.name })} items={keeps} value={r.keep} disabled={busy} onValueChange={(v) => change(n, { keep: v as Keep })}>
                                {keeps.map((k) => (
                                  <SelectItem key={k.value} value={k.value}>
                                    {k.label}
                                  </SelectItem>
                                ))}
                              </Select>
                            ) : null}
                          </TableCell>
                        </>,
                      ),
                    )}
                  </TableBody>
                </Table>
                {read.unread.length > 0 ? (
                  <Alert intent="info" data-testid="import-unread">
                    <AlertTitle>{t(($) => $.vars.file.unread, { count: read.unread.length })}</AlertTitle>
                    <AlertDescription>{t(($) => $.vars.file.unreadLine, { count: read.unread.length, lines: read.unread.slice(0, 20).join(", ") })}</AlertDescription>
                  </Alert>
                ) : null}
              </>
            ) : (
              <>
                <Table aria-label={t(($) => $.vars.file.logins)} size="small" tableClassName="table-fixed" resizable={false}>
                  {cols}
                  {head([t(($) => $.vars.file.host), t(($) => $.vars.file.user), t(($) => $.request.environment)])}
                  <TableBody>
                    {read.rows.map((r, n) => {
                      const host = r.machine ?? t(($) => $.vars.file.default);
                      const able = r.environments.length > 0;
                      const names = r.environments.map((id) => envs.find((e) => e.id === id)?.name ?? id).join(", ");
                      return row(
                        n,
                        r.on,
                        host,
                        able,
                        <>
                          {named(host, able ? null : r.machine ? t(($) => $.vars.file.notThisApi) : t(($) => $.vars.file.noHost), r.machine !== undefined)}
                          <TableCell className="font-mono" title={r.login}>
                            {r.login}
                          </TableCell>
                          <TableCell title={names}>{names}</TableCell>
                        </>,
                      );
                    })}
                  </TableBody>
                </Table>
                <p className="text-body-1 text-fg-muted">{t(($) => $.vars.file.basic)}</p>
              </>
            )}
          </SheetBody>
          <SheetFooter>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy} disabled={chosen === 0}>
              {read ? t(($) => $.vars.file.importCount, { count: chosen }) : t(($) => $.vars.file.import)}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
