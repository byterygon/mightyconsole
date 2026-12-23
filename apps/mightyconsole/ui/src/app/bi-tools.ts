// The person's BI tool links (DOC-33 §8): kept on the account (`app.me.biTools`, written whole by
// `app.preferences.set`), filled in the browser and opened as ordinary links (§7: the server makes no
// request). The checks mirror the server's, and run again on every link built.
import { useEffect, useSyncExternalStore } from "react";
import type { BiTool } from "@/gen/api";
import { useAccess } from "./access-ui";
import type { MightyClient } from "./client";

/** The server's limits (`app.preferences.set`). */
export const MAX_BI_TOOLS = 20;
export const MAX_BI_NAME = 64;
const MAX_BI_URL_BYTES = 2048;

export type Placeholder = "sql" | "database" | "schema" | "table";
export type BiValues = Partial<Record<Placeholder, string>>;
const PLACEHOLDER = /\{(sql|database|schema|table)\}/g;

/** Whether `url` is an http(s) link without credentials, with known placeholders only, all after the host. */
export function isBiUrl(url: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (new TextEncoder().encode(url).length > MAX_BI_URL_BYTES || /[\s\\\u0000-\u001f\u007f-\u009f]/.test(url)) return false;
  const parts = /^https?:\/\/([^/?#]+)(.*)$/i.exec(url);
  if (!parts || /[@{}]/.test(parts[1]!) || /[{}]/.test(parts[2]!.replace(PLACEHOLDER, "x"))) return false;
  return URL.canParse(url.replace(PLACEHOLDER, "x"));
}

/**
 * The link for these values, each URL-encoded; or the first placeholder without a value, or whose
 * value would be a `.` or `..` path segment and so change the path; `null` for a template that is
 * not allowed.
 */
export function fillBiUrl(template: string, values: BiValues): { href: string } | { missing: Placeholder } | { dots: Placeholder } | null {
  if (!isBiUrl(template)) return null;
  const missing = [...template.matchAll(PLACEHOLDER)].map((m) => m[1] as Placeholder).find((name) => !values[name]);
  if (missing) return { missing };
  // A lone surrogate (possible in an editor) has no encoding: it becomes U+FFFD.
  const fill = (part: string) => part.replace(PLACEHOLDER, (_, name: Placeholder) => encodeURIComponent(values[name]!.replace(/\p{Surrogate}/gu, "\uFFFD")));
  // Encoding leaves dots as they are, and the browser resolves such a segment away.
  for (const segment of template.split(/[?#]/)[0]!.split("/").slice(3)) {
    const name = [...segment.matchAll(PLACEHOLDER)][0]?.[1] as Placeholder | undefined;
    if (name && /^(\.|%2e){1,2}$/i.test(fill(segment))) return { dots: name };
  }
  return { href: fill(template) };
}

let tools: readonly BiTool[] = [];
let seeded: string | null = null;
const listeners = new Set<() => void>();

function publish(next: readonly BiTool[]) {
  tools = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The person's links, read from `app.me` once per signed-in person. */
export function useBiTools(): readonly BiTool[] {
  const { me } = useAccess();
  useEffect(() => {
    if (!me || seeded === me.user) return;
    seeded = me.user;
    publish(me.biTools ?? []);
  }, [me]);
  return useSyncExternalStore(subscribe, () => tools, () => tools);
}

/** Forgets the list (tests). */
export function resetBiTools() {
  seeded = null;
  publish([]);
}

/** Saves the whole list; the page shows it at once and goes back if the server refuses. */
export async function saveBiTools(client: MightyClient, next: readonly BiTool[]): Promise<void> {
  const before = tools;
  publish(next);
  try {
    await client.app.preferences.set({ biTools: [...next] });
  } catch (e) {
    if (tools === next) publish(before);
    throw e;
  }
}
