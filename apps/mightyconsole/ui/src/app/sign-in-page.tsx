// The signed-out page (DOC-25 §3.2, TSK-135's "Signing in" frames): sign in with a user name and
// password (built-in accounts), "Continue with <IdP>", sign-up when it is open, the code of a
// two-step sign-in, a setup link's new password, and every way an OIDC sign-in comes back wrong.
// The page waits for a click and never sends a person to the IdP by itself. Focus starts on the
// one primary action of the step; errors are `role="alert"`, the redirect line `role="status"`.
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Spinner } from "@/components/ui/spinner";
import { Person } from "@/lib/icons";
import { AuthShell } from "./auth-shell";
import { type AuthAnswer, type Post, type SignInState, loginFailure, postWith, refusal } from "./sign-in";
import type { TFunction } from "i18next";
import { Trans, useTranslation } from "react-i18next";
import { useFormat } from "@/i18n/format";
import { LanguageMenu } from "@/i18n/LanguageMenu";

type Step = "sign-in" | "sign-up" | "code" | "setup" | "redirecting";
type PageState = Extract<SignInState, { kind: "page" }>;

/** Each step's heading. */
function stepTitle(t: TFunction<"signIn">, step: Step): string {
  switch (step) {
    case "sign-in":
    case "redirecting":
      return t(($) => $.title.signIn);
    case "sign-up":
      return t(($) => $.title.signUp);
    case "code":
      return t(($) => $.title.code);
    case "setup":
      return t(($) => $.title.setup);
  }
}

export interface SignInPageProps {
  state: PageState;
  /** The POST to the account routes (the real one carries the pre-session token). */
  post?: Post;
  /** Leaves for the app after a sign-in: a full load, so the session cookie is sent. */
  go?: (to: string) => void;
  /** When the page was loaded; the failure says when it happened, as the audit log does. */
  at?: Date;
}

export function SignInPage({ state, post = postWith(state.pre), go = (to) => window.location.assign(to), at = new Date() }: SignInPageProps) {
  const [step, setStep] = useState<Step>(state.setupToken !== null && state.pre !== "" ? "setup" : "sign-in");
  const { t } = useTranslation("signIn");
  const [failure, setFailure] = useState(state.failure);
  // A refused request, worded at render so the language menu re-words it.
  const [message, setMessage] = useState<AuthAnswer | "unreachable" | null>(null);
  const accounts = state.pre !== "";
  const idp = state.idp;

  const switchTo = (next: Step) => {
    setMessage(null);
    setFailure(null);
    setStep(next);
  };

  return (
    <AuthShell title={stepTitle(t, step)} below={<LanguageMenu />}>
      {step === "redirecting" && idp ? (
        <Redirecting idp={idp.name} href={idp.href} onCancel={() => switchTo("sign-in")} />
      ) : (
        <>
          {failure ? <FailureAlert failure={failure} at={at} accounts={accounts} /> : null}
          {message ? (
            <Alert intent="danger">
              <AlertDescription>{message === "unreachable" ? t(($) => $.unreachable) : refusal(message)}</AlertDescription>
            </Alert>
          ) : null}
          {step === "sign-in" && !accounts && idp === null ? (
            <Alert intent="warning">
              <AlertTitle>{t(($) => $.noWay.title)}</AlertTitle>
              <AlertDescription>{t(($) => $.noWay.detail)}</AlertDescription>
            </Alert>
          ) : null}
          {accounts ? <AccountForm key={step} step={step === "redirecting" ? "sign-in" : step} state={state} post={post} go={go} onMessage={setMessage} onStep={setStep} /> : null}
          {step === "sign-in" && idp ? (
            <IdpButton idp={idp} primary={!accounts} retry={failure ? loginFailure(failure.code, failure.idp).retry : null} divider={accounts} onGo={() => setStep("redirecting")} />
          ) : null}
          {step === "sign-in" && accounts && state.signup ? (
            <Button appearance="transparent" className="self-start" onClick={() => switchTo("sign-up")}>
              {t(($) => $.title.signUp)}
            </Button>
          ) : null}
          {step !== "sign-in" ? (
            <Button appearance="transparent" className="self-start" onClick={() => switchTo("sign-in")}>
              {t(($) => $.backToSignIn)}
            </Button>
          ) : null}
          {step === "sign-in" && accounts ? <FirstStartHint /> : null}
        </>
      )}
    </AuthShell>
  );
}

function FailureAlert({ failure: given, at, accounts }: { failure: NonNullable<PageState["failure"]>; at: Date; accounts: boolean }) {
  const { t } = useTranslation("signIn");
  const fmt = useFormat();
  // Worded at render, in the UI's language.
  const failure = loginFailure(given.code, given.idp);
  const time = fmt.time(at).slice(0, 5);
  return (
    <Alert intent="danger" data-login-error={failure.code}>
      <AlertTitle>{failure.title}</AlertTitle>
      <AlertDescription>
        {failure.detail}
        {failure.code === "unreachable" && accounts ? ` ${t(($) => $.failure.adminsCanSignIn)}` : ""}
        <span className="mt-stack-xs block text-caption-1 text-fg-muted">{t(($) => $.failure.recorded, { time })}</span>
      </AlertDescription>
    </Alert>
  );
}

function IdpButton({ idp, primary, retry, divider, onGo }: { idp: { name: string; href: string }; primary: boolean; retry: string | null; divider: boolean; onGo: () => void }) {
  const { t } = useTranslation("signIn");
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (primary) link.current?.focus();
  }, [primary]);
  return (
    <>
      {divider ? (
        <div className="flex items-center gap-inline-md text-caption-1 text-fg-muted" aria-hidden="true">
          <span className="h-px flex-1 bg-border-subtle" />
          {t(($) => $.or)}
          <span className="h-px flex-1 bg-border-subtle" />
        </div>
      ) : (
        <p className="text-body-1 text-fg-muted">
          <Trans t={t} i18nKey={($) => $.idp.lead} values={{ idp: idp.name }} components={{ strong: <strong /> }} />
        </p>
      )}
      <Button render={<a ref={link} href={idp.href} />} nativeButton={false} appearance={primary ? "primary" : "secondary"} size="large" onClick={onGo}>
        <Icon icon={Person} />
        {retry ?? t(($) => $.idp.continue, { idp: idp.name })}
      </Button>
    </>
  );
}

function Redirecting({ idp, href, onCancel }: { idp: string; href: string; onCancel: () => void }) {
  const { t } = useTranslation("signIn");
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <>
      <div role="status" className="flex items-center gap-inline-md">
        <Spinner size="lg" label={t(($) => $.redirect.label, { idp })} />
        <span className="flex flex-col gap-stack-xs">
          <span className="text-body-1-strong">{t(($) => $.redirect.title, { idp })}</span>
          <span className="text-caption-1 text-fg-muted">
            <Trans t={t} i18nKey={($) => $.redirect.manual} values={{ idp }} components={{ link: <a className="text-accent-subtle-fg underline" href={href} /> }} />
          </span>
        </span>
      </div>
      <Button appearance="secondary" size="large" onClick={onCancel}>
        {t(($) => $.action.cancel, { ns: "common" })}
      </Button>
    </>
  );
}

/** The administrator the server makes on its first start: how to find its password. */
function FirstStartHint() {
  const { t } = useTranslation("signIn");
  return (
    <details className="text-caption-1 text-fg-muted">
      <summary className="cursor-pointer text-fg">{t(($) => $.firstStart.summary)}</summary>
      <p className="mt-stack-xs">
        <Trans t={t} i18nKey={($) => $.firstStart.detail} values={{ admin: "admin", file: "admin-password", command: "docker cp <container>:/data/admin-password -" }} components={{ code: <Code /> }} />
      </p>
    </details>
  );
}

interface FormProps {
  step: Exclude<Step, "redirecting">;
  state: PageState;
  post: Post;
  go: (to: string) => void;
  onMessage: (message: AuthAnswer | "unreachable" | null) => void;
  onStep: (step: Step) => void;
}

interface FieldSpec {
  name: string;
  label: string;
  password?: boolean;
  autoComplete: string;
  optional?: boolean;
  description?: string;
}

/** Each step's fields, worded at render (no text at module level, DOC-26 §3.2). */
function fieldsOf(t: TFunction<"signIn">, step: Exclude<Step, "redirecting">): readonly FieldSpec[] {
  switch (step) {
    case "sign-in":
      return [
        { name: "username", label: t(($) => $.field.username), autoComplete: "username" },
        { name: "password", label: t(($) => $.field.password), password: true, autoComplete: "current-password" },
      ];
    case "sign-up":
      return [
        { name: "username", label: t(($) => $.field.username), autoComplete: "username", description: t(($) => $.field.usernameRule) },
        { name: "displayName", label: t(($) => $.field.displayName), autoComplete: "name", optional: true },
        { name: "password", label: t(($) => $.field.password), password: true, autoComplete: "new-password", description: t(($) => $.field.passwordRule) },
      ];
    case "code":
      return [{ name: "code", label: t(($) => $.field.code), autoComplete: "one-time-code" }];
    case "setup":
      return [{ name: "password", label: t(($) => $.field.newPassword), password: true, autoComplete: "new-password", description: t(($) => $.field.passwordRule) }];
  }
}

/** Each step's one primary action. */
function buttonOf(t: TFunction<"signIn">, step: Exclude<Step, "redirecting">): string {
  switch (step) {
    case "sign-in":
      return t(($) => $.button.signIn);
    case "sign-up":
      return t(($) => $.button.signUp);
    case "code":
      return t(($) => $.button.code);
    case "setup":
      return t(($) => $.button.setup);
  }
}

function AccountForm({ step, state, post, go, onMessage, onStep }: FormProps) {
  const { t } = useTranslation("signIn");
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const base = state.basePath;

  const request = (): Promise<AuthAnswer> => {
    const v = (name: string) => values[name] ?? "";
    switch (step) {
      case "sign-in":
        return post(`${base}/auth/password`, { username: v("username"), password: v("password"), next: state.next });
      case "sign-up":
        return post(`${base}/auth/signup`, { username: v("username"), password: v("password"), next: state.next, ...(v("displayName").trim() ? { displayName: v("displayName") } : {}) });
      case "code":
        return post(`${base}/auth/totp`, { code: v("code") });
      case "setup":
        return post(`${base}/auth/setup`, { token: state.setupToken, password: v("password"), next: state.next });
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    onMessage(null);
    request().then(
      (answer) => {
        if (answer.status === 200 && answer.body["totp"] === true) {
          onStep("code");
        } else if (answer.status === 200 && answer.body["ok"] === true) {
          go(typeof answer.body["next"] === "string" ? (answer.body["next"] as string) : `${base}/`);
        } else {
          onMessage(answer);
          setBusy(false);
          // A pending two-step sign-in that timed out starts again from the password.
          if (step === "code" && answer.body["error"] === "expired") onStep("sign-in");
        }
      },
      () => {
        onMessage("unreachable");
        setBusy(false);
      },
    );
  };

  const lead: ReactNode =
    step === "setup" ? <p className="text-body-1 text-fg-muted">{t(($) => $.lead.setup)}</p> : step === "code" ? <p className="text-body-1 text-fg-muted">{t(($) => $.lead.code)}</p> : null;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-stack-md" aria-label={stepTitle(t, step)}>
      {lead}
      {fieldsOf(t, step).map((spec, i) => (
        <Field key={spec.name}>
          <FieldLabel>{spec.label}</FieldLabel>
          {spec.password ? (
            <PasswordInput size="large" name={spec.name} autoComplete={spec.autoComplete} required value={values[spec.name] ?? ""} onValueChange={(value) => setValues((previous) => ({ ...previous, [spec.name]: value }))} {...(i === 0 ? { ref: first } : {})} />
          ) : (
            <Input size="large" name={spec.name} autoComplete={spec.autoComplete} required={!spec.optional} spellCheck={false} value={values[spec.name] ?? ""} onValueChange={(value) => setValues((previous) => ({ ...previous, [spec.name]: value }))} {...(i === 0 ? { ref: first } : {})} />
          )}
          {spec.description ? <FieldDescription>{spec.description}</FieldDescription> : null}
        </Field>
      ))}
      <Button type="submit" appearance="primary" size="large" loading={busy}>
        {buttonOf(t, step)}
      </Button>
    </form>
  );
}

/** The page a sign-in tab shows when it was opened by a running app (see `RETURN_PARAM`). */
export function SignedInTab({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("signIn");
  useEffect(() => {
    onClose();
  }, [onClose]);
  return (
    <AuthShell title={t(($) => $.signedIn.title)}>
      <Alert intent="success">
        <AlertDescription>{t(($) => $.signedIn.detail)}</AlertDescription>
        <AlertActions>
          <Button appearance="secondary" size="small" onClick={() => window.close()}>
            {t(($) => $.signedIn.close)}
          </Button>
        </AlertActions>
      </Alert>
    </AuthShell>
  );
}
