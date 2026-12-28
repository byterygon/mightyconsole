// A person's login to a vault and a value picked from one (DOC-40 §5; mockup api-auth k-login,
// k-pick). A login is tried at the vault before it is kept, and is write-only. A value is only
// looked for: it is never shown, and the server lists nothing a vault holds.
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { useFormMarks } from "@/app/form-parts";
import { describeError } from "@/app/messages";
import { EmptyPart, LoadingRows } from "@/app/states";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectItem } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { VaultLogin } from "@/gen/api";
import { Copy, Key } from "@/lib/icons";

/** The parts of `vault:corp/secret/data/payments#password`; null when it is no reference. */
export function referenceOf(text: string): { vault: string; path: string; key: string } | null {
  const m = /^vault:([^/]+)\/([^#]+)#(.+)$/.exec(text.trim());
  return m && { vault: m[1]!, path: m[2]!, key: m[3]! };
}
export const referenceText = ({ vault, path, key }: { vault: string; path: string; key: string }) => `vault:${vault}/${path.trim().replace(/^\/+/, "")}#${key.trim()}`;

/** Whether a path can be read (the server's `Reference::parse`): two parts at least, and not one of Vault's own. */
export const isVaultPath = (path: string) => {
  const parts = path.trim().replace(/^\/+/, "").split("/");
  return !/[?%\\{}#]/.test(path) && parts.length >= 2 && parts.every((p) => !["", ".", ".."].includes(p.trim())) && !["sys", "auth", "identity"].includes(parts[0]!);
};

/** The references a value holds, `vault:…` without their braces. */
export const referencesIn = (value: string): string[] => [...value.matchAll(/\{\{\s*(vault:[^{}]+?)\s*\}\}/g)].map((m) => m[1]!);

const CODES = ["unreachable", "sealed", "login", "refused", "noPath", "noKey", "noLogin", "apiLogin", "noApiLogin"] as const;
export type VaultWhy = (typeof CODES)[number] | "unexpected";
/** The code of a refusal at `vaults.<code>`; null for any other field. */
export const vaultWhy = (field: string | undefined): VaultWhy | null => (field?.startsWith("vaults.") ? (CODES.find((c) => field === `vaults.${c}`) ?? "unexpected") : null);

/** Why a value or a login did not work, in words: a title and what to do. */
export function useVaultWords() {
  const { t } = useTranslation("api");
  return (why: VaultWhy, { vault, path, key }: { vault: string; path: string; key: string }): { title: string; line: string } => {
    switch (why) {
      case "unreachable":
        return { title: t(($) => $.vaults.unreachable, { vault }), line: t(($) => $.vaults.unreachableLine) };
      case "sealed":
        return { title: t(($) => $.vaults.sealed, { vault }), line: t(($) => $.vaults.sealedLine) };
      case "login":
        return { title: t(($) => $.vaults.badLogin, { vault }), line: t(($) => $.vaults.badLoginLine) };
      case "refused":
        return { title: t(($) => $.vaults.refused), line: t(($) => $.vaults.refusedLine, { path }) };
      case "noPath":
        return { title: t(($) => $.vaults.noPath), line: t(($) => $.vaults.noPathLine, { path }) };
      case "noKey":
        return { title: t(($) => $.vaults.noKey, { key }), line: t(($) => $.vaults.noKeyLine) };
      case "noLogin":
        return { title: t(($) => $.vaults.noLogin, { vault }), line: t(($) => $.vaults.noLoginLine) };
      case "apiLogin":
        return { title: t(($) => $.vaults.badApiLogin, { vault }), line: t(($) => $.vaults.apiLoginLine) };
      case "noApiLogin":
        return { title: t(($) => $.vaults.noApiLogin, { vault }), line: t(($) => $.vaults.apiLoginLine) };
      case "unexpected":
        return { title: t(($) => $.vaults.unexpected, { vault }), line: t(($) => $.vaults.unexpectedLine) };
    }
  };
}

export function VaultLoginDialog({ client, vault, onClose, onSaved }: { client: MightyClient; vault: string; onClose(): void; onSaved(login: VaultLogin): void }) {
  const { t } = useTranslation("api");
  const say = useVaultWords();
  const [kind, setKind] = useState<"appRole" | "token">("appRole");
  const [typed, setTyped] = useState({ roleId: "", secretId: "", token: "" });
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ title: string; line: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(form);
  const parts = kind === "token" ? (["token"] as const) : (["roleId", "secretId"] as const);
  const missing = { roleId: t(($) => $.vaults.enterRole), secretId: t(($) => $.vaults.enterSecret), token: t(($) => $.vaults.enterToken) };
  const errors = Object.fromEntries(parts.filter((p) => typed[p].trim() === "").map((p) => [p, missing[p]]));
  const save = async (e: FormEvent) => {
    // A dialog over a form is inside it for React: its submit is not the form's.
    e.stopPropagation();
    e.preventDefault();
    if (busy || !marks.press(errors)) return;
    setBusy(true);
    setRefused(null);
    try {
      onSaved(await client.vaults.login.set({ vault, ...Object.fromEntries(parts.map((p) => [p, typed[p].trim()])) }));
      onClose();
    } catch (err) {
      const d = describeError(err);
      const why = vaultWhy(d.field);
      setRefused(why ? { title: say(why, { vault, path: "", key: "" }).title, line: d.title } : { title: t(($) => $.vaults.notSaved), line: d.title });
      setBusy(false);
    }
  };
  const label = { roleId: t(($) => $.vaults.roleId), secretId: t(($) => $.vaults.secretId), token: t(($) => $.vaults.token) };
  return (
    <Dialog open size="sm" onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form ref={form} className="contents" onSubmit={(e) => void save(e)} onBlur={() => marks.settle(errors)}>
          <DialogHeader>
            <DialogTitle>{t(($) => $.vaults.loginFor, { vault })}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {refused ? (
              <Alert intent="danger" data-testid="login-refused">
                <AlertTitle>{refused.title}</AlertTitle>
                <AlertDescription>{refused.line}</AlertDescription>
              </Alert>
            ) : null}
            <Field>
              <FieldLabel>{t(($) => $.vaults.signInWith)}</FieldLabel>
              <ToggleGroup aria-label={t(($) => $.vaults.signInWith)} value={[kind]} onValueChange={(v) => v[0] && setKind(v[0] as typeof kind)}>
                <ToggleGroupItem value="appRole">{t(($) => $.vaults.appRole)}</ToggleGroupItem>
                <ToggleGroupItem value="token">{t(($) => $.vaults.token)}</ToggleGroupItem>
              </ToggleGroup>
            </Field>
            {parts.map((part) => (
              <Field key={part} invalid={marks.has(part) && errors[part] !== undefined}>
                <FieldLabel>{label[part]}</FieldLabel>
                {part === "roleId" ? (
                  <Input className="font-mono" autoComplete="off" spellCheck={false} value={typed.roleId} onValueChange={(roleId) => setTyped({ ...typed, roleId })} />
                ) : (
                  <PasswordInput autoComplete="off" value={typed[part]} onValueChange={(v) => setTyped({ ...typed, [part]: v })} />
                )}
                {part === "roleId" ? null : <FieldDescription>{t(($) => $.vaults.writeOnly)}</FieldDescription>}
                {marks.has(part) && errors[part] ? <FieldError match>{errors[part]}</FieldError> : null}
              </Field>
            ))}
          </DialogBody>
          <DialogFooter>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary" loading={busy}>
              {t(($) => $.vaults.checkAndSave)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Looked = { state: "looking" } | { state: "there" } | { state: "not"; title: string; line: string; login: boolean };

export function VaultPickDialog({ client, connId, start, onClose, onPick }: { client: MightyClient; connId: string; /** The reference to change. */ start?: string | undefined; onClose(): void; /** `vault:…`, without braces. */ onPick(reference: string): void }) {
  const { t } = useTranslation("api");
  const say = useVaultWords();
  const before = start ? referenceOf(start) : null;
  const [names, setNames] = useState<string[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [vault, setVault] = useState(before?.vault ?? "");
  const [path, setPath] = useState(before?.path ?? "");
  const [key, setKey] = useState(before?.key ?? "");
  const [looked, setLooked] = useState<Looked | null>(null);
  const [login, setLogin] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(form);
  useEffect(() => {
    let gone = false;
    client.vaults
      .list({})
      .then(({ names }) => {
        if (gone) return;
        setNames(names);
        setVault((v) => v || (names[0] ?? ""));
      })
      .catch((e: unknown) => !gone && (setNames([]), setFailed(describeError(e).title)));
    return () => {
      gone = true;
    };
  }, [client]);
  const errors: Record<string, string> = {
    ...(path.trim() === "" ? { path: t(($) => $.vaults.enterPath) } : !isVaultPath(path) ? { path: t(($) => $.vaults.badPath) } : {}),
    ...(key.trim() === "" ? { key: t(($) => $.vaults.enterKey) } : /[{}]/.test(key) ? { key: t(($) => $.vaults.badKey) } : {}),
  };
  const reference = referenceText({ vault, path, key });
  const whole = Object.keys(errors).length === 0 && vault !== "";
  // An answer is about the reference it was asked for.
  const change = (set: (v: string) => void) => (v: string) => (set(v), setLooked(null));
  const asked = useRef("");
  asked.current = reference;
  const check = async () => {
    if (!marks.press(errors)) return;
    setLooked({ state: "looking" });
    let next: Looked;
    try {
      const out = await client.vaults.check({ connId, reference });
      next = out.exists ? { state: "there" } : { state: "not", ...say(vaultWhy(`vaults.${out.why ?? ""}`) ?? "unexpected", { vault, path, key }), login: out.why === "login" };
    } catch (e) {
      const d = describeError(e);
      const why = vaultWhy(d.field);
      next = { state: "not", ...(why ? say(why, { vault, path, key }) : { title: t(($) => $.vaults.notChecked), line: d.title }), login: why === "noLogin" || why === "login" };
    }
    if (asked.current === reference) setLooked(next);
  };
  const use = (e: FormEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!marks.press(errors)) return;
    onPick(reference);
    onClose();
  };
  return (
    <>
      <Dialog open size="md" onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <form ref={form} className="contents" onSubmit={use} onBlur={() => marks.settle(errors)}>
            <DialogHeader>
              <DialogTitle>{t(($) => $.vaults.pick)}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {failed ? (
                <Alert intent="danger">
                  <AlertTitle>{t(($) => $.vaults.notListed)}</AlertTitle>
                  <AlertDescription>{failed}</AlertDescription>
                </Alert>
              ) : names === null ? (
                <LoadingRows label={t(($) => $.vaults.loading)} />
              ) : names.length === 0 ? (
                <EmptyPart icon={Key} title={t(($) => $.vaults.none)}>
                  <span className="text-body-1 text-fg-muted">{t(($) => $.vaults.noneLine)}</span>
                </EmptyPart>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-inline-md">
                    <Field>
                      <FieldLabel>{t(($) => $.vaults.vault)}</FieldLabel>
                      <Select items={names.map((n) => ({ value: n, label: n }))} value={vault} onValueChange={(v) => change(setVault)(String(v))}>
                        {names.map((n) => (
                          <SelectItem key={n} value={n}>
                            {n}
                          </SelectItem>
                        ))}
                      </Select>
                    </Field>
                    <Field invalid={marks.has("key") && errors["key"] !== undefined}>
                      <FieldLabel>{t(($) => $.vaults.key)}</FieldLabel>
                      <Input className="font-mono" autoComplete="off" spellCheck={false} value={key} onValueChange={change(setKey)} />
                      {marks.has("key") && errors["key"] ? <FieldError match>{errors["key"]}</FieldError> : null}
                    </Field>
                  </div>
                  <Field invalid={marks.has("path") && errors["path"] !== undefined}>
                    <FieldLabel>{t(($) => $.vaults.path)}</FieldLabel>
                    <Input className="font-mono" autoComplete="off" spellCheck={false} value={path} onValueChange={change(setPath)} />
                    <FieldDescription>{t(($) => $.vaults.pathLine)}</FieldDescription>
                    {marks.has("path") && errors["path"] ? <FieldError match>{errors["path"]}</FieldError> : null}
                  </Field>
                  <div role="status" className="empty:hidden" data-testid="vault-looked">
                    {looked?.state === "there" ? (
                      <Alert intent="success">
                        <AlertTitle>{t(($) => $.vaults.there)}</AlertTitle>
                        <AlertDescription>{t(($) => $.vaults.thereLine)}</AlertDescription>
                      </Alert>
                    ) : looked?.state === "not" ? (
                      <Alert intent="danger">
                        <AlertTitle>{looked.title}</AlertTitle>
                        <AlertDescription>{looked.line}</AlertDescription>
                        {looked.login ? (
                          <AlertActions>
                            <Button size="small" appearance="secondary" onClick={() => setLogin(true)}>
                              {t(($) => $.vaults.setLogin)}
                            </Button>
                          </AlertActions>
                        ) : null}
                      </Alert>
                    ) : null}
                  </div>
                  {whole ? (
                    <div className="flex flex-col gap-stack-xs">
                      <span className="text-body-1-strong">{t(($) => $.vaults.reference)}</span>
                      <div className="flex min-w-0 items-center gap-inline-sm rounded-md border border-border-subtle ps-inset-sm">
                        <code className="min-w-0 flex-1 truncate font-mono text-body-1" title={`{{${reference}}}`} data-testid="vault-reference">{`{{${reference}}}`}</code>
                        <IconButton aria-label={t(($) => $.vaults.copyReference)} onClick={() => void navigator.clipboard.writeText(`{{${reference}}}`)}>
                          <Icon icon={Copy} />
                        </IconButton>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </DialogBody>
            <DialogFooter>
              {names?.length ? (
                <Button className="me-auto" appearance="secondary" loading={looked?.state === "looking"} onClick={() => void check()}>
                  {t(($) => $.vaults.check)}
                </Button>
              ) : null}
              <Button appearance="secondary" onClick={onClose}>
                {t(($) => $.auth.cancel)}
              </Button>
              {names?.length ? (
                <Button type="submit" appearance="primary">
                  {t(($) => $.vaults.use)}
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {login ? <VaultLoginDialog client={client} vault={vault} onClose={() => setLogin(false)} onSaved={() => void check()} /> : null}
    </>
  );
}
