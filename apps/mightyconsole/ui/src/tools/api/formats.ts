// How a response's body is shown (DOC-30 §3.8.5; mockup s-format, s-html): the format found from its
// headers and bytes, the ones the person may choose instead, and what Preview may show (OQ 92).
import type { ApiHeaderValue } from "@/gen/api";
import { registerCodeLanguage } from "@/lib/monaco";
import { header } from "./send";
import { beautifyXml } from "./xml";

export const FORMATS = ["json", "xml", "html", "yaml", "javascript", "markdown", "raw", "hex", "base64"] as const;
export type Format = (typeof FORMATS)[number];

// The grammars come from the app's own bundle, each when an editor first uses it.
registerCodeLanguage("xml", async () => void (await import("monaco-editor/languages/definitions/xml/register")));
registerCodeLanguage("html", async () => void (await import("monaco-editor/languages/definitions/html/register")));
registerCodeLanguage("javascript", async () => void (await import("monaco-editor/languages/definitions/javascript/register")));
registerCodeLanguage("markdown", async () => void (await import("monaco-editor/languages/definitions/markdown/register")));

/** The editor's language for a format shown as text. */
export const languageOf = (format: Format): string => (format === "raw" || format === "base64" || format === "hex" ? "plaintext" : format);

const TYPES: [string, Format][] = [["html", "html"], ["xml", "xml"], ["yaml", "yaml"], ["javascript", "javascript"], ["markdown", "markdown"]];

const pretty = (text: string): string | null => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
};

/** The format of a body: its content type's when the bytes are text, JSON only when it reads as JSON, else hex. */
export function formatOf(headers: readonly ApiHeaderValue[], bytes: Uint8Array): Format {
  const type = header(headers, "content-type").toLowerCase();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "hex";
  }
  if (type.includes("json")) return pretty(text) === null ? "raw" : "json";
  return TYPES.find(([part]) => type.includes(part))?.[1] ?? (type === "" || type.startsWith("text/") ? "raw" : "hex");
}

/** `format`'s text of the body: JSON and XML indented, and as it came when it is not well formed. */
export function textAs(format: Format, bytes: Uint8Array): string {
  if (format === "hex") return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
  if (format === "base64") {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary).replace(/.{76}(?=.)/g, "$&\n");
  }
  const text = new TextDecoder().decode(bytes);
  return (format === "json" ? pretty(text) : format === "xml" ? beautifyXml(text) : null) ?? text;
}

/** Whether a body can be shown in the JSON view. */
export const isJson = (bytes: Uint8Array): boolean => pretty(new TextDecoder().decode(bytes)) !== null;

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"];

/** The type of an image that Preview may show; none for anything else. */
export function imageTypeOf(headers: readonly ApiHeaderValue[]): string | null {
  const type = header(headers, "content-type").split(";")[0]!.trim().toLowerCase();
  return IMAGES.includes(type) ? type : null;
}
