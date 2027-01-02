// The secret detector's findings on a request (DOC-30 §3.17.7, OQ 38): where each is in the draft,
// and what "Move to a secret variable" does with it: the value goes to my secret store for the
// active environment, and the field becomes `{{name}}`. A finding in a body or a rule has no one
// field to move; it is kept on purpose or edited by hand.
import { i18n } from "@/i18n/i18n";
import type { MightyClient } from "@/app/client";
import type { ApiFinding, ApiItemDraft } from "@/gen/api";
import { valueText } from "./variables";

/** Headers a sample leaves out anyway (the server's `LEFT_OUT`, DOC-30 §3.6): their findings never block a publish. */
const LEFT_OUT = ["authorization", "proxy-authorization", "cookie", "x-api-key", "x-auth-token"];

export interface Where {
  /** `header X-Api-Key`, `query token`, `variable name`. */
  label: string;
  value: string;
  /** The name a secret variable would take. */
  name: string;
  /** The draft with this field set to `value`. */
  with(draft: ApiItemDraft, value: string): ApiItemDraft;
  /** A header or parameter a sample leaves out. */
  leftOut: boolean;
}

const NAME = /[^A-Za-z0-9_]+/g;
/** A variable name from a field's name: `X-Api-Key` becomes `x_api_key`. */
export const variableName = (field: string): string => {
  const cleaned = field.toLowerCase().replace(NAME, "_").replace(/^[^a-z_]+/, "_").slice(0, 64);
  return cleaned === "" ? "secret" : cleaned;
};

/** The field a finding's `place` names in `draft`, or null for a place with no single field. */
export function whereOf(draft: ApiItemDraft, place: string): Where | null {
  const [kind, rest = ""] = [place.slice(0, place.indexOf(".")), place.slice(place.indexOf(".") + 1)];
  const n = Number(rest);
  if (kind === "params" && Number.isInteger(n) && draft.params[n]) {
    const p = draft.params[n]!;
    return { label: `${p.in} ${p.name}`, value: p.value, name: variableName(p.name), with: (d, value) => ({ ...d, params: d.params.map((x, i) => (i === n ? { ...x, value } : x)) }), leftOut: p.in === "cookie" || (p.in === "header" && LEFT_OUT.includes(p.name.toLowerCase())) };
  }
  if (kind === "headers" && Number.isInteger(n) && draft.headers[n]) {
    const h = draft.headers[n]!;
    return { label: `header ${h.name}`, value: h.value, name: variableName(h.name), with: (d, value) => ({ ...d, headers: d.headers.map((x, i) => (i === n ? { ...x, value } : x)) }), leftOut: LEFT_OUT.includes(h.name.toLowerCase()) };
  }
  if (kind === "variables" && rest in draft.variables) return { label: `variable ${rest}`, value: valueText(draft.variables[rest]), name: variableName(rest), with: (d, value) => ({ ...d, variables: { ...d.variables, [rest]: value } }), leftOut: false };
  return null;
}

/** A saved message by its name, for a finding in it (`websocket.messages.2.text`). */
const messageAt = (draft: ApiItemDraft, place: string): string | undefined => {
  const m = draft.websocket?.messages[Number(/^websocket\.messages\.(\d+)/.exec(place)?.[1])];
  return m && i18n.t(($) => $.websocket.place, { ns: "api", name: m.name });
};

/** The place of a finding in words, for a finding with no field of its own (`body.text`). */
export const placeLabel = (draft: ApiItemDraft, f: ApiFinding): string =>
  f.place === "scripts.before" || f.place === "scripts.after"
    ? i18n.t(($) => $.scripts.place, { ns: "api", script: f.place === "scripts.before" ? i18n.t(($) => $.scripts.before, { ns: "api" }) : i18n.t(($) => $.scripts.after, { ns: "api" }) })
    : (whereOf(draft, f.place)?.label ?? messageAt(draft, f.place) ?? f.place);

/** Findings that would stop a publish: not on a field a sample leaves out, as my notes. */
export const blocking = (draft: ApiItemDraft, findings: readonly ApiFinding[]): ApiFinding[] => findings.filter((f) => f.place !== "notes" && !whereOf(draft, f.place)?.leftOut);

/** The secret's field in my store for an environment (VariablesPanel's). */
export const secretField = (env: string, name: string) => `environments.${env}.variables.${name}`;

/** Puts the value in my secret store and returns the draft with the field set to `{{name}}`. */
export async function moveToSecret(client: MightyClient, connId: string, env: string, draft: ApiItemDraft, place: string): Promise<ApiItemDraft> {
  const at = whereOf(draft, place);
  if (!at) throw new Error(place);
  await client.api.mine.secrets.set({ connId, field: secretField(env, at.name), value: at.value });
  return at.with(draft, `{{${at.name}}}`);
}
