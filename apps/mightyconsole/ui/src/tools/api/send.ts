// Sending a request and reading its answer (DOC-30 §3.8, §3.9.3): which procedure a method needs,
// the body read in parts when it is large, and how the body is shown (never rendered).
import type { MightyClient } from "@/app/client";
import type { ApiHeaderValue, ApiParamValue, ApiResponseBody } from "@/gen/api";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/** `api.send.read` for GET, HEAD and OPTIONS; `api.send.write` for the rest (§3.9.3, OQ 1). */
export const procedureOf = (method: string): "read" | "write" => (READS.has(method.toUpperCase()) ? "read" : "write");

export function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** The whole body: its first part, then the rest from `api.response.read` while the server holds it. */
export async function readBody(client: MightyClient, connId: string, body: ApiResponseBody, signal?: AbortSignal): Promise<Uint8Array> {
  const parts = [bytesOf(body.base64)];
  let offset = parts[0]!.length;
  if (body.responseId) {
    for (;;) {
      const part = await client.api.response.read({ connId, responseId: body.responseId, offset }, signal ? { signal } : undefined);
      const bytes = bytesOf(part.base64);
      parts.push(bytes);
      offset += bytes.length;
      if (part.end || bytes.length === 0) break;
    }
  }
  const out = new Uint8Array(offset);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const EXTENSIONS: [string, string][] = [["json", "json"], ["html", "html"], ["svg", "svg"], ["xml", "xml"], ["csv", "csv"], ["yaml", "yaml"], ["javascript", "js"], ["pdf", "pdf"], ["png", "png"], ["jpeg", "jpg"], ["gif", "gif"], ["zip", "zip"], ["text/", "txt"]];

/** The name a saved body gets: the last part of the URL's path, with the extension its content type tells. */
export function fileNameOf(url: string, headers: readonly ApiHeaderValue[]): string {
  const last = url.replace(/^[a-z]+:\/\/[^/?#]*/i, "").split(/[?#]/)[0]!.split("/").pop()!.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "") || "response";
  const type = header(headers, "content-type").toLowerCase();
  const extension = EXTENSIONS.find(([part]) => type.includes(part))?.[1] ?? "bin";
  return last.toLowerCase().endsWith(`.${extension}`) || (extension === "bin" && last.includes(".")) ? last : `${last}.${extension}`;
}

/** The query params of a redirect's path, each sent even when empty. */
export const redirectOf = (follow: string): { path: string; params: ApiParamValue[] } => {
  const [path = "/", query = ""] = follow.split(/\?(.*)/s);
  return { path, params: [...new URLSearchParams(query)].map(([name, value]) => ({ in: "query", name, value, sendAnyway: true })) };
};

export type BodyView = "json" | "text" | "hex" | "empty";

const header = (headers: readonly ApiHeaderValue[], name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";

/** JSON in the JSON view, text kinds in a read-only editor, anything else as hex. */
export function viewOf(headers: readonly ApiHeaderValue[], bytes: Uint8Array): { view: BodyView; text: string; language: string } {
  if (bytes.length === 0) return { view: "empty", text: "", language: "plaintext" };
  const type = header(headers, "content-type").toLowerCase();
  const decode = () => {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  };
  if (type.includes("json")) {
    const text = decode();
    if (text !== null) {
      try {
        return { view: "json", text: JSON.stringify(JSON.parse(text), null, 2), language: "json" };
      } catch {
        return { view: "text", text, language: "plaintext" };
      }
    }
  }
  if (type.startsWith("text/") || type.includes("xml") || type.includes("html") || type.includes("javascript") || type === "") {
    const text = decode();
    if (text !== null) return { view: "text", text, language: type.includes("xml") || type.includes("html") ? "xml" : "plaintext" };
  }
  return { view: "hex", text: "", language: "plaintext" };
}

export const toneOf = (status: number): "success" | "info" | "warning" | "danger" => (status >= 500 ? "danger" : status >= 400 ? "warning" : status >= 300 ? "info" : "success");
