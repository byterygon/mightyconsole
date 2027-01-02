// The API profile (DOC-30 §3.1, §3.7, §3.17.2): the spec link and how it is fetched
// (`fields.spec`, its password or header value the secret `spec.secret`), the environments (name,
// base URL, colour, protected, shared variables), TLS and "On this server's machine". The API's
// own credentials are secrets `environments.<id>.schemes.<scheme>`; the server names every secret
// by its field path, so the browser keys are the same.
import type { ApiAfterRule } from "@/gen/api";
import type { Values } from "./variables";
import { i18n } from "@/i18n/i18n";
import type { ProfileRecord } from "@/profiles/record";
import type { ProfileSchema } from "../types";

export type SpecCredential = "none" | "basic" | "header";

/** How a document of the API is asked for; its value is a secret (`spec.secret`, `schema.secret`). */
export interface DocumentCredential {
  credential: SpecCredential;
  username?: string;
  headerName?: string;
}

export interface SpecSource extends DocumentCredential {
  link: string;
  definition?: string;
}

export interface Environment {
  id: string;
  name: string;
  baseUrl: string;
  color?: string;
  protected?: boolean;
  variables?: Values;
  /** The environment it builds on, by id: its variables only (DOC-40 §4.1). */
  base?: string;
  /** The login requests: the form does not show them, and keeps them. */
  logins?: unknown;
  /** Its other addresses (DOC-41 §1, question 3; §8.1). */
  graphqlUrl?: string;
  subscriptionUrl?: string;
  grpcUrl?: string;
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
  return { link: str(s["link"]), ...credentialOf(s), ...(typeof s["definition"] === "string" ? { definition: s["definition"] } : {}) };
}

function credentialOf(s: Record<string, unknown>): DocumentCredential {
  return {
    credential: s["credential"] === "basic" || s["credential"] === "header" ? s["credential"] : "none",
    ...(typeof s["username"] === "string" ? { username: s["username"] } : {}),
    ...(typeof s["headerName"] === "string" ? { headerName: s["headerName"] } : {}),
  };
}

/** What the API is asked for its GraphQL and gRPC schemas with (DOC-41 §1, question 4). */
export const schemaCredentialOf = (fields: Record<string, unknown>): DocumentCredential => credentialOf(object(fields["schema"]));

/** `given` as the record keeps it: only the fields of its kind. */
export const credentialFields = ({ credential, username, headerName }: DocumentCredential): Record<string, string> => ({ credential, ...(credential === "basic" ? { username: username ?? "" } : {}), ...(credential === "header" ? { headerName: headerName ?? "" } : {}) });

/** The general TLS settings with `patch`, without empty texts; the hosts with settings of their own (DOC-40 §6.1), which the form does not show, are kept. Null when nothing is left. */
export const withTls = (tls: Record<string, unknown>, patch: Record<string, string>): Record<string, unknown> | null => {
  const next = Object.entries({ ...tls, ...patch }).filter(([, v]) => (Array.isArray(v) ? v.length > 0 : typeof v === "string" && v !== ""));
  return next.length > 0 ? Object.fromEntries(next) : null;
};

/** Where GraphQL, its subscriptions and gRPC go, when it is not below the base URL. */
const MORE_URLS = ["graphqlUrl", "subscriptionUrl", "grpcUrl"] as const;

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
      ...(Object.keys(object(o["variables"])).length > 0 ? { variables: object(o["variables"]) as Values } : {}),
      ...(typeof o["base"] === "string" ? { base: o["base"] } : {}),
      ...(o["logins"] !== undefined ? { logins: o["logins"] } : {}),
      ...Object.fromEntries(MORE_URLS.filter((name) => typeof o[name] === "string").map((name) => [name, o[name]])),
    };
  });
}

/** The API's shared variables, for every environment (DOC-40 §4.1). */
export const sharedOf = (fields: Record<string, unknown>): Values => object(fields["variables"]) as Values;

/** The API's after-response rules, which run before every folder's and request's (DOC-30 §3.16). */
export const afterOf = (fields: Record<string, unknown>): ApiAfterRule[] => (Array.isArray(fields["after"]) ? (fields["after"] as ApiAfterRule[]) : []);

/** A new environment id from its name: letters, digits, - and _, once in the API. */
export function environmentId(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "env";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** The secret key of the API's credential for `scheme` in environment `env`. */
export const schemeSecret = (env: string, scheme: string) => `environments.${env}.schemes.${scheme}`;

/** The secret key of a part of my own method `name` in environment `env` (DOC-40 §3.2). */
export const mySchemeSecret = (env: string, name: string, part: string) => `environments.${env}.mySchemes.${name}.${part}`;

// --- Extra schemes (DOC-30 §3.16, OQ 66) ---------------------------------------------------------
// The auth types a spec cannot declare, kept on the profile by the API's editors. Their settings
// are target fields: a change takes the scheme's secrets, the API's and everyone's.

export const EXTRA_TYPES = ["jwtBearer", "awsSigV4", "oauth2ClientCredentials", "oauth2Password", "digest"] as const;
export type ExtraType = (typeof EXTRA_TYPES)[number];
export type ExtraScheme = { type: ExtraType; name: string } & Record<string, unknown>;
export const JWT_ALGORITHMS = ["HS256", "HS384", "HS512", "RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "EdDSA"] as const;
/** At most this many (the server's limit). */
export const MAX_EXTRA = 20;

/** The secret parts of each type, the one that decides whose credential is used first (as the server reads them). */
export type ExtraPart = "privateKey" | "accessKeyId" | "secretAccessKey" | "sessionToken" | "clientSecret" | "username" | "password";
export const PARTS: Record<ExtraType, readonly { part: ExtraPart; optional?: boolean; multiline?: boolean }[]> = {
  jwtBearer: [{ part: "privateKey", multiline: true }],
  awsSigV4: [{ part: "secretAccessKey" }, { part: "accessKeyId" }, { part: "sessionToken", optional: true }],
  oauth2ClientCredentials: [{ part: "clientSecret" }],
  oauth2Password: [{ part: "password" }, { part: "username" }, { part: "clientSecret", optional: true }],
  digest: [{ part: "password" }, { part: "username" }],
};

/** A new scheme of a type with its settings' starting values; the name is kept across a type change. */
export function newExtra(type: ExtraType, name: string): ExtraScheme {
  switch (type) {
    case "jwtBearer":
      return { type, name, algorithm: "HS256" };
    case "awsSigV4":
      return { type, name, region: "", service: "" };
    case "oauth2ClientCredentials":
    case "oauth2Password":
      return { type, name, tokenUrl: "", clientId: "", scopes: [], clientAuth: "basic" };
    case "digest":
      return { type, name };
  }
}

export function extraSchemesOf(fields: Record<string, unknown>): ExtraScheme[] {
  const all = fields["extraSchemes"];
  if (!Array.isArray(all)) return [];
  return all.filter((x): x is ExtraScheme => typeof x === "object" && x !== null && EXTRA_TYPES.includes((x as { type?: ExtraType }).type as ExtraType) && typeof (x as { name?: unknown }).name === "string");
}

/** The API's list with `shown` in place of the ones the form shows: those of a type it does not know stay, or their secrets would go. */
export function withExtraSchemes(fields: Record<string, unknown>, shown: readonly ExtraScheme[]): unknown[] | null {
  const known: unknown[] = extraSchemesOf(fields);
  const all = Array.isArray(fields["extraSchemes"]) ? (fields["extraSchemes"] as unknown[]) : [];
  const next = [...shown, ...all.filter((x) => !known.includes(x))];
  return next.length > 0 ? next : null;
}

/** A part's secret field: `environments.<id>.schemes.<scheme>.<part>`. */
export const partSecret = (env: string, scheme: string, part: string) => `${schemeSecret(env, scheme)}.${part}`;

/** The schemes the API's stored secrets name: what the form lists before a Test. */
export function storedSchemes(stored: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const key of stored) {
    const m = /^environments\.[^.]+\.schemes\.([^.]+)/.exec(key);
    if (m) out.add(m[1]!);
  }
  return [...out];
}

const isUrl = (text: string, schemes: readonly string[]) => {
  try {
    const u = new URL(text.trim());
    return schemes.includes(u.protocol) && u.host !== "";
  } catch {
    return false;
  }
};
const HTTP = ["http:", "https:"];
const isHttpUrl = (text: string) => isUrl(text, HTTP);

/** What is wrong with a document's credential, by field (the server's `check_credential`). */
function credentialProblems(at: string, { credential, username = "", headerName = "" }: DocumentCredential): Record<string, string> {
  if (credential === "basic" && username.trim() === "") return { [`${at}.username`]: i18n.t(($) => $.form.required, { ns: "api" }) };
  if (credential === "header" && !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(headerName)) return { [`${at}.headerName`]: i18n.t(($) => $.form.headerName, { ns: "api" }) };
  // The schema's travels as gRPC metadata too, where these names are the protocol's.
  if (credential === "header" && at === "schema" && /^grpc-|-bin$/i.test(headerName)) return { [`${at}.headerName`]: i18n.t(($) => $.form.headerNameGrpc, { ns: "api" }) };
  return {};
}

/** `https://user:pw@host`: a secret everyone who uses the API could read. */
const hasLogin = (text: string): boolean => /^[a-z+.-]+:[/\\]*[^/\\?#]*@/i.test(text.trim());

/** What is wrong with an environment's other addresses, by field; an empty one is not set. */
function addressProblems(e: Environment): Record<string, string> {
  const out: Record<string, string> = {};
  const { graphqlUrl = "", subscriptionUrl = "", grpcUrl = "" } = e;
  const query = i18n.t(($) => $.form.noQueryHere, { ns: "api" });
  if (graphqlUrl.trim() !== "" && !isHttpUrl(graphqlUrl)) out["graphqlUrl"] = i18n.t(($) => $.form.httpAddress, { ns: "api" });
  else if (/[?#]/.test(graphqlUrl)) out["graphqlUrl"] = query;
  if (subscriptionUrl.trim() !== "" && !isUrl(subscriptionUrl, [...HTTP, "ws:", "wss:"])) out["subscriptionUrl"] = i18n.t(($) => $.form.socketAddress, { ns: "api" });
  else if (/[?#]/.test(subscriptionUrl)) out["subscriptionUrl"] = query;
  if (grpcUrl.trim() !== "" && !isHttpUrl(grpcUrl)) out["grpcUrl"] = i18n.t(($) => $.form.httpAddress, { ns: "api" });
  else if (grpcUrl.trim() !== "" && (new URL(grpcUrl.trim()).pathname !== "/" || /[?#]/.test(grpcUrl))) out["grpcUrl"] = i18n.t(($) => $.form.grpcAddress, { ns: "api" });
  for (const [name, url] of Object.entries({ graphqlUrl, subscriptionUrl, grpcUrl })) if (hasLogin(url)) out[name] = i18n.t(($) => $.form.noLoginHere, { ns: "api" });
  return out;
}

/** Whether an API sends in clear text: one of its base URLs is http:// (§3.8.2, OQ 4). */
export const unencrypted = (record: Pick<ProfileRecord, "fields">) => environmentsOf(record.fields).some((e) => e.baseUrl.trim().toLowerCase().startsWith("http://"));

/** Why the environment `env` cannot build on its base, or null (the server's `check_bases`). */
function baseProblem(envs: readonly Environment[], env: Environment): string | null {
  const chain = [env];
  for (let base = env.base; base !== undefined; base = chain.at(-1)!.base) {
    const next = envs.find((e) => e.id === base);
    if (!next) return i18n.t(($) => $.form.baseGone, { ns: "api" });
    const circle = chain.includes(next);
    chain.push(next);
    const names = chain.map((e) => e.name).join(", ");
    if (circle) return i18n.t(($) => $.form.baseCircle, { ns: "api", names });
    if (chain.length > 4) return i18n.t(($) => $.form.baseLong, { ns: "api", names });
  }
  return null;
}

export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({ fields: { spec: null, environments: [], onServerHost: false }, secrets: {}, extras: {} }),
  validate(record, purpose) {
    const errors: Record<string, string> = {};
    const spec = specOf(record.fields);
    if (spec && spec.link.trim() !== "" && !isHttpUrl(spec.link)) errors["spec.link"] = i18n.t(($) => $.form.httpAddress, { ns: "api" });
    if (spec) Object.assign(errors, credentialProblems("spec", spec));
    Object.assign(errors, credentialProblems("schema", schemaCredentialOf(record.fields)));
    const envs = environmentsOf(record.fields);
    // Test proposes the environments from the spec's servers (DOC-30 §3.9), so only Save needs one.
    if (envs.length === 0 && purpose !== "test") errors["environments"] = i18n.t(($) => $.form.oneEnvironment, { ns: "api" });
    const names = new Set<string>();
    envs.forEach((e, n) => {
      if (e.name.trim() === "") errors[`environments.${n}.name`] = i18n.t(($) => $.form.required, { ns: "api" });
      else if (names.has(e.name.trim())) errors[`environments.${n}.name`] = i18n.t(($) => $.form.nameTaken, { ns: "api" });
      names.add(e.name.trim());
      const base = baseProblem(envs, e);
      if (base) errors[`environments.${n}.base`] = base;
      if (!isHttpUrl(e.baseUrl)) errors[`environments.${n}.baseUrl`] = i18n.t(($) => $.form.httpAddress, { ns: "api" });
      else if (/[?#]/.test(e.baseUrl)) errors[`environments.${n}.baseUrl`] = i18n.t(($) => $.form.noQuery, { ns: "api" });
      for (const [name, problem] of Object.entries(addressProblems(e))) errors[`environments.${n}.${name}`] = problem;
    });
    const schemeNames = new Set<string>();
    extraSchemesOf(record.fields).forEach((x, n) => {
      const at = `extraSchemes.${n}`;
      // Letters, digits, - and _, no dot: a part is never read as another scheme's name.
      if (!/^[A-Za-z0-9_-]+$/.test(x.name)) errors[`${at}.name`] = i18n.t(($) => $.extra.nameRule, { ns: "api" });
      else if (schemeNames.has(x.name)) errors[`${at}.name`] = i18n.t(($) => $.extra.nameTaken, { ns: "api" });
      schemeNames.add(x.name);
      const need = (key: string) => {
        if (String(x[key] ?? "").trim() === "") errors[`${at}.${key}`] = i18n.t(($) => $.form.required, { ns: "api" });
      };
      if (x.type === "awsSigV4") ["region", "service"].forEach(need);
      if (x.type === "oauth2ClientCredentials" || x.type === "oauth2Password") {
        need("clientId");
        if (!isHttpUrl(String(x["tokenUrl"] ?? ""))) errors[`${at}.tokenUrl`] = i18n.t(($) => $.form.httpAddress, { ns: "api" });
      }
    });
    return errors;
  },
  typing(fields) {
    const errors: Record<string, string> = {};
    const spec = specOf(fields);
    if (spec?.credential === "header" && /[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(spec.headerName ?? "")) errors["spec.headerName"] = i18n.t(($) => $.form.headerName, { ns: "api" });
    environmentsOf(fields).forEach((e, n) => {
      if (/[?#]/.test(e.baseUrl)) errors[`environments.${n}.baseUrl`] = i18n.t(($) => $.form.noQuery, { ns: "api" });
    });
    extraSchemesOf(fields).forEach((x, n) => {
      if (/[^A-Za-z0-9_-]/.test(x.name)) errors[`extraSchemes.${n}.name`] = i18n.t(($) => $.extra.nameRule, { ns: "api" });
    });
    return errors;
  },
  migrations: {},
};


// --- The set-up list (DOC-30 §3.17.8, OQ 81) -----------------------------------------------------

/** What the API's editors ask each person to set for an environment. */
export type SetupKind = "variable" | "secret" | "credential";
export interface SetupItem {
  kind: SetupKind;
  /** A variable's name, or a security scheme's. */
  name: string;
  note?: string;
}
export const MAX_SETUP = 50;

export function setupOf(fields: Record<string, unknown>): SetupItem[] {
  const all = Array.isArray(fields["setup"]) ? (fields["setup"] as unknown[]) : [];
  return all.flatMap((raw): SetupItem[] => {
    const o = object(raw);
    const kind = o["kind"];
    const name = str(o["name"]);
    return (kind === "variable" || kind === "secret" || kind === "credential") && name !== "" ? [{ kind, name, ...(typeof o["note"] === "string" && o["note"] !== "" ? { note: o["note"] } : {}) }] : [];
  });
}
