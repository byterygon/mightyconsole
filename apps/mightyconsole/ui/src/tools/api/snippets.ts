// A request in another language (DOC-30 §3.16 "Code snippets"; mockup x-snippets): curl, raw HTTP,
// JavaScript fetch, Python requests, Go, Java and C#, made in the browser from what the request
// shows. Secret variables stay `{{name}}` and the credential is a placeholder: the browser never has
// their values. shortcut: the credential is drawn as `Authorization: Bearer <token>` whatever the
// scheme, since the browser does not know how the server applies it; refine when snippets need to
// follow Basic, API key and the others.
import type { ApiAuthChoice, ApiBody, ApiItemDraft } from "@/gen/api";
import { isWebsocket, websocketOf } from "./websocket";

export const LANGUAGES = ["curl", "http", "fetch", "python", "go", "java", "csharp"] as const;
/** `websocat` is the one that opens a WebSocket, and the only one a WebSocket request is shown in. */
export type SnippetLanguage = (typeof LANGUAGES)[number] | "websocat";

export interface Shape {
  method: string;
  url: string;
  headers: [string, string][];
  /** The body as text, or null; a file is drawn as `@name`. */
  body: string | null;
  /** Multipart parts, for languages that have a form builder (curl); else the text carries them. */
  parts: { name: string; value: string; file: boolean }[] | null;
  /** The HTTP version chosen in the request's settings; drawn by the languages that have one. */
  version?: "1.1" | "2" | undefined;
  /** Of a WebSocket: the subprotocols it offers. */
  subprotocols?: readonly string[] | undefined;
}

const hasAuth = (a: ApiAuthChoice) => a.kind !== "none";

/** What the request sends, as text. `base` is the active environment's base URL; `address` is where its editors send GraphQL, in place of the request's own path. */
export function shapeOf(draft: ApiItemDraft, base: string, inherited: readonly { name: string; value: string; off?: boolean }[] = [], address?: string): Shape {
  const method = draft.method ?? "GET";
  const path = (draft.path ?? "").replace(/\{([^}]+)\}/g, (all, name: string) => draft.params.find((p) => p.in === "path" && p.name === name)?.value || all);
  let query = draft.params.filter((p) => p.in === "query" && !p.off && p.value !== "").map((p) => `${encodeURIComponent(p.name)}=${p.value}`);
  const headers: [string, string][] = [];
  const left = (draft.settings?.leaveOut ?? []).map((n) => n.toLowerCase());
  const add = (name: string, value: string) => {
    if (!headers.some(([n]) => n.toLowerCase() === name.toLowerCase())) headers.push([name, value]);
  };
  for (const h of draft.headers) if (!h.off) add(h.name, h.value);
  for (const p of draft.params) if (p.in === "header" && !p.off && p.value !== "") add(p.name, p.value);
  // A header that is off leaves out the folders' of its name.
  const out = new Set(draft.headers.filter((h) => h.off).map((h) => h.name.toLowerCase()));
  for (const h of inherited) {
    if (h.off) out.add(h.name.toLowerCase());
    else if (!out.has(h.name.toLowerCase())) add(h.name, h.value);
  }
  if (draft.settings?.acceptCompressed) add("Accept-Encoding", "gzip, deflate, br, zstd");
  if (hasAuth(draft.auth)) add("Authorization", "Bearer <token>");
  const body: ApiBody | null | undefined = draft.body;
  const media = (type: string) => void (left.includes("content-type") || add("Content-Type", type));
  const form = body?.form.filter((f) => !f.off) ?? [];
  let text: string | null = null;
  let parts: Shape["parts"] = null;
  if (body) {
    if (body.graphql && method === "GET") {
      // As the server sends it: in the query, in place of own parameters of these names.
      const { query: document, operationName, variables } = body.graphql;
      const given = Object.entries({ query: document, operationName, ...(variables.trim() === "" ? {} : { variables: JSON.stringify(safeJson(variables)) }) }).filter(([, v]) => v);
      const names = given.map(([name]) => name);
      query = query.filter((q) => !names.includes(q.split("=")[0]!));
      // `{{name}}` stays to be read, as everywhere here.
      query.push(...given.map(([name, value]) => `${name}=${encodeURIComponent(value!).replace(/%7B%7B([^%]+)%7D%7D/g, "{{$1}}")}`));
    } else if (body.graphql) {
      text = JSON.stringify({ query: body.graphql.query, variables: body.graphql.variables.trim() === "" ? {} : safeJson(body.graphql.variables), ...(body.graphql.operationName ? { operationName: body.graphql.operationName } : {}) });
      media("application/json");
    } else if (body.mediaType.startsWith("multipart/")) {
      parts = form.map((f) => ({ name: f.name, value: f.file !== undefined ? (f.file?.fileName ?? "file") : f.value, file: f.file !== undefined }));
      text = parts.map((p) => `${p.name}=${p.file ? `@${p.value}` : p.value}`).join("\n");
    } else if (body.mediaType === "application/x-www-form-urlencoded") {
      text = form.map((f) => `${encodeURIComponent(f.name)}=${f.value}`).join("&");
      media(body.mediaType);
    } else if (body.file !== undefined) {
      text = `@${body.file?.fileName ?? "file"}`;
      media(body.mediaType);
    } else if (body.text !== "") {
      text = body.text;
      media(body.mediaType);
    }
  }
  const url = `${address ?? `${base.replace(/\/+$/, "")}${path}`}${query.length > 0 ? `?${query.join("&")}` : ""}`;
  return { method, url: isWebsocket(draft) ? url.replace(/^http/i, "ws") : url, headers, body: text, parts, version: draft.settings?.httpVersion ?? undefined, ...(isWebsocket(draft) ? { subprotocols: websocketOf(draft).subprotocols } : {}) };
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const q = JSON.stringify;
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

export function snippet(language: SnippetLanguage, s: Shape): string {
  const withBody = s.body !== null;
  // Over http:// HTTP/2 is spoken without asking the API first, as the server does.
  const plain = !s.url.startsWith("https:");
  switch (language) {
    case "curl": {
      const version = s.version === "2" ? (plain ? "--http2-prior-knowledge " : "--http2 ") : s.version ? "--http1.1 " : "";
      const compressed = s.headers.some(([n]) => n.toLowerCase() === "accept-encoding") ? "--compressed " : "";
      const lines = [`curl ${version}${compressed}-X ${s.method} ${sq(s.url)}`, ...s.headers.map(([n, v]) => `  -H ${sq(`${n}: ${v}`)}`)];
      if (s.parts) lines.push(...s.parts.map((p) => `  -F ${sq(`${p.name}=${p.file ? "@" : ""}${p.value}`)}`));
      else if (withBody) lines.push(`  --data-raw ${sq(s.body!)}`);
      return lines.join(" \\\n");
    }
    case "websocat":
      // The URL first and `-H=`: a bare -H takes every word after it.
      return [`websocat ${sq(s.url)}`, ...(s.subprotocols?.length ? [`  --protocol ${sq(s.subprotocols.join(", "))}`] : []), ...s.headers.map(([n, v]) => `  -H=${sq(`${n}: ${v}`)}`)].join(" \\\n");
    case "http": {
      const url = new URL(s.url.replace(/\{[^}]*\}/g, "x"));
      // The request target keeps the spec's `{name}` placeholders that no value filled.
      const target = s.url.slice(s.url.indexOf(url.host) + url.host.length) || "/";
      return [`${s.method} ${target} HTTP/${s.version ?? "1.1"}`, `Host: ${url.host}`, ...s.headers.map(([n, v]) => `${n}: ${v}`), ...(withBody ? ["", s.body!] : [])].join("\n");
    }
    case "fetch":
      return [
        `const response = await fetch(${q(s.url)}, {`,
        `  method: ${q(s.method)},`,
        ...(s.headers.length > 0 ? [`  headers: {`, ...s.headers.map(([n, v]) => `    ${q(n)}: ${q(v)},`), `  },`] : []),
        ...(withBody ? [`  body: ${q(s.body)},`] : []),
        `});`,
        `console.log(response.status, await response.text());`,
      ].join("\n");
    case "python":
      return [
        `import requests`,
        ``,
        `response = requests.request(`,
        `    ${q(s.method)},`,
        `    ${q(s.url)},`,
        ...(s.headers.length > 0 ? [`    headers={`, ...s.headers.map(([n, v]) => `        ${q(n)}: ${q(v)},`), `    },`] : []),
        ...(withBody ? [`    data=${q(s.body)},`] : []),
        `)`,
        `print(response.status_code, response.text)`,
      ].join("\n");
    case "go":
      return [
        `package main`,
        ``,
        `import (`,
        `\t"fmt"`,
        `\t"io"`,
        `\t"net/http"`,
        ...(withBody ? [`\t"strings"`] : []),
        `)`,
        ``,
        `func main() {`,
        `\treq, _ := http.NewRequest(${q(s.method)}, ${q(s.url)}, ${withBody ? `strings.NewReader(${q(s.body)})` : "nil"})`,
        ...s.headers.map(([n, v]) => `\treq.Header.Set(${q(n)}, ${q(v)})`),
        ...(s.version
          ? [
              `\tprotocols := new(http.Protocols)`,
              `\tprotocols.Set${s.version === "1.1" ? "HTTP1" : plain ? "UnencryptedHTTP2" : "HTTP2"}(true)`,
              `\tclient := &http.Client{Transport: &http.Transport{Protocols: protocols}}`,
              `\tres, err := client.Do(req)`,
            ]
          : [`\tres, err := http.DefaultClient.Do(req)`]),
        `\tif err != nil {`,
        `\t\tpanic(err)`,
        `\t}`,
        `\tdefer res.Body.Close()`,
        `\tbody, _ := io.ReadAll(res.Body)`,
        `\tfmt.Println(res.StatusCode, string(body))`,
        `}`,
      ].join("\n");
    case "java":
      return [
        `import java.net.URI;`,
        `import java.net.http.HttpClient;`,
        `import java.net.http.HttpRequest;`,
        `import java.net.http.HttpResponse;`,
        ``,
        `public class Main {`,
        `    public static void main(String[] args) throws Exception {`,
        `        HttpRequest request = HttpRequest.newBuilder(URI.create(${q(s.url)}))`,
        ...s.headers.map(([n, v]) => `            .header(${q(n)}, ${q(v)})`),
        `            .method(${q(s.method)}, ${withBody ? `HttpRequest.BodyPublishers.ofString(${q(s.body)})` : "HttpRequest.BodyPublishers.noBody()"})`,
        ...(s.version ? [`            .version(HttpClient.Version.HTTP_${s.version === "2" ? "2" : "1_1"})`] : []),
        `            .build();`,
        `        HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());`,
        `        System.out.println(response.statusCode() + " " + response.body());`,
        `    }`,
        `}`,
      ].join("\n");
    case "csharp":
      return [
        `using var client = new HttpClient();`,
        `using var request = new HttpRequestMessage(new HttpMethod(${q(s.method)}), ${q(s.url)});`,
        ...(s.version ? [`request.Version = new Version(${s.version === "2" ? "2, 0" : "1, 1"});`, `request.VersionPolicy = HttpVersionPolicy.RequestVersionExact;`] : []),
        ...s.headers.filter(([n]) => n.toLowerCase() !== "content-type").map(([n, v]) => `request.Headers.TryAddWithoutValidation(${q(n)}, ${q(v)});`),
        ...(withBody ? [`request.Content = new StringContent(${q(s.body)}, System.Text.Encoding.UTF8, ${q(s.headers.find(([n]) => n.toLowerCase() === "content-type")?.[1] ?? "text/plain")});`] : []),
        `using var response = await client.SendAsync(request);`,
        `Console.WriteLine($"{(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");`,
      ].join("\n");
  }
}
