// The Databases profile (DOC-33 §3.1): engine (PostgreSQL only), host and port, database and user,
// the password (a secret), TLS (on by default with the system's CAs, OQ 16; the client key a
// secret), the application name and a default row limit. The server reads the same fields
// (`server/src/tools/db/profile.rs`, `profiles/connect.rs` `db`). Pure, so the form and the tests share it.
import { badNumber } from "@/profiles/record";
import type { FieldErrors, ProfileSchema } from "../types";
import { i18n } from "@/i18n/i18n";
import { isMapSource } from "./map-source";

export const ENGINE = "postgresql";
export const DEFAULT_PORT = 5432;
export const DEFAULT_APPLICATION_NAME = "Mightyconsole";
/** PostgreSQL keeps 63 bytes of an application name. */
const MAX_APPLICATION_NAME = 63;
const MAX_PORT = 65535;
/** The largest row limit the form takes (JavaScript's exact integers). */
export const MAX_ROW_LIMIT = Number.MAX_SAFE_INTEGER;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export interface DbTls {
  enabled: boolean;
  caPem: string;
  clientCertPem: string;
  serverName: string;
}

export function tlsOf(fields: Record<string, unknown>): DbTls {
  const tls = record(fields["tls"]);
  return { enabled: tls["enabled"] === true, caPem: text(tls["caPem"]), clientCertPem: text(tls["clientCertPem"]), serverName: text(tls["serverName"]) };
}

/** TLS is off: the connection is marked Unencrypted (DOC-33 §3.1, OQ 31). */
export const unencrypted = (fields: Record<string, unknown>): boolean => (isMapSource(fields) ? /^\s*http:/i.test(text(fields["url"])) : !tlsOf(fields).enabled);

/** The default row limit of the profile, when it sets one. */
export function rowLimitOf(fields: Record<string, unknown>): number | null {
  const n = fields["defaultRowLimit"];
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

const MESSAGES = {
  hostRequired: () => i18n.t(($) => $.invalid.hostRequired, { ns: "db" }),
  port: () => i18n.t(($) => $.invalid.port, { ns: "db" }),
  databaseRequired: () => i18n.t(($) => $.invalid.databaseRequired, { ns: "db" }),
  userRequired: () => i18n.t(($) => $.invalid.userRequired, { ns: "db" }),
  applicationName: () => i18n.t(($) => $.invalid.applicationName, { ns: "db" }),
  rowLimit: () => i18n.t(($) => $.invalid.rowLimit, { ns: "db" }),
  certNeedsKey: () => i18n.t(($) => $.invalid.certNeedsKey, { ns: "db" }),
  keyNeedsCert: () => i18n.t(($) => $.invalid.keyNeedsCert, { ns: "db" }),
};
const message = (key: keyof typeof MESSAGES) => MESSAGES[key]();

export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({
    fields: { engine: ENGINE, host: "", port: DEFAULT_PORT, database: "", user: "", tls: { enabled: true }, applicationName: DEFAULT_APPLICATION_NAME },
    secrets: {},
    extras: {},
  }),
  validate(rec): FieldErrors {
    const errors: FieldErrors = {};
    const f = rec.fields;
    const host = text(f["host"]).trim();
    if (host === "" || /\s/.test(host)) errors["host"] = message("hostRequired");
    const port = f["port"];
    if (port !== undefined && port !== null && port !== "" && !(typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= MAX_PORT)) errors["port"] = message("port");
    if (text(f["database"]).trim() === "") errors["database"] = message("databaseRequired");
    if (text(f["user"]).trim() === "") errors["user"] = message("userRequired");
    const app = f["applicationName"];
    // eslint-disable-next-line no-control-regex -- control characters are what PostgreSQL refuses
    if (typeof app === "string" && (new TextEncoder().encode(app).length > MAX_APPLICATION_NAME || /[\u0000-\u001f\u007f]/.test(app))) errors["applicationName"] = message("applicationName");
    const limit = f["defaultRowLimit"];
    if (limit !== undefined && limit !== null && limit !== "" && !(typeof limit === "number" && Number.isInteger(limit) && limit > 0)) errors["defaultRowLimit"] = message("rowLimit");
    const tls = tlsOf(f);
    const key = typeof rec.secrets["clientKeyPem"] === "string" && (rec.secrets["clientKeyPem"] as string).trim() !== "";
    const storedKey = rec.storedSecrets?.includes("clientKeyPem") ?? false;
    if (tls.enabled && tls.clientCertPem.trim() !== "" && !key && !storedKey) errors["tls.clientKeyPem"] = message("certNeedsKey");
    if (tls.enabled && tls.clientCertPem.trim() === "" && key) errors["tls.clientCertPem"] = message("keyNeedsCert");
    return errors;
  },
  typing: (fields): FieldErrors => ({
    ...(badNumber(fields["port"], MAX_PORT) ? { port: message("port") } : {}),
    ...(badNumber(fields["defaultRowLimit"], MAX_ROW_LIMIT) ? { defaultRowLimit: message("rowLimit") } : {}),
  }),
  migrations: {},
};
