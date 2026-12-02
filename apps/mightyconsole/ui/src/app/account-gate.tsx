// What a signed-in session must do before the app (DOC-25 §3.2.6, §3.2.3): `app.me` says whether
// the password must be changed (the default administrator's first sign-in, a reset), whether a
// second factor must be set up (`auth.require_totp`), or that the person has no role at all
// (`auth.default_role = ""`). Until then the server refuses everything else, so the page shows
// that step instead of the app. The pages are Byterygon UI like the sign-in; the logic is
// `gateDecision` and `GateApi`.
import { isRpcError } from "@byterygon/ambidex";
import { type FormEvent, useEffect, useState } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import type { Me, RecoveryCodes, TotpEnrolmentOutput } from "@/gen/api";
import { Copy, SignOut } from "@/lib/icons";
import { useTranslation } from "react-i18next";
import { AuthShell } from "./auth-shell";
import type { MightyClient } from "./client";
import { accessRequest, initialsOf, nameOf } from "./session";
import { InfoHint } from "@/components/ui/info-hint";

/** The calls the gate makes (the typed client in the app, a stub in tests). */
export interface GateApi {
  me(): Promise<Me>;
  changePassword(current: string, next: string): Promise<void>;
  totpBegin(): Promise<TotpEnrolmentOutput>;
  totpConfirm(code: string): Promise<RecoveryCodes>;
}

export function gateApi(client: MightyClient): GateApi {
  return {
    me: () => client.app.me({}),
    changePassword: async (current, next) => {
      await client.app.account.changePassword({ current, new: next });
    },
    totpBegin: () => client.app.account.totp.begin({}),
    totpConfirm: (code) => client.app.account.totp.confirm({ code }),
  };
}

export type GateStep = "ready" | "changePassword" | "enrolTotp" | "noRole";

/** What the session must do before the app: the first step, in this order. */
export function gateDecision(me: Me): GateStep {
  if (me.mustChangePassword) return "changePassword";
  if (me.mustEnrolTotp) return "enrolTotp";
  // `app.me` always works; with no role every other call is refused, so the app has nothing to show.
  // A workspace assignment, or being a workspace admin, is enough to open the app (DOC-27 OQ 16).
  if (me.roles.length === 0 && me.permissions.length === 0 && me.workspaces.length === 0) return "noRole";
  return "ready";
}

/** A message on a gate page: the server's own (English, DOC-26 §3.7) or the page's. */
interface GateError {
  text: string;
  server: boolean;
}

/** The message of a refused call: the server's words, kept as they came. */
function message(e: unknown): GateError {
  if (isRpcError(e)) return { text: e.message, server: true };
  return { text: e instanceof Error ? e.message : String(e), server: true };
}

function ErrorLine({ error }: { error: GateError }) {
  return (
    <Alert intent="danger">
      <AlertDescription {...(error.server ? { lang: "en" } : {})}>{error.text}</AlertDescription>
    </Alert>
  );
}

export interface GateProps {
  api: GateApi;
  me: Me;
  /** The step is done: the page loads again with the new state of the session. */
  done(): void;
  signOut(): void;
}

/** The page of the first step the session owes. */
export function Gate({ api, me, done, signOut }: GateProps) {
  switch (gateDecision(me)) {
    case "changePassword":
      return <ChangePassword api={api} done={done} />;
    case "enrolTotp":
      return <EnrolTotp api={api} done={done} />;
    default:
      return <NoRole api={api} me={me} done={done} signOut={signOut} />;
  }
}

function ChangePassword({ api, done }: { api: GateApi; done(): void }) {
  const { t } = useTranslation("signIn");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<GateError | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (next !== again) {
      setError({ text: t(($) => $.gate.password.differ), server: false });
      return;
    }
    setBusy(true);
    setError(null);
    api.changePassword(current, next).then(done, (e: unknown) => {
      setError(message(e));
      setBusy(false);
    });
  };
  return (
    <AuthShell title={t(($) => $.gate.password.title)}>
      <p className="text-body-1 text-fg-muted">
        {t(($) => $.gate.password.lead)} <InfoHint label={t(($) => $.gate.password.hintLabel)}>{t(($) => $.gate.password.hint)}</InfoHint>
      </p>
      {error ? <ErrorLine error={error} /> : null}
      <form onSubmit={submit} noValidate className="flex flex-col gap-stack-md" aria-label={t(($) => $.gate.password.title)}>
        <Field>
          <FieldLabel>{t(($) => $.gate.password.current)}</FieldLabel>
          <PasswordInput size="large" name="current" autoComplete="current-password" required autoFocus value={current} onValueChange={setCurrent} />
        </Field>
        <Field>
          <FieldLabel>{t(($) => $.field.newPassword)}</FieldLabel>
          <PasswordInput size="large" name="new" autoComplete="new-password" required value={next} onValueChange={setNext} />
          <FieldDescription>{t(($) => $.gate.password.rule)}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel>{t(($) => $.gate.password.again)}</FieldLabel>
          <PasswordInput size="large" name="again" autoComplete="new-password" required value={again} onValueChange={setAgain} />
        </Field>
        <Button type="submit" appearance="primary" size="large" loading={busy}>
          {t(($) => $.gate.password.submit)}
        </Button>
      </form>
    </AuthShell>
  );
}

function EnrolTotp({ api, done }: { api: GateApi; done(): void }) {
  const { t } = useTranslation("signIn");
  const [enrolment, setEnrolment] = useState<TotpEnrolmentOutput | null>(null);
  const [codes, setCodes] = useState<readonly string[] | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<GateError | null>(null);
  const [busy, setBusy] = useState(false);

  if (codes !== null) {
    return (
      <AuthShell title={t(($) => $.gate.codes.title)}>
        <p className="text-body-1 text-fg-muted">
          {t(($) => $.gate.codes.lead)} <InfoHint label={t(($) => $.gate.codes.hintLabel)}>{t(($) => $.gate.codes.hint)}</InfoHint>
        </p>
        <ul className="grid grid-cols-2 gap-stack-xs font-mono text-body-1" aria-label={t(($) => $.gate.codes.list)}>
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <Button appearance="primary" size="large" onClick={done} autoFocus>
          {t(($) => $.gate.codes.done)}
        </Button>
      </AuthShell>
    );
  }
  const begin = () => {
    setBusy(true);
    setError(null);
    api.totpBegin().then(
      (e) => {
        setEnrolment(e);
        setBusy(false);
      },
      (e: unknown) => {
        setError(message(e));
        setBusy(false);
      },
    );
  };
  const confirm = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    api.totpConfirm(code.trim()).then(
      (out) => setCodes(out.codes),
      (e: unknown) => {
        setError(message(e));
        setBusy(false);
      },
    );
  };
  return (
    <AuthShell title={t(($) => $.gate.totp.title)}>
      <p className="text-body-1 text-fg-muted">
        {t(($) => $.gate.totp.lead)} <InfoHint label={t(($) => $.gate.totp.hintLabel)}>{t(($) => $.gate.totp.hint)}</InfoHint>
      </p>
      {error ? <ErrorLine error={error} /> : null}
      {enrolment === null ? (
        <Button appearance="primary" size="large" loading={busy} onClick={begin} autoFocus>
          {t(($) => $.gate.totp.show)}
        </Button>
      ) : (
        <>
          <img alt={t(($) => $.gate.totp.qr)} width={200} height={200} className="self-center rounded-md" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(enrolment.qrSvg)}`} />
          <Code className="break-all">{enrolment.uri}</Code>
          <form onSubmit={confirm} noValidate className="flex flex-col gap-stack-md" aria-label={t(($) => $.gate.totp.confirm)}>
            <Field>
              <FieldLabel>{t(($) => $.gate.totp.code)}</FieldLabel>
              <Input size="large" name="code" autoComplete="one-time-code" inputMode="numeric" required autoFocus value={code} onValueChange={setCode} />
            </Field>
            <Button type="submit" appearance="primary" size="large" loading={busy}>
              {t(($) => $.gate.totp.submit)}
            </Button>
          </form>
        </>
      )}
    </AuthShell>
  );
}

/** Signed in, but no role grants anything (`auth.default_role = ""`, no group maps, no workspace): who to ask, and their groups (DOC-27 §3.7). */
function NoRole({ api, me, done, signOut }: { api: GateApi; me: Me; done(): void; signOut(): void }) {
  const { t } = useTranslation("signIn");
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3_000);
    return () => clearTimeout(timer);
  }, [copied]);
  const name = nameOf(me);
  const copy = () => {
    void navigator.clipboard?.writeText(accessRequest(me, null)).then(() => setCopied(true));
  };
  // The roles may have been given since: ask again, and load the app when they have.
  const check = () => {
    setChecking(true);
    api.me().then(
      (fresh) => (gateDecision(fresh) === "ready" ? done() : setChecking(false)),
      () => setChecking(false),
    );
  };
  return (
    <AuthShell title={t(($) => $.gate.noRole.title)}>
      <div className="flex items-center gap-inline-md">
        <span aria-hidden="true" className="flex size-control-lg items-center justify-center rounded-full bg-accent-subtle text-body-1-strong text-accent-subtle-fg">
          {initialsOf(name)}
        </span>
        <span className="flex flex-col">
          <span className="text-body-1-strong">{name}</span>
          {me.email ? <span className="text-caption-1 text-fg-muted">{me.email}</span> : null}
        </span>
      </div>
      <Alert intent="warning">
        <AlertTitle>{t(($) => $.gate.noRole.alert)}</AlertTitle>
        <AlertDescription>{t(($) => $.gate.noRole.detail)}</AlertDescription>
        <AlertActions>
          <Button appearance="primary" size="small" onClick={copy} autoFocus>
            <Icon icon={Copy} />
            {copied ? t(($) => $.gate.noRole.copied) : t(($) => $.gate.noRole.copy)}
          </Button>
          <Button size="small" appearance="subtle" loading={checking} onClick={check}>
            {t(($) => $.gate.noRole.check)}
          </Button>
        </AlertActions>
      </Alert>
      {me.groups.length > 0 ? (
        <section className="flex flex-col gap-stack-sm" aria-label={t(($) => $.gate.noRole.groups)}>
          <h2 className="text-body-1-strong">{t(($) => $.gate.noRole.groups)}</h2>
          <ul className="flex flex-wrap gap-inline-sm">
            {me.groups.map((g) => (
              <li key={g.group} className="flex items-center gap-inline-xs rounded-sm bg-neutral-subtle px-inset-xs text-caption-1 text-neutral-subtle-fg">
                <span className="text-caption-1-strong">{g.group.replace(/^(idp|local):/, "")}</span>
                <Badge variant={g.group.startsWith("idp:") ? "info" : "neutral"}>{g.group.startsWith("idp:") ? t(($) => $.gate.noRole.idp) : t(($) => $.gate.noRole.local)}</Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Button appearance="secondary" size="large" onClick={signOut}>
        <Icon icon={SignOut} />
        {t(($) => $.gate.noRole.signOut)}
      </Button>
    </AuthShell>
  );
}
