// What a WebSocket request's page knows about its messages and close codes (DOC-41 §7).
import type { ApiFileRef, ApiItemDraft, ApiMessageFormat, ApiWebsocket, ApiWebsocketMessage, LiveClosed } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { textAs } from "./formats";
import type { LiveAnswer } from "./live";

/** The server's limits (server/src/tools/api/websocket.rs). */
export const MAX_SAVED = 200;
export const MAX_SENT = 1 << 20;

/** How the editor colours a text message; only that it is text is kept with it. */
export const TEXTS = ["json", "xml", "plaintext"] as const;
export type TextKind = (typeof TEXTS)[number];

/** The message in the editor. */
export interface Typed {
  format: ApiMessageFormat;
  text: string;
  /** Null while a file is still to be chosen. */
  file?: ApiFileRef | null | undefined;
  as: TextKind;
}

export const isWebsocket = (d: Pick<ApiItemDraft, "protocol"> | null): boolean => d?.protocol === "websocket";

export const websocketOf = (d: Pick<ApiItemDraft, "websocket">): ApiWebsocket => d.websocket ?? { subprotocols: [], messages: [] };

export const EMPTY: Typed = { format: "text", text: "", as: "json" };

/** The editor holds nothing to send or keep. */
export const isBlank = ({ file, text }: Typed) => file === null || (file === undefined && text.trim() === "");

/** A saved message as the editor takes it. */
export function typedOf(m: ApiWebsocketMessage): Typed {
  const start = m.text.trimStart()[0] ?? "{";
  return { format: m.format, text: m.text, ...(m.file ? { file: m.file } : {}), as: "{[".includes(start) ? "json" : start === "<" ? "xml" : "plaintext" };
}

/** What of a message is kept and sent: how it is coloured is not. */
export const keptOf = ({ format, text, file }: Typed): Pick<ApiWebsocketMessage, "format" | "text" | "file"> => ({ format, text: file ? "" : text, ...(file ? { file } : {}) });

/** `kept` holds the uploads that were saved: a file picked anew is another one, whatever its name and size. */
const sameFile = (a: ApiFileRef | null | undefined, b: ApiFileRef | null | undefined, kept: ReadonlySet<string>) =>
  a ? b != null && a.fileName === b.fileName && a.size === b.size && (a.uploadId === b.uploadId || (b.uploadId === undefined && kept.has(a.uploadId!))) : !b;
export const sameMessage = (a: Typed, b: Omit<Typed, "as">, kept: ReadonlySet<string>): boolean => a.format === b.format && (a.file ? true : a.text === b.text) && sameFile(a.file, b.file, kept);

/** `{{name}}`, `{{?question}}`: filled in on the server, so what leaves is not known here. */
export const hasVariables = (text: string) => /\{\{[^{}]+\}\}/.test(text);

/** The bytes of a message as it is written; null when it is not of its format. */
export function bytesOfText(format: ApiMessageFormat, text: string): number | null {
  if (format === "text") return new TextEncoder().encode(text).length;
  const bare = text.replace(/\s+/g, "");
  if (format === "hex") return bare.length % 2 === 0 && !/[^0-9a-f]/i.test(bare) ? bare.length / 2 : null;
  return bare.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(bare) ? (bare.length / 4) * 3 - (/=*$/.exec(bare)?.[0].length ?? 0) : null;
}

/** What a close code means; undefined for one that only the API knows. */
export function closeMeaning(code: number): string | undefined {
  const t = i18n.t;
  switch (code) {
    case 1000:
      return t(($) => $.websocket.code.normal, { ns: "api" });
    case 1001:
      return t(($) => $.websocket.code.goingAway, { ns: "api" });
    case 1002:
      return t(($) => $.websocket.code.protocolError, { ns: "api" });
    case 1003:
      return t(($) => $.websocket.code.unsupported, { ns: "api" });
    case 1007:
      return t(($) => $.websocket.code.unreadable, { ns: "api" });
    case 1008:
      return t(($) => $.websocket.code.policy, { ns: "api" });
    case 1009:
      return t(($) => $.websocket.code.tooBig, { ns: "api" });
    case 1010:
      return t(($) => $.websocket.code.extension, { ns: "api" });
    case 1011:
      return t(($) => $.websocket.code.internal, { ns: "api" });
    case 1012:
      return t(($) => $.websocket.code.restart, { ns: "api" });
    case 1013:
      return t(($) => $.websocket.code.tryLater, { ns: "api" });
    case 1014:
      return t(($) => $.websocket.code.gateway, { ns: "api" });
    default:
      return undefined;
  }
}

/** A close that is no fault: done, going away, or without a code. */
export const closedWell = (code: number) => code === 1000 || code === 1001 || code === 1005;

/** The code and the words the API closed a WebSocket with: as they came, or as history keeps them ("1008 token expired"). */
export function closeOf({ ended, why }: LiveClosed, answer?: LiveAnswer): { code: number; reason: string } | undefined {
  if (answer?.closeCode !== undefined) return { code: answer.closeCode, reason: answer.closeReason ?? "" };
  const kept = ended === "ended" ? /^(\d{4})(?: (.*))?$/s.exec(why ?? "") : null;
  return kept ? { code: Number(kept[1]), reason: kept[2] ?? "" } : undefined;
}

/** How the API closed it, in a sentence: the code, its meaning, and the API's own words. */
export function closeWords(code: number, reason: string): string {
  const t = i18n.t;
  // Three that no one sends (RFC 6455 §7.4.1): this side writes them down.
  if (code === 1005) return t(($) => $.websocket.noCode, { ns: "api" });
  if (code === 1006) return t(($) => $.websocket.lost, { ns: "api" });
  if (code === 1015) return t(($) => $.websocket.tls, { ns: "api" });
  const meaning = closeMeaning(code);
  const words = meaning === undefined ? t(($) => $.websocket.closedOwn, { ns: "api", code }) : t(($) => $.websocket.closed, { ns: "api", code, meaning });
  return reason ? `${words} · ${reason}` : words;
}

/** The bytes of a message as written, or null when it is not of its format. */
function bytesAs(format: ApiMessageFormat, text: string): Uint8Array | null {
  if (bytesOfText(format, text) === null) return null;
  if (format === "text") return new TextEncoder().encode(text);
  const bare = text.replace(/\s+/g, "");
  if (format === "hex") return Uint8Array.from(bare.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
  return Uint8Array.from(atob(bare), (c) => c.charCodeAt(0));
}

/** The same bytes in another format; as it was written when it has variables or is not of its own format yet. Null for bytes that are not text. */
export function inFormat(typed: Typed, format: "hex" | "base64"): Typed;
export function inFormat(typed: Typed, format: ApiMessageFormat): Typed | null;
export function inFormat(typed: Typed, format: ApiMessageFormat): Typed | null {
  const { file: _file, ...rest } = typed;
  const bytes = typed.format === format || hasVariables(typed.text) ? null : bytesAs(typed.format, typed.text);
  if (bytes === null) return { ...rest, format };
  if (format !== "text") return { ...rest, format, text: textAs(format, bytes) };
  try {
    return { ...rest, format, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return null;
  }
}

/** Why a message cannot leave, as far as this page knows. */
export function wrongWith(it: Typed): string | null {
  const t = i18n.t;
  if (it.file !== undefined) return it.file?.uploadId ? null : it.file ? t(($) => $.websocket.fileAgain, { ns: "api", name: it.file.fileName }) : t(($) => $.websocket.noFile, { ns: "api" });
  if (hasVariables(it.text)) return null;
  const bytes = bytesOfText(it.format, it.text);
  if (bytes === null) return it.format === "hex" ? t(($) => $.websocket.notHex, { ns: "api" }) : t(($) => $.websocket.notBase64, { ns: "api" });
  return bytes > MAX_SENT ? t(($) => $.websocket.tooLarge, { ns: "api" }) : null;
}

/** The names offered, as they are typed in one field. */
export const namesOf = (text: string) => text.split(",").map((n) => n.trim()).filter((n) => n !== "");
/** As the server takes them: tokens of RFC 9110, each once. */
export const goodNames = (names: readonly string[]) => names.length <= 16 && new Set(names).size === names.length && names.every((n) => n.length <= 128 && /^[\w!#$%&'*+.^`|~-]+$/.test(n));
