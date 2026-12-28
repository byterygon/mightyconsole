import { expect, test } from "vitest";
import type { ApiItemDraft } from "@/gen/api";
import { LANGUAGES, shapeOf, snippet } from "./snippets";

const draft = (settings?: ApiItemDraft["settings"]): ApiItemDraft => ({ kind: "request", name: "r", method: "GET", path: "/a", params: [], headers: [], auth: { kind: "none" }, after: [], variables: {}, settings: settings ?? null });

test("a chosen HTTP version is in each language that has one", () => {
  const all = (version: "1.1" | "2", base: string) => Object.fromEntries(LANGUAGES.map((l) => [l, snippet(l, shapeOf(draft({ httpVersion: version }), base))]));
  const two = all("2", "https://x.example");
  expect(two["curl"]).toContain("curl --http2 -X GET");
  expect(two["http"]).toContain("GET /a HTTP/2");
  expect(two["go"]).toContain("protocols.SetHTTP2(true)");
  expect(two["java"]).toContain("HttpClient.Version.HTTP_2");
  expect(two["csharp"]).toContain("new Version(2, 0)");
  const plain = all("2", "http://x.example");
  expect(plain["curl"]).toContain("--http2-prior-knowledge");
  expect(plain["go"]).toContain("SetUnencryptedHTTP2");
  expect(all("1.1", "https://x.example")["curl"]).toContain("--http1.1");
});

test("Automatic says nothing, and a compressed answer is undone by curl", () => {
  const curl = (settings?: ApiItemDraft["settings"]) => snippet("curl", shapeOf(draft(settings), "https://x.example"));
  expect(curl()).toBe("curl -X GET 'https://x.example/a'");
  expect(curl({ acceptCompressed: true })).toBe("curl --compressed -X GET 'https://x.example/a' \\\n  -H 'Accept-Encoding: gzip, deflate, br, zstd'");
});
