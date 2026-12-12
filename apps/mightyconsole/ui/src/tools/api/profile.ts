// The API profile (DOC-30 §3.1, §3.7, §3.17.2): the spec link and how it is fetched
// (`fields.spec`, its password or header value the secret `spec.secret`), the environments (name,
// base URL, colour, protected, shared variables), TLS and "On this server's machine". The API's
// own credentials are secrets `environments.<id>.schemes.<scheme>`; the server names every secret
// by its field path, so the browser keys are the same.
import { i18n } from "@/i18n/i18n";
import type { ProfileRecord } from "@/profiles/record";
import type { ProfileSchema } from "../types";

export type SpecCredential = "none" | "basic" | "header";

export interface SpecSource {
  link: string;
  credential: SpecCredential;
  username?: string;
  headerName?: string;
  definition?: string;
}

export interface Environment {
  id: string;
  name: string;
  baseUrl: string;
  color?: string;
  protected?: boolean;
  variables?: Record<string, string>;
}

/** An environment's colours (§3.17.2): status colours, so production reads as danger. */
export const ENV_COLORS = ["green", "amber", "red", "blue", "grey"] as const;
export type EnvColor = (typeof ENV_COLORS)[number];

/** The text colour class of an environment's colour. */
export const ENV_TEXT: Record<EnvColor, string> = {
  green: "text-success-fg",
  amber: "text-warning-fg",
  red: "text-danger-fg",
  blue: "text-info-fg",
  grey: "text-fg-muted",
};

const object = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The colour of an environment: its own, else red when its name says prod (§3.17.2), else green. */
export function envColor(env: Pick<Environment, "name" | "color">): EnvColor {
  const own = ENV_COLORS.find((c) => c === env.color);
  if (own) return own;
  return /prod/i.test(env.name) ? "red" : "green";
}

export function specOf(fields: Record<string, unknown>): SpecSource | null {
  const spec = fields["spec"];
  if (typeof spec !== "object" || spec === null) return null;
  const s = object(spec);
  const credential = s["credential"] === "basic" || s["credential"] === "header" ? s["credential"] : "none";
  return {
    link: str(s["link"]),
    credential,
    ...(typeof s["username"] === "string" ? { username: s["username"] } : {}),
    ...(typeof s["headerName"] === "string" ? { headerName: s["headerName"] } : {}),
    ...(typeof s["definition"] === "string" ? { definition: s["definition"] } : {}),
  };
}

export function environmentsOf(fields: Record<string, unknown>): Environment[] {
  const all = Array.isArray(fields["environments"]) ? (fields["environments"] as unknown[]) : [];
  return all.map((e) => {
    const o = object(e);
    return {
      id: str(o["id"]),
      name: str(o["name"]),
      baseUrl: str(o["baseUrl"]),
      ...(typeof o["color"] === "string" ? { color: o["color"] } : {}),
      ...(o["protected"] === true ? { protected: true } : {}),
      ...(Object.keys(object(o["variables"])).length > 0 ? { variables: object(o["variables"]) as Record<string, string> } : {}),
    };
  });
}

/** A new environment id from its name: letters, digits, - and _, once in the API. */
export function environmentId(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "env";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** The secret key of the API's credential for `scheme` in environment `env`. */
export const schemeSecret = (env: string, scheme: string) => `environments.${env}.schemes.${scheme}`;

/** The schemes the API's stored secrets name: what the form lists before a Test. */
export function storedSchemes(stored: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const key of stored) {
    const m = /^environments\.[^.]+\.schemes\.([^.]+)/.exec(key);
    if (m) out.add(m[1]!);
  }
  return [...out];
}

const isHttpUrl = (text: string) => {
  try {
    const u = new URL(text.trim());
    return (u.protocol === "http:" || u.protocol === "https:") && u.host !== "";
  } catch {
    return false;
  }
};

/** Whether an API sends in clear text: one of its base URLs is http:// (§3.8.2, OQ 4). */
export const unencrypted = (record: Pick<ProfileRecord, "fields">) => environmentsOf(record.fields).some((e) => e.baseUrl.trim().toLowerCase().startsWith("http://"));

export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({ fields: { spec: { link: "", credential: "none" }, environments: [], onServerHost: false }, secrets: {}, extras: {} }),
  validate(record, purpose) {
    const errors: Record<string, string> = {};
    const spec = specOf(record.fields);
    if (spec && spec.link.trim() !== "" && !isHttpUrl(spec.link)) errors["spec.link"] = i18n.t(($) => $.form.httpAddress, { ns: "api" });
    if (spec?.credential === "basic" && (spec.username ?? "").trim() === "") errors["spec.username"] = i18n.t(($) => $.form.required, { ns: "api" });
    if (spec?.credential === "header" && !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(spec.headerName ?? "")) errors["spec.headerName"] = i18n.t(($) => $.form.headerName, { ns: "api" });
    const envs = environmentsOf(record.fields);
    // Test proposes the environments from the spec's servers (DOC-30 §3.9), so only Save needs one.
    if (envs.length === 0 && purpose !== "test") errors["environments"] = i18n.t(($) => $.form.oneEnvironment, { ns: "api" });
    const names = new Set<string>();
    envs.forEach((e, n) => {
      if (e.name.trim() === "") errors[`environments.${n}.name`] = i18n.t(($) => $.form.required, { ns: "api" });
      else if (names.has(e.name.trim())) errors[`environments.${n}.name`] = i18n.t(($) => $.form.nameTaken, { ns: "api" });
      names.add(e.name.trim());
      if (!isHttpUrl(e.baseUrl)) errors[`environments.${n}.baseUrl`] = i18n.t(($) => $.form.httpAddress, { ns: "api" });
      else if (/[?#]/.test(e.baseUrl)) errors[`environments.${n}.baseUrl`] = i18n.t(($) => $.form.noQuery, { ns: "api" });
    });
    return errors;
  },
  migrations: {},
};

