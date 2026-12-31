// Import and export (DOC-30 §3.13, §3.16; mockup x-import, x-import-done, x-export): a file or a
// pasted command read in the browser and handed to the server, what the import says it did, dropped and
// moved, and an export that stops at a value that looks like a secret until it is kept on purpose.
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ApiExportDropped, ApiImportOutput } from "@/gen/api";
import { ExportDialog, ImportDialog, ImportResult } from "@/tools/api/ImportExport";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";
import { DATA, leftovers } from "./support/pseudo";

afterEach(async () => {
  cleanup();
  await useLanguage("en");
});

const OUT: ApiImportOutput = {
  requests: 23,
  folders: 3,
  matched: 18,
  notInSpec: 5,
  environment: "staging",
  variables: 9,
  secretVariables: 2,
  keptMine: 0,
  variablesLeftOut: 0,
  findings: [{ id: "r1", name: "Pay", place: "headers.2", why: "keyPrefix", variable: "apiKey" }],
  dropped: { scripts: 4, tests: 6, auth: 1, files: 0, entries: 0 },
  scripts: [{ id: "r1", name: "Pay", uses: ["pm.vault", "require('x')"] }, { id: "r2", name: "Refund", uses: [] }, { id: "f1", name: "Flow", uses: [] }],
  skipped: 0,
  problems: [],
  secretsToSet: ["cardToken"],
};
const ENVS = [{ id: "dev", name: "dev", baseUrl: "https://d" }, { id: "staging", name: "staging", baseUrl: "https://s" }];
const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent?.trim() ?? ""))) ?? null;

function fakeClient(over: { exportFindings?: boolean; dropped?: ApiExportDropped[] } = {}) {
  const calls: Record<string, unknown[]> = { postman: [], plain: [], exported: [], listed: [] };
  return {
    calls,
    client: {
      api: {
        requests: {
          importPostman: async (i: unknown) => (calls["postman"]!.push(i), OUT),
          import: async (i: unknown) => (calls["plain"]!.push(i), OUT),
          list: async () => ({ items: [] }),
          export: async (i: { kept?: string[] | null }) => {
            calls["exported"]!.push(i);
            return over.exportFindings && !i.kept ? { findings: [{ key: "r1:headers.0", name: "Pay", why: "keyPrefix" }], files: [], dropped: [] } : { findings: [], files: [{ name: "requests.json", total: 2, base64: btoa("{}") }], dropped: over.dropped ?? [] };
          },
        },
      },
    },
  };
}
function chooseFile(label: RegExp, name: string, content: string) {
  const input = [...document.querySelectorAll<HTMLInputElement>("input[type=file]")].find((i) => label.test(i.closest("[data-slot=field]")?.textContent ?? "")) ?? null;
  if (!input) throw new Error(`no file input for ${label}`);
  const file = new File([content], name, { type: "application/json" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("import", () => {
  test("a Postman collection with its environment: read in the browser, sent with the environment's name, then what it did", async () => {
    const { client, calls } = fakeClient();
    render(<ImportDialog open onOpenChange={() => undefined} client={client as never} connId="c1" envs={ENVS} active="staging" />);
    await settle();
    // Insomnia 5 exports YAML.
    expect(document.querySelector<HTMLInputElement>("input[type=file]")?.accept.split(",")).toEqual(expect.arrayContaining([".json", ".har", ".yaml", ".yml"]));
    expect((button("Import") as HTMLButtonElement).disabled).toBe(true);
    chooseFile(/Collection file/, "c.json", '{"info":{}}');
    chooseFile(/Environment file/, "e.json", '{"values":[]}');
    await settle(4);
    await click(button("Import"));
    await settle(8);
    expect(calls["postman"]).toEqual([{ connId: "c1", collection: '{"info":{}}', environment: '{"values":[]}', globals: null, into: "staging" }]);
    const result = document.querySelector("[data-testid=import-result]")!;
    expect(result.textContent).toContain("Imported 23 requests");
    expect(result.textContent).toContain("18 matched an endpoint of the spec, 5 kept as requests not in the spec.");
    expect(result.textContent).toContain("4 scripts, 6 tests, 1 auth helper");
    expect(result.textContent).toContain("headers.2 of Pay moved to a secret variable: {{apiKey}}");
    expect(result.textContent).toContain("cardToken");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a cURL command is pasted, not a file", async () => {
    const { client, calls } = fakeClient();
    render(<ImportDialog open onOpenChange={() => undefined} client={client as never} connId="c1" envs={ENVS} active="dev" />);
    await settle();
    await click(document.querySelector("[role=radio][value=curl], input[value=curl]") ?? [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("cURL")) ?? null);
    await settle();
    await type(document.querySelector("textarea")!, "curl https://x/y");
    await click(button("Import"));
    await settle(6);
    expect(calls["plain"]).toEqual([{ connId: "c1", file: "curl https://x/y", into: "dev" }]);
  });

  test("a failed import says why and stays open", async () => {
    const { client } = fakeClient();
    (client.api.requests as { importPostman: unknown }).importPostman = async () => {
      throw new Error("not a Postman collection");
    };
    render(<ImportDialog open onOpenChange={() => undefined} client={client as never} connId="c1" envs={ENVS} active="dev" />);
    await settle();
    chooseFile(/Collection file/, "c.json", "x");
    await settle(4);
    await click(button("Import"));
    await settle(6);
    expect(document.querySelector("[data-testid=import-error]")?.textContent).toBe("not a Postman collection");
  });

  test("the result says nothing about what did not happen", () => {
    render(<ImportResult out={{ ...OUT, scripts: [], folders: 0, variables: 0, secretVariables: 0, findings: [], dropped: { scripts: 0, tests: 0, auth: 0, files: 0, entries: 0 }, secretsToSet: [] }} />);
    expect(document.body.textContent).not.toContain("Folders");
    expect(document.body.textContent).not.toContain("Dropped");
    expect(document.body.textContent).not.toContain("Scripts");
  });

  test("scripts are said to be kept and off, with what they use that is not here", () => {
    render(<ImportResult out={OUT} />);
    expect(document.body.textContent).toContain("3 requests and folders have scripts. They are kept, switched off.");
    expect(document.body.textContent).toContain("Pay uses what Mightyconsole does not have: pm.vault, require('x')");
  });

  test("their scripts are turned on after asking; one that cannot be is named", async () => {
    const { client } = fakeClient();
    const saved: { request: { id: string; scripts: { on: boolean } }; etag: string }[] = [];
    Object.assign(client.api.requests, {
      get: async ({ id }: { id: string }) => ({ request: { id, name: id, scripts: { before: "a", after: "", on: false }, etag: `e-${id}`, basis: null, createdAt: 1, updatedAt: 1 } }),
      save: async (input: (typeof saved)[number]) => {
        if (input.request.id === "r2") throw new Error("changed");
        saved.push(input);
      },
    });
    render(<ImportDialog open onOpenChange={() => undefined} client={client as never} connId="c1" envs={ENVS} active="staging" />);
    await settle();
    chooseFile(/Collection file/, "c.json", "{}");
    await settle(4);
    await click(button("Import"));
    await settle(8);
    await click(button("Turn on scripts…"));
    await settle(4);
    expect(saved).toEqual([]);
    expect(byText("Turn on the scripts of 3 requests and folders?")).not.toBeNull();
    await click(button("Turn on scripts"));
    await settle(12);
    expect(saved.map((s) => [s.request.id, s.request.scripts.on, s.etag, "createdAt" in s.request])).toEqual([["r1", true, "e-r1", false], ["f1", true, "e-f1", false]]);
    expect(document.querySelector("[data-testid=scripts-on]")?.textContent).toBe("Scripts of 2 requests and folders are onUnable to turn on: Refund");
    expect(button("Turn on scripts…")).toBeNull();
  });

  test("Vietnamese and pseudo-language", async () => {
    const { client } = fakeClient();
    await useLanguage("vi");
    render(<ImportDialog open onOpenChange={() => undefined} client={client as never} connId="c1" envs={ENVS} active="dev" />);
    await settle();
    expect(byText("Nhập")).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const { container } = render(<ImportDialog open onOpenChange={() => undefined} client={client as never} connId="c1" envs={ENVS} active="dev" />);
    await settle();
    expect(leftovers(container, [...DATA, "Postman", "Insomnia", "Bruno", "cURL", "HAR", "Mightyconsole", "dev", "staging", "v2.1", "JSON", "URL", "globals"])).toEqual([]);
  });
});

describe("export", () => {
  test("Postman by default; a finding stops it until it is kept on purpose, then the file is written", async () => {
    const saved: string[] = [];
    (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:x";
    (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
    HTMLAnchorElement.prototype.click = function () {
      saved.push(this.download);
    };
    const { client, calls } = fakeClient({ exportFindings: true });
    render(<ExportDialog onClose={() => undefined} client={client as never} connId="c1" name="payments-api" active="staging" />);
    await settle();
    await click(button("Export"));
    await settle(6);
    expect(calls["exported"]).toEqual([{ connId: "c1", format: "postman", samples: false, environment: "staging", kept: null }]);
    expect(document.querySelector("[data-testid=export-findings]")?.textContent).toContain("Pay starts like a known key.");
    expect((button("Export") as HTMLButtonElement).disabled).toBe(true);
    await click(button("Mark as not a secret"));
    await click(button("Export"));
    await settle(8);
    expect(calls["exported"]!.at(-1)).toMatchObject({ kept: ["r1:headers.0"] });
    expect(saved).toEqual(["requests.json"]);
  });

  test.each([
    ["en", "Export", "Close", "Not in the Postman file", "Postman files hold no gRPC requests:", "Without their init payload, which Postman files do not hold:"],
    ["vi", "Xuất", "Đóng", "Không có trong tệp Postman", "Tệp Postman không chứa được request gRPC:", "Thiếu init payload, vì tệp Postman không chứa được:"],
  ] as const)("a request the file does not hold is named before the dialog goes (%s)", async (lang, submit, close, title, line, payload) => {
    await useLanguage(lang);
    (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:x";
    (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
    HTMLAnchorElement.prototype.click = () => undefined;
    const closed = vi.fn();
    const { client } = fakeClient({ dropped: [{ id: "g1", name: "Get stock", what: "grpc" }, { id: "g2", name: "Watch stock", what: "grpc" }, { id: "q1", name: "Prices", what: "initPayload" }] });
    render(<ExportDialog onClose={closed} client={client as never} connId="c1" name="payments-api" active="staging" />);
    await settle();
    await click(button(submit));
    await settle(8);
    const note = document.querySelector("[data-testid=export-dropped]");
    expect(note?.textContent).toBe(`${title}${line}Get stockWatch stock${payload}Prices`);
    expect(closed).not.toHaveBeenCalled();
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button(close));
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
