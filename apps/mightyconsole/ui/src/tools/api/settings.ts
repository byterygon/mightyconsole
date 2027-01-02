// How one request is sent, kept with it (DOC-30 §3.8; mockup api-request p-settings). Only what
// differs from the default is stored, so a request left alone stays as it was.
import type { ApiItemDraft, ApiRequestSettings } from "@/gen/api";

export const DEFAULTS = { timeoutMs: 30_000, followRedirects: false, maxRedirects: 5, encodeUrl: true, cookies: true, acceptCompressed: false, reconnect: false } as const;
export const MAX_TIMEOUT_S = 300;
export const MAX_REDIRECTS = 20;

const isDefault = (key: string, value: unknown) => value === undefined || value === null || (Array.isArray(value) ? value.length === 0 : value === DEFAULTS[key as keyof typeof DEFAULTS]);

export function withSettings<D extends ApiItemDraft>(draft: D, patch: Partial<ApiRequestSettings>): D {
  const kept = Object.fromEntries(Object.entries({ ...draft.settings, ...patch }).filter(([k, v]) => !isDefault(k, v)));
  const { settings: _was, ...rest } = draft;
  return { ...rest, ...(Object.keys(kept).length > 0 ? { settings: kept } : {}) } as D;
}

export function withTimeout<D extends ApiItemDraft>(draft: D, timeoutMs: number): D {
  const { timeoutMs: _was, ...rest } = draft;
  return { ...rest, ...(timeoutMs === DEFAULTS.timeoutMs ? {} : { timeoutMs }) } as D;
}

/** Whether a value on Settings is not the default: its tab shows a dot. */
export const hasSettings = (draft: ApiItemDraft): boolean => !isDefault("timeoutMs", draft.timeoutMs) || (draft.websocket?.subprotocols.length ?? 0) > 0 || Object.entries(draft.settings ?? {}).some(([k, v]) => k !== "leaveOut" && !isDefault(k, v));
