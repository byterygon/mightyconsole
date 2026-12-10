// A TTL as the Publish tab and Key-Value Put take it (DOC-21 OQ 144, TSK-256): a time, or never.
// NATS keeps whole seconds and refuses less than one (10165), so the field says so before it sends.
import { parseDuration } from "@/app/duration";
import type { NatsTtl } from "@/gen/api";
import { i18n } from "@/i18n/i18n";

export interface TtlDraft {
  mode: "after" | "never";
  /** "30m", "90s", "1h": empty for no TTL. */
  text: string;
}

export const EMPTY_TTL: TtlDraft = { mode: "after", text: "" };

/** Why the TTL cannot be sent, or null. */
export function ttlProblem(d: TtlDraft): string | null {
  if (d.mode === "never") return null;
  const ms = parseDuration(d.text);
  if (ms === null) return null;
  if (ms === "invalid") return i18n.t(($) => $.invalid.ttlTime, { ns: "nats" });
  if (ms < 1000) return i18n.t(($) => $.invalid.ttlAtLeast, { ns: "nats" });
  if (ms % 1000 !== 0) return i18n.t(($) => $.invalid.ttlWhole, { ns: "nats" });
  return null;
}

/** The TTL to send; null when none was asked for (or it is not valid: see `ttlProblem`). */
export function ttlOf(d: TtlDraft): NatsTtl | null {
  if (d.mode === "never") return { kind: "never" };
  const ms = parseDuration(d.text);
  return typeof ms === "number" && ttlProblem(d) === null ? { kind: "after", ms } : null;
}

/** The `Nats-TTL` header's value of a TTL: seconds or `never`. */
export const ttlHeader = (t: NatsTtl): string => (t.kind === "never" ? "never" : String(t.ms / 1000));
