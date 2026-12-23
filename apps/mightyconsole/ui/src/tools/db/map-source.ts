// A map source (DOC-33 §8): a Databases profile whose `kind` is `map`, an internal tile server the
// server asks. The server checks the same again (`server/src/tools/db/mapsource.rs`). Pure, so the
// form and the tests share it.
import { i18n } from "@/i18n/i18n";
import type { FieldErrors, ProfileSchema } from "../types";

export const isMapSource = (fields: Record<string, unknown>): boolean => fields["kind"] === "map";

const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const originsOf = (fields: Record<string, unknown>): string[] => (Array.isArray(fields["origins"]) ? fields["origins"].filter((o) => typeof o === "string") : []);

const MAX_ZOOM = 24;
const MAX_ORIGINS = 20;

/** The headers the server sets itself. */
const OWN_HEADERS = ["host", "connection", "content-length", "transfer-encoding", "te", "trailer", "upgrade", "expect", "accept-encoding"];

const MESSAGES = {
  mapbox: () => i18n.t(($) => $.invalid.mapbox, { ns: "db" }),
  address: () => i18n.t(($) => $.invalid.mapAddress, { ns: "db" }),
  login: () => i18n.t(($) => $.invalid.mapLogin, { ns: "db" }),
  template: () => i18n.t(($) => $.invalid.mapTemplate, { ns: "db" }),
  placeholder: () => i18n.t(($) => $.invalid.mapPlaceholder, { ns: "db" }),
};

function urlProblem(url: string, xyz: boolean): string | null {
  if (/^mapbox:/i.test(url)) return MESSAGES.mapbox();
  const places = ["{z}", "{x}", "{y}"];
  if (xyz && !places.every((p) => url.includes(p))) return MESSAGES.template();
  const filled = xyz ? places.reduce((all, p) => all.replaceAll(p, "0"), url) : url;
  if (/[{}]/.test(filled) || /^[a-z]+:[\\/]{2}[^\\/]*\{/i.test(url)) return MESSAGES.placeholder();
  try {
    const parsed = new URL(filled);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return MESSAGES.address();
    return parsed.username || parsed.password ? MESSAGES.login() : null;
  } catch {
    return MESSAGES.address();
  }
}

/** Scheme, host and port, and nothing else. */
function isOrigin(line: string): boolean {
  try {
    const u = new URL(line);
    return (u.protocol === "http:" || u.protocol === "https:") && u.pathname === "/" && !u.search && !u.hash && !u.username && !u.password;
  } catch {
    return false;
  }
}

export const profile: ProfileSchema = {
  version: 1,
  defaults: () => ({ fields: { kind: "map", address: "style", url: "", origins: [], tiles: "vector", tileSize: 512, minZoom: 0, maxZoom: 14, attribution: "", headers: [], tls: {} }, secrets: {}, extras: {} }),
  validate(record): FieldErrors {
    const errors: FieldErrors = {};
    const f = record.fields;
    const problem = urlProblem(text(f["url"]).trim(), f["address"] === "xyz");
    if (problem) errors["url"] = problem;
    const origins = originsOf(f).filter((o) => o.trim() !== "");
    if (origins.length > MAX_ORIGINS || !origins.every((o) => isOrigin(o.trim()))) errors["origins"] = i18n.t(($) => $.invalid.mapOrigins, { ns: "db", max: MAX_ORIGINS });
    const line = text(record.secrets["headerLines"]).split("\n").findIndex((l) => l.trim() !== "" && l.trim().indexOf(":") <= 0);
    if (line >= 0) errors["headerLines"] = i18n.t(($) => $.invalid.mapHeader, { ns: "db", line: line + 1 });
    const own = text(record.secrets["headerLines"]).split("\n").map((l) => l.split(":")[0]!.trim()).find((name) => OWN_HEADERS.includes(name.toLowerCase()));
    if (line < 0 && own !== undefined) errors["headerLines"] = i18n.t(($) => $.invalid.mapOwnHeader, { ns: "db", name: own });
    const view = f["view"] as Record<string, unknown> | null | undefined;
    const within = (key: string, min: number, max: number) => typeof view?.[key] === "number" && view[key] >= min && view[key] <= max;
    if (view && !(within("lng", -180, 180) && within("lat", -85, 85) && within("zoom", 0, MAX_ZOOM))) errors["view"] = i18n.t(($) => $.invalid.mapView, { ns: "db" });
    if (f["address"] === "xyz") {
      const zoom = (key: string) => typeof f[key] === "number" && Number.isInteger(f[key]) && f[key] >= 0 && f[key] <= MAX_ZOOM;
      if (!zoom("minZoom")) errors["minZoom"] = i18n.t(($) => $.invalid.mapZoom, { ns: "db" });
      if (!zoom("maxZoom") || (zoom("minZoom") && (f["maxZoom"] as number) < (f["minZoom"] as number))) errors["maxZoom"] = i18n.t(($) => $.invalid.mapZoom, { ns: "db" });
    }
    const cert = text((f["tls"] as Record<string, unknown> | undefined)?.["clientCertPem"]).trim() !== "";
    const key = text(record.secrets["clientKeyPem"]).trim() !== "";
    if (cert && !key && !record.storedSecrets?.includes("clientKeyPem")) errors["tls.clientKeyPem"] = i18n.t(($) => $.invalid.certNeedsKey, { ns: "db" });
    if (!cert && key) errors["tls.clientCertPem"] = i18n.t(($) => $.invalid.keyNeedsCert, { ns: "db" });
    return errors;
  },
  migrations: {},
};
