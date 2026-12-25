// Scripts before and after a send, in Postman's `pm` (DOC-39 §3, §4): which ones run around a request,
// what the editor offers and marks, and the ready-made blocks. The server runs them; what a script may
// do is decided there.
import type { CodeCompletion, CodeCompletionItem } from "@/components/ui/code-editor";
import { i18n } from "@/i18n/i18n";
import type { ApiItemDraft, ApiItemSummary, ApiScriptEvent, ApiScriptRef, ApiScripts } from "@/gen/api";

export const NO_SCRIPTS: ApiScripts = { before: "", after: "", on: true };
const holds = (s: ApiScripts | null | undefined) => !!s && (s.before.trim() !== "" || s.after.trim() !== "");
export const areOff = (s: ApiScripts | null | undefined) => holds(s) && !s!.on;
const run = (s: ApiScripts | null | undefined) => holds(s) && s!.on;
/** The API's own scripts, which run before every folder's and request's. */
export const scriptsOf = (fields: Record<string, unknown>): ApiScripts | undefined => (fields["scripts"] as ApiScripts | null | undefined) ?? undefined;

/** "After", or "After of Checkout flow" for a script that is not the request's own. */
export function scriptName(script: ApiScriptRef, owner: string | null): string {
  const event = script.event === "before" ? i18n.t(($) => $.scripts.before, { ns: "api" }) : i18n.t(($) => $.scripts.after, { ns: "api" });
  return owner === null ? event : i18n.t(($) => $.scripts.ofOwner, { ns: "api", script: event, owner });
}

/** Which scripts run around a send of `draft`: its own, and those of the folders above it or the API. */
export function running(draft: Pick<ApiItemDraft, "parent" | "scripts">, items: readonly ApiItemSummary[], fields: Record<string, unknown>): { own: boolean; above: boolean } {
  let above = run(scriptsOf(fields));
  const seen = new Set<string>();
  for (let id = draft.parent; id && !above && !seen.has(id); ) {
    seen.add(id);
    const folder = items.find((i) => i.id === id);
    above = folder?.scripts === true;
    id = folder?.parent;
  }
  return { own: run(draft.scripts), above };
}

/** What throws here, and the modules `require` gives: as `scripts.rs` has them (a test compares). */
export const NOT_HERE = ["pm.vault", "pm.visualizer", "pm.require", "pm.mock", "pm.message", "pm.state", "pm.datasets", "pm.execution.runRequest"];
export const MODULES = ["ajv", "assert", "atob", "btoa", "buffer", "chai", "cheerio", "crypto-js", "csv-parse/lib/sync", "events", "lodash", "moment", "path", "querystring", "tv4", "url", "util", "uuid", "xml2js"];
const CALLS = new RegExp(`(?<![\\p{L}\\p{N}_$.])(?:(?:${NOT_HERE.map((n) => n.replaceAll(".", "\\.")).join("|")})(?![\\p{L}\\p{N}_$])|require\\(\\s*(['"\`])([^\\n]*?)\\1)`, "gu");

/** The calls of `source` that are not available here, by 1-based line and column. It reads words, not JavaScript. */
export function unsupported(source: string): { name: string; line: number; column: number; endColumn: number }[] {
  return source.split("\n").flatMap((text, i) =>
    [...text.matchAll(CALLS)]
      .filter((m) => m[2] === undefined || !MODULES.includes(m[2]))
      .map((m) => ({ name: m[2] === undefined ? m[0] : `require("${m[2]}")`, line: i + 1, column: m.index + 1, endColumn: m.index + 1 + m[0].length })),
  );
}

/** `draft` with other scripts; with none, the field goes, so a draft put back as it was is unchanged. */
export function withScripts<D extends { scripts?: ApiScripts | null }>(draft: D, scripts: ApiScripts | undefined): D {
  const { scripts: _was, ...rest } = draft;
  return (scripts ? { ...rest, scripts } : rest) as D;
}

const t = i18n.t;

/** Every part of `pm` that works here, with a short text. */
function parts(event: ApiScriptEvent): CodeCompletionItem[] {
  const call = (label: string, detail: string, insertText = label): CodeCompletionItem => ({ label, detail, insertText, snippet: true, kind: "function" });
  const value = (label: string, detail: string): CodeCompletionItem => ({ label, detail, kind: "property" });
  const scope = (name: string, detail: string) => [call(`${name}.get()`, detail, `${name}.get("\${1:name}")`), call(`${name}.set()`, detail, `${name}.set("\${1:name}", \${2:value})`), call(`${name}.unset()`, detail, `${name}.unset("\${1:name}")`)];
  const mine = t(($) => $.pm.everyEnvironment, { ns: "api" });
  return [
    ...(event === "after"
      ? [
          value("pm.response", t(($) => $.pm.response, { ns: "api" })),
          call("pm.response.json()", t(($) => $.pm.json, { ns: "api" })),
          call("pm.response.text()", t(($) => $.pm.text, { ns: "api" })),
          value("pm.response.code", t(($) => $.pm.code, { ns: "api" })),
          value("pm.response.status", t(($) => $.pm.reason, { ns: "api" })),
          value("pm.response.responseTime", t(($) => $.pm.time, { ns: "api" })),
          value("pm.response.responseSize", t(($) => $.pm.size, { ns: "api" })),
          call("pm.response.headers.get()", t(($) => $.pm.header, { ns: "api" }), 'pm.response.headers.get("${1:name}")'),
          call("pm.response.to.have.status()", t(($) => $.pm.checkStatus, { ns: "api" }), "pm.response.to.have.status(${1:200})"),
          call("pm.response.to.have.header()", t(($) => $.pm.checkHeader, { ns: "api" }), 'pm.response.to.have.header("${1:name}")'),
          call("pm.response.to.have.jsonBody()", t(($) => $.pm.checkBody, { ns: "api" }), 'pm.response.to.have.jsonBody("${1:path}")'),
          call("pm.response.to.have.jsonSchema()", t(($) => $.pm.checkSchema, { ns: "api" }), "pm.response.to.have.jsonSchema(${1:schema})"),
          value("pm.response.to.be.ok", t(($) => $.pm.checkOk, { ns: "api" })),
        ]
      : [call("pm.execution.skipRequest()", t(($) => $.pm.skip, { ns: "api" }))]),
    call("pm.test()", t(($) => $.pm.test, { ns: "api" }), 'pm.test("${1:name}", () => {\n  $0\n});'),
    call("pm.test.skip()", t(($) => $.pm.testSkip, { ns: "api" }), 'pm.test.skip("${1:name}", () => {\n  $0\n});'),
    call("pm.expect()", t(($) => $.pm.expect, { ns: "api" }), "pm.expect(${1:value}).to.${0}"),
    ...scope("pm.environment", t(($) => $.pm.environment, { ns: "api" })),
    ...scope("pm.collectionVariables", mine),
    ...scope("pm.globals", mine),
    ...scope("pm.variables", t(($) => $.pm.variables, { ns: "api" })),
    call("pm.variables.replaceIn()", t(($) => $.pm.replaceIn, { ns: "api" }), 'pm.variables.replaceIn("{{${1:name}}}")'),
    call("pm.iterationData.get()", t(($) => $.pm.data, { ns: "api" }), 'pm.iterationData.get("${1:name}")'),
    value("pm.request.method", t(($) => $.pm.method, { ns: "api" })),
    value("pm.request.url", t(($) => $.pm.url, { ns: "api" })),
    value("pm.request.body.raw", t(($) => $.pm.requestBody, { ns: "api" })),
    call("pm.request.headers.get()", t(($) => $.pm.requestHeader, { ns: "api" }), 'pm.request.headers.get("${1:name}")'),
    ...(event === "before"
      ? [call("pm.request.headers.upsert()", t(($) => $.pm.setHeader, { ns: "api" }), 'pm.request.headers.upsert({ key: "${1:name}", value: ${2:value} })'), call("pm.request.headers.remove()", t(($) => $.pm.removeHeader, { ns: "api" }), 'pm.request.headers.remove("${1:name}")')]
      : []),
    call("pm.cookies.get()", t(($) => $.pm.cookie, { ns: "api" }), 'pm.cookies.get("${1:name}")'),
    call("pm.cookies.jar()", t(($) => $.pm.jar, { ns: "api" })),
    call("pm.sendRequest()", t(($) => $.pm.send, { ns: "api" }), 'await pm.sendRequest("${1:/path}")'),
    value("pm.info.requestName", t(($) => $.pm.requestName, { ns: "api" })),
    value("pm.info.iteration", t(($) => $.pm.iteration, { ns: "api" })),
    call("pm.execution.setNextRequest()", t(($) => $.pm.next, { ns: "api" }), 'pm.execution.setNextRequest("${1:name}")'),
    call("console.log()", t(($) => $.pm.log, { ns: "api" }), "console.log(${1:value})"),
    call("require()", t(($) => $.pm.require, { ns: "api" }), 'require("${1:lodash}")'),
    value("CryptoJS", "crypto-js"),
  ];
}

/** The editor's suggestions: a chain such as `pm.res` is completed as a whole. */
export const completionOf = (event: ApiScriptEvent): CodeCompletion => ({
  triggerCharacters: ["."],
  provide: ({ text, offset }) => {
    const typed = /(?:[\w$]+(?:\(\))?\.)*[\w$]*$/.exec(text.slice(0, offset))![0];
    const replace = { start: offset - typed.length, end: offset };
    return parts(event)
      .filter((p) => !typed.includes(".") || p.label.toLowerCase().startsWith(typed.toLowerCase()))
      .map((p) => ({ ...p, replace }));
  },
});

/** Whole blocks to start from. */
export const blocks = (event: ApiScriptEvent): { label: string; text: string }[] =>
  event === "before"
    ? [
        { label: t(($) => $.blocks.header, { ns: "api" }), text: 'pm.request.headers.upsert({ key: "X-Trace", value: pm.variables.replaceIn("{{$uuid}}") });' },
        { label: t(($) => $.blocks.variable, { ns: "api" }), text: 'pm.variables.set("startedAt", new Date().toISOString());' },
        { label: t(($) => $.blocks.sign, { ns: "api" }), text: 'const secret = pm.environment.get("signingKey");\nconst signature = CryptoJS.HmacSHA256(pm.request.body.raw, secret).toString();\npm.request.headers.upsert({ key: "X-Signature", value: signature });' },
        { label: t(($) => $.blocks.send, { ns: "api" }), text: 'const answer = await pm.sendRequest("/status");\nconsole.log(answer.code);' },
        { label: t(($) => $.blocks.skip, { ns: "api" }), text: 'if (!pm.environment.get("token")) pm.execution.skipRequest();' },
      ]
    : [
        { label: t(($) => $.blocks.status, { ns: "api" }), text: 'pm.test("The status is 200", () => {\n  pm.response.to.have.status(200);\n});' },
        { label: t(($) => $.blocks.value, { ns: "api" }), text: 'pm.test("The body has an id", () => {\n  pm.expect(pm.response.json()).to.have.property("id");\n});' },
        { label: t(($) => $.blocks.keep, { ns: "api" }), text: 'pm.environment.set("id", pm.response.json().id);' },
        { label: t(($) => $.blocks.responseHeader, { ns: "api" }), text: 'pm.test("The answer is JSON", () => {\n  pm.expect(pm.response.headers.get("Content-Type")).to.include("application/json");\n});' },
        { label: t(($) => $.blocks.time, { ns: "api" }), text: 'pm.test("It answers within 500 ms", () => {\n  pm.expect(pm.response.responseTime).to.be.below(500);\n});' },
        { label: t(($) => $.blocks.schema, { ns: "api" }), text: 'pm.test("The body has the expected shape", () => {\n  pm.response.to.have.jsonSchema({ type: "object", required: ["id"], properties: { id: { type: "string" } } });\n});' },
      ];
