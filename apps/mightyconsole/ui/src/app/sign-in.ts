// The signed-out page (DOC-25 §3.2.5, §3.2.6): what it must show, from the `<meta>` the server
// writes and the URL; the page itself is `sign-in-page.tsx`. The server writes
// `<meta name="mightyconsole-auth" content="signed-out">` when the browser has no session, with
// the pre-session token of the built-in accounts (`mightyconsole-pre`), whether sign-up is open
// (`mightyconsole-signup`) and the IdP's name when OIDC is configured (`mightyconsole-idp`). Every
// POST carries the pre-session token in `X-Mightyconsole-Csrf` (the server also checks its cookie
// and the Origin). The page never sends the person to the IdP by itself (TSK-135, question d): it
// waits for a click, so an error stays on screen and a person who just signed out is not sent
// straight back.
import { i18n } from "@/i18n/i18n";
import { readRouterConfig } from "./router";

export const AUTH_META = "mightyconsole-auth";
export const IDP_META = "mightyconsole-idp";
export const PRE_META = "mightyconsole-pre";
export const SIGNUP_META = "mightyconsole-signup";
export const CSRF_HEADER = "X-Mightyconsole-Csrf";

/** The query parameter of the sign-in tab that a running app opens to sign in again. */
export const RETURN_PARAM = "mc_return";
/** The channel the sign-in tab tells the app tab on that it is done. */
export const RETURN_CHANNEL = "mightyconsole-signed-in";

/** One failed OIDC sign-in, as the page says it (DOC-25 §3.2.2): what happened, what to do. */
export interface LoginFailure {
  readonly code: string;
  /** The IdP's name, which the words name. */
  readonly idp: string;
  readonly title: string;
  readonly detail: string;
  /** The label of the one primary action, when the person can try again. */
  readonly retry: string | null;
}

/**
 * What a failed OIDC sign-in's code means, in the UI's language when it is asked (the page asks
 * at render, so a language change re-words it). The reason never reaches the browser (it is in
 * the audit log), so each message says whose account is the problem and who can fix it.
 */
export function loginFailure(code: string, idp: string): LoginFailure {
  switch (code) {
    case "unreachable":
      return { code, idp, title: i18n.t(($) => $.failure.unreachable.title, { ns: "signIn", idp }), detail: i18n.t(($) => $.failure.unreachable.detail, { ns: "signIn", idp }), retry: i18n.t(($) => $.failure.tryAgain, { ns: "signIn" }) };
    case "denied":
      return { code, idp, title: i18n.t(($) => $.failure.denied.title, { ns: "signIn", idp }), detail: i18n.t(($) => $.failure.denied.detail, { ns: "signIn", idp }), retry: i18n.t(($) => $.failure.tryAgain, { ns: "signIn" }) };
    case "disabled":
      return { code, idp, title: i18n.t(($) => $.failure.disabled.title, { ns: "signIn" }), detail: i18n.t(($) => $.failure.disabled.detail, { ns: "signIn", idp }), retry: null };
    case "expired":
      return { code, idp, title: i18n.t(($) => $.failure.expired.title, { ns: "signIn" }), detail: i18n.t(($) => $.failure.expired.detail, { ns: "signIn" }), retry: i18n.t(($) => $.failure.startAgain, { ns: "signIn" }) };
    case "busy":
      return { code, idp, title: i18n.t(($) => $.failure.busy.title, { ns: "signIn" }), detail: i18n.t(($) => $.failure.busy.detail, { ns: "signIn" }), retry: i18n.t(($) => $.failure.tryAgain, { ns: "signIn" }) };
    default:
      // `invalid` and anything unknown: the page does not guess.
      return { code: "invalid", idp, title: i18n.t(($) => $.failure.invalid.title, { ns: "signIn" }), detail: i18n.t(($) => $.failure.invalid.detail, { ns: "signIn" }), retry: i18n.t(($) => $.failure.startAgain, { ns: "signIn" }) };
  }
}

/** What an account route's error code means; null for a code this build does not know. */
export function accountError(code: string): string | null {
  switch (code) {
    case "invalid":
      return i18n.t(($) => $.error.invalid, { ns: "signIn" });
    case "disabled":
      return i18n.t(($) => $.error.disabled, { ns: "signIn" });
    case "too_many":
      return i18n.t(($) => $.error.tooMany, { ns: "signIn" });
    case "busy":
      return i18n.t(($) => $.error.busy, { ns: "signIn" });
    case "expired":
      return i18n.t(($) => $.error.expired, { ns: "signIn" });
    case "invalid_link":
      return i18n.t(($) => $.error.invalidLink, { ns: "signIn" });
    case "invalid_username":
      return i18n.t(($) => $.error.invalidUsername, { ns: "signIn" });
    case "invalid_display_name":
      return i18n.t(($) => $.error.invalidDisplayName, { ns: "signIn" });
    case "username_taken":
      return i18n.t(($) => $.error.usernameTaken, { ns: "signIn" });
    case "signup_off":
      return i18n.t(($) => $.error.signupOff, { ns: "signIn" });
    case "forbidden":
      return i18n.t(($) => $.error.forbidden, { ns: "signIn" });
    default:
      return null;
  }
}

/** Why the password policy refused a new password; null for a reason this build does not know. */
export function passwordReason(reason: string): string | null {
  switch (reason) {
    case "too_short":
      return i18n.t(($) => $.password.tooShort, { ns: "signIn" });
    case "too_long":
      return i18n.t(($) => $.password.tooLong, { ns: "signIn" });
    case "contains_username":
      return i18n.t(($) => $.password.containsUsername, { ns: "signIn" });
    case "common":
      return i18n.t(($) => $.password.common, { ns: "signIn" });
    default:
      return null;
  }
}

/** What the signed-out page shows, or `signed-in` when the app may start. */
export type SignInState =
  | { readonly kind: "signed-in" }
  | {
      readonly kind: "page";
      /** The pre-session token of the built-in accounts; empty when this server offers the IdP only. */
      readonly pre: string;
      readonly basePath: string;
      /** Where to go once signed in. */
      readonly next: string;
      readonly signup: boolean;
      /** The IdP's name and its sign-in, when OIDC is configured. */
      readonly idp: { readonly name: string; readonly href: string } | null;
      /** A setup link's token (from the fragment). */
      readonly setupToken: string | null;
      /** A failed OIDC sign-in. */
      readonly failure: LoginFailure | null;
    };

function meta(doc: Document, name: string): string {
  return doc.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? "";
}

/** What a page load shows: the app, or the sign-in page with the failure of the last attempt. */
export function signInState(doc: Document = document, location: Location | URL = window.location): SignInState {
  if (meta(doc, AUTH_META) !== "signed-out") return { kind: "signed-in" };
  const { basePath } = readRouterConfig(doc);
  const params = new URLSearchParams(location.search);
  const error = params.get("login_error");
  params.delete("login_error");
  const search = params.toString();
  const setup = /^#setup=([0-9a-f]{64})$/.exec(location.hash);
  const next = `${location.pathname}${search ? `?${search}` : ""}${setup ? "" : location.hash}`;
  const login = `${basePath}/auth/login?next=${encodeURIComponent(next)}`;
  const idpName = meta(doc, IDP_META);
  return {
    kind: "page",
    pre: meta(doc, PRE_META),
    basePath,
    next,
    signup: meta(doc, SIGNUP_META) === "open",
    idp: idpName ? { name: idpName, href: login } : null,
    setupToken: setup ? setup[1]! : null,
    failure: error === null ? null : loginFailure(error, idpName || i18n.t(($) => $.yourIdp, { ns: "signIn" })),
  };
}

/** The answer of a POST to the account routes. */
export interface AuthAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export type Post = (path: string, body: Record<string, unknown>) => Promise<AuthAnswer>;

/** A POST as the routes want it: JSON, the pre-session token, same-origin cookies. */
export function postWith(pre: string, fetchImpl: typeof fetch = fetch): Post {
  return async (path, body) => {
    const response = await fetchImpl(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", [CSRF_HEADER]: pre },
      body: JSON.stringify(body),
    });
    let parsed: Record<string, unknown> = {};
    try {
      parsed = (await response.json()) as Record<string, unknown>;
    } catch {
      // not JSON (a proxy's page): the status says enough
    }
    return { status: response.status, body: parsed };
  };
}

/** The message for a refused POST, in the UI's language when it is asked. */
export function refusal(answer: AuthAnswer): string {
  const error = typeof answer.body["error"] === "string" ? (answer.body["error"] as string) : "";
  if (error === "weak_password") {
    const reason = typeof answer.body["reason"] === "string" ? (answer.body["reason"] as string) : "";
    return passwordReason(reason) ?? i18n.t(($) => $.password.weak, { ns: "signIn" });
  }
  if (answer.status === 429) return accountError("too_many")!;
  return accountError(error) ?? i18n.t(($) => $.error.refused, { ns: "signIn", status: String(answer.status) });
}
