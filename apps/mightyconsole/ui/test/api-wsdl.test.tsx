// Importing a WSDL and the fault of an answer (DOC-41 §6; mockup s-import, s-ops, s-dtd, s-fault):
// a missing file is named, a refused one says why, what is there already is not ticked, and what is
// ticked is saved as new requests. The reader itself is tested on the server.
import { afterEach, describe, expect, test } from "vitest";
import type { Me } from "@/gen/api";
import { AccessProvider } from "@/app/access-ui";
import { Toast } from "@/components/ui/toast";
import type { ApiItemSummary, ApiWsdlReadOutput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTreeData, release } from "@/tools/api/state";
import { newItems } from "@/tools/api/tree";
import { WsdlImport } from "@/tools/api/WsdlImport";
import { beautifyXml, faultOf } from "@/tools/api/xml";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, type, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "erp", createdAt: "", updatedAt: "", fields: { environments: [{ id: "dev", name: "dev", baseUrl: "https://d.example/v1" }, { id: "staging", name: "staging", baseUrl: "https://s.example/v1" }] }, secrets: {}, extras: {} };
const request = (name: string) => ({ kind: "request" as const, name, method: "POST", path: "/services/invoices", params: [], headers: [{ name: "SOAPAction", value: `"urn:${name}"` }], auth: { kind: "inherit" as const }, variables: {}, wsdl: { binding: "{urn:i}InvoiceSoap", operation: name, digest: "d" } });
const made = (name: string, existing: { folder?: string; changed: boolean }[] = []) => ({ name, request: request(name), existing });
const OUT = {
  missing: [],
  bindings: [
    { name: "InvoiceSoap", soap: "1.1", folder: "Invoices", address: "http://erp.internal.example:8080", operations: [made("GetInvoice"), made("CreateInvoice"), made("ListInvoices", [{ folder: "f1", changed: false }]), { name: "ExportLedger", unable: "encoded", existing: [] }] },
    { name: "InvoiceSoap12", soap: "1.2", folder: "InvoiceSoap12", operations: [made("GetInvoice")] },
  ],
} as unknown as ApiWsdlReadOutput;
const FOLDER = { id: "f1", kind: "folder", name: "Invoices", updatedAt: 1 } as unknown as ApiItemSummary;
const THERE = { id: "r1", kind: "request", name: "ListInvoices", parent: "f1", updatedAt: 1 } as unknown as ApiItemSummary;

async function open(out: ApiWsdlReadOutput | Error, items: ApiItemSummary[] = [], failAt = Infinity, me?: Me) {
  const calls = { read: [] as unknown[], saved: [] as { request: { kind: string; name: string; parent: string | null } }[], uploads: [] as string[], aborted: [] as string[], closed: 0 };
  const client = {
    api: {
      spec: { versions: async () => ({ versions: [] }), index: async () => null },
      prefs: { get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false }), set: async () => ({}) },
      uploads: {
        start: async ({ fileName }: { fileName: string }) => (calls.uploads.push(fileName), { uploadId: `u-${fileName}`, partBytes: 1024 }),
        part: async () => ({ received: 1 }),
        finish: async ({ uploadId }: { uploadId: string }) => ({ uploadId, fileName: uploadId.slice(2), size: 1 }),
        abort: async ({ uploadId }: { uploadId: string }) => (calls.aborted.push(uploadId), {}),
      },
      wsdl: {
        read: async (input: unknown) => {
          calls.read.push(input);
          if (out instanceof Error) throw out;
          return out;
        },
      },
      requests: {
        list: async () => ({ items }),
        save: async (input: { request: { kind: string; name: string; parent: string | null } }) => {
          if (calls.saved.length >= failAt) throw new Error("the store is full");
          calls.saved.push(input);
          if (input.request.kind === "folder") items = [...items, { id: "f2", kind: "folder", name: input.request.name, updatedAt: 1 } as unknown as ApiItemSummary];
          return { id: input.request.kind === "folder" ? "f2" : "r9" };
        },
      },
    },
  };
  apiTreeData.load({ profile: p, connId: "c1", client: client as never });
  await settle(8);
  const sheet = <WsdlImport client={client as never} connId="c1" profile={p} onClose={() => calls.closed++} />;
  render(me ? <Toast><AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>{sheet}</AccessProvider></Toast> : sheet);
  await settle();
  return calls;
}
const button = (name: string | RegExp) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name || b.getAttribute("aria-label") === name : name.test(b.textContent ?? ""))) ?? null;
async function choose(...names: string[]) {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { value: names.map((n) => new File(["<a/>"], n)), configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}
const rows = () => [...document.querySelectorAll("[data-testid=wsdl-operations] li")].map((li) => `${li.querySelector("[role=checkbox]")?.getAttribute("aria-checked") === "true" ? "x" : "-"} ${[...li.querySelectorAll("label > span:not([role])")].map((s) => s.textContent).join(" | ")}`.trim());
const text = (id: string) => document.querySelector(`[data-testid=${id}]`)?.textContent ?? null;
const read = async (...names: string[]) => {
  await choose(...names);
  await click(button("Read the files"));
  await settle(10);
};

describe("import a WSDL", () => {
  test("files are read for the active environment, removed from the server, and what is ticked is saved in a new folder", async () => {
    const calls = await open(OUT);
    expect(button("Read the files")!.disabled).toBe(true);
    await read("types.xsd", "invoices.wsdl");
    expect(calls.read).toEqual([{ connId: "c1", environment: "staging", uploadIds: ["u-types.xsd", "u-invoices.wsdl"], address: null }]);
    expect(calls.aborted).toEqual(["u-types.xsd", "u-invoices.wsdl"]);
    expect(document.body.textContent).toContain("invoices.wsdl");
    expect(document.body.textContent).toContain("1 more file");
    expect(rows()).toEqual(["x GetInvoice", "x CreateInvoice", "x ListInvoices", "- ExportLedger | RPC/encoded style is not supported"]);
    expect(document.body.textContent).toContain("The WSDL names http://erp.internal.example:8080. It is not used.");
    expect(document.body.textContent).toContain("3 of 4 operations");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("Add 3 requests"));
    await settle(12);
    expect(calls.saved.map((s) => [s.request.kind, s.request.name, s.request.parent])).toEqual([["folder", "Invoices", null], ["request", "GetInvoice", "f2"], ["request", "CreateInvoice", "f2"], ["request", "ListInvoices", "f2"]]);
    expect(calls.saved[1]!.request).toEqual({ ...request("GetInvoice"), parent: "f2" });
    expect(calls.closed).toBe(1);
  });

  test("an operation that is there already is not ticked; ticking it adds a second request and replaces nothing", async () => {
    const calls = await open(OUT, [FOLDER, THERE]);
    await read("invoices.wsdl");
    expect(rows()[2]).toBe("- ListInvoices | Already in the folder");
    expect(button("Add 2 requests")).not.toBeNull();
    await click(document.querySelectorAll("[data-testid=wsdl-operations] [role=checkbox]")[2]!);
    await click(button("Add 3 requests"));
    await settle(12);
    expect(calls.saved.map((s) => [s.request.name, s.request.parent, "id" in s.request])).toEqual([["GetInvoice", "f1", false], ["CreateInvoice", "f1", false], ["ListInvoices (2)", "f1", false]]);
  });

  test("one that a saved request cannot hold says so; a second one of a long name still fits", async () => {
    const long = "n".repeat(200);
    const calls = await open({ ...OUT, bindings: [{ ...OUT.bindings[0]!, operations: [made(long), { name: "Far", unable: "limits", existing: [] }] }] }, [FOLDER, { ...THERE, name: long }]);
    await read("invoices.wsdl");
    expect(rows()[1]).toBe("- Far | Its name, action, path or query is too long to save");
    await click(button("Add 1 request"));
    await settle(12);
    expect(calls.saved.map((s) => s.request.name)).toEqual([`${"n".repeat(190)} (2)`]);
  });

  test("one made from another version of the WSDL says so and is not ticked", async () => {
    await open({ ...OUT, bindings: [{ ...OUT.bindings[0]!, operations: [made("ListInvoices", [{ folder: "f1", changed: true }]) as never] }] }, [FOLDER, THERE]);
    await read("invoices.wsdl");
    expect(rows()).toEqual(["- ListInvoices | In the folder, from another version"]);
    expect(button("Add 0 requests")!.disabled).toBe(true);
  });

  test("a save that fails keeps what is left, and nothing is added twice", async () => {
    const calls = await open(OUT, [], 2);
    await read("invoices.wsdl");
    await click(button("Add 3 requests"));
    await settle(12);
    expect(text("wsdl-failed")).toContain("Not everything was added");
    expect(calls.closed).toBe(0);
    expect(rows().slice(0, 3)).toEqual(["- GetInvoice", "x CreateInvoice", "x ListInvoices"]);
    expect(calls.saved.map((s) => s.request.name)).toEqual(["Invoices", "GetInvoice"]);
  });

  test("a missing file is named; it can be added, or left out", async () => {
    const calls = await open({ ...OUT, missing: [{ name: "common/money.xsd", neededBy: "types.xsd" }] });
    await read("invoices.wsdl", "types.xsd");
    expect(text("wsdl-files")).toContain("common/money.xsdMissing");
    expect(text("wsdl-missing")).toBe("1 file is missingtypes.xsd needs common/money.xsd.Nothing is fetched by itself.");
    expect(rows()).toEqual([]);
    expect(await axeViolations(document.body)).toEqual([]);
    // The button is gone, and so would the focus be.
    await click(button("Go on without them"));
    expect(rows()).toHaveLength(4);
    expect((document.activeElement as HTMLInputElement).value).toBe("Invoices");
    await click(button("Change…"));
    expect(document.activeElement).toBe(document.querySelector("input[type=file]"));
    await choose("money.xsd");
    await click(button("Read the files"));
    await settle(10);
    expect(calls.uploads.slice(2)).toEqual(["invoices.wsdl", "types.xsd", "money.xsd"]);
  });

  test("two files of one name are both kept: types.xsd of two folders", async () => {
    const calls = await open(OUT);
    await choose("a.wsdl", "types.xsd");
    expect(text("wsdl-files")).not.toContain("Same name");
    await choose("types.xsd");
    // An old copy is told by its time.
    expect([...document.querySelectorAll("[data-testid=wsdl-files] li")].map((li) => /Same name, saved \d+ \w+ \d{4}, [\d:]+/.test(li.textContent ?? ""))).toEqual([false, true, true]);
    expect([...document.querySelectorAll("[data-testid=wsdl-files] li")].map((li) => li.querySelector("[title]")?.textContent)).toEqual(["a.wsdl", "types.xsd", "types.xsd"]);
    await click(button("Read the files"));
    await settle(10);
    expect(calls.uploads).toEqual(["a.wsdl", "types.xsd", "types.xsd"]);
  });

  test("a refused file says which line and why; the next choice clears it", async () => {
    await open({ refused: { file: "invoices.wsdl", line: 2, why: "dtd" }, missing: [], bindings: [] });
    await read("invoices.wsdl");
    expect(text("wsdl-refused")).toBe("Unable to read invoices.wsdlLine 2 has a document type declaration (DTD). Files with one are refused, because they can read other files.");
    expect(text("wsdl-nothing")).toBeNull();
    await click(button("Remove invoices.wsdl"));
    expect(text("wsdl-refused")).toBeNull();
    await choose(...Array.from({ length: 51 }, (_, n) => `${n}.xsd`));
    expect(document.body.textContent).toContain("At most 50 files, 32 MiB together.");
    expect(button("Read the files")!.disabled).toBe(true);
  });

  test("from an address below the base URL, as typed; a failure is said", async () => {
    const calls = await open(new Error("/services answered 404"));
    await click(button("From an address"));
    expect(document.body.textContent).toContain("Below the base URL https://s.example/v1");
    expect(document.querySelector("input[type=file]")).toBeNull();
    await type(document.querySelector<HTMLInputElement>("input:not([type=file])")!, "/services/invoices?wsdl");
    await click(button("Read the WSDL"));
    await settle(8);
    expect(calls.read).toEqual([{ connId: "c1", environment: "staging", uploadIds: [], address: "/services/invoices?wsdl" }]);
    expect(text("wsdl-failed")).toContain("answered 404");
  });

  test("without api.write the sheet says who can, and reads nothing", async () => {
    const me = { user: "human:oidc:bob", displayName: "Bob", roles: [{ role: "viewer", scope: null, via: "direct" }], permissions: [{ perm: "api.read", everywhere: true, scope: [] }], workspaces: [], groups: [] } as unknown as Me;
    const calls = await open(OUT, [], Infinity, me);
    await choose("invoices.wsdl");
    expect(button("Read the files")!.disabled).toBe(true);
    expect(document.body.textContent).toContain("api.write");
    expect(calls.read).toEqual([]);
  });

  test("the New menu has it, in Vietnamese too; pseudo-language", async () => {
    expect(newItems(p, "c1").map((i) => i.label)).toContain("Import a WSDL…");
    await useLanguage("vi");
    expect(newItems(p, "c1").map((i) => i.label)).toContain("Nhập WSDL…");
    await useLanguage("pseudo");
    await open(OUT);
    await choose("invoices.wsdl");
    const names = [...DATA, "invoices.wsdl", "InvoiceSoap", "SOAP", "GetInvoice", "CreateInvoice", "ListInvoices", "ExportLedger", "kB"];
    expect(leftovers(document.body, names)).toEqual([]);
    await click(document.querySelector("button[type=submit]"));
    await settle(10);
    expect(rows()).toHaveLength(4);
    expect(leftovers(document.body, names)).toEqual([]);
  });
});

const envelope = (ns: string, body: string) => new TextEncoder().encode(`<?xml version="1.0"?><s:Envelope xmlns:s="${ns}"><s:Body>${body}</s:Body></s:Envelope>`);
const V11 = "http://schemas.xmlsoap.org/soap/envelope/";
const V12 = "http://www.w3.org/2003/05/soap-envelope";

test("the fault of a SOAP answer, 1.1 and 1.2; anything else has none", () => {
  expect(faultOf(envelope(V11, "<s:Fault><faultcode>s:Client</faultcode><faultstring>Invoice &lt;9&gt; does not exist.</faultstring></s:Fault>"))).toEqual({ code: "s:Client", text: "Invoice <9> does not exist." });
  expect(faultOf(envelope(V12, "<s:Fault><s:Code><s:Value>s:Sender</s:Value><s:Subcode><s:Value>m:NoInvoice</s:Value></s:Subcode></s:Code><s:Reason><s:Text>Gone</s:Text></s:Reason></s:Fault>"))).toEqual({ code: "s:Sender, m:NoInvoice", text: "Gone" });
  expect(faultOf(envelope(V11, "<Ok>Fault</Ok>"))).toBeNull();
  expect(faultOf(envelope("urn:other", "<s:Fault/>"))).toBeNull();
  expect(faultOf(new TextEncoder().encode("<s:Fault"))).toBeNull();
  expect(faultOf(new TextEncoder().encode(`<!DOCTYPE a [<!ENTITY b "Fault">]><s:Envelope xmlns:s="${V11}"/>`))).toBeNull();
});

test("Beautify lays XML out and changes no text", () => {
  expect(beautifyXml('<?xml version="1.0"?><a x="1>2"><!-- why --><b>{{id}}</b><c/><d> </d><e></e></a>')).toBe('<?xml version="1.0"?>\n<a x="1>2">\n  <!-- why -->\n  <b>{{id}}</b>\n  <c/>\n  <d> </d>\n  <e></e>\n</a>');
  const once = beautifyXml("<a><b>1</b></a>")!;
  expect(beautifyXml(once)).toBe(once);
  for (const bad of ["<a>some <b>bold</b> text</a>", "<a><b></a></b>", "<a>", "<!DOCTYPE a><a/>", "<a", "text", "<a x='1/></a>", "<a <b/></a>", "<a/><b/>", "<!-- c -->"]) expect(beautifyXml(bad)).toBeNull();
  // Comments alone in an element: a line break beside them would be text of it.
  expect(beautifyXml("<a><b><!--c--><?p?></b><c><!--d--><e/></c></a>")).toBe("<a>\n  <b><!--c--><?p?></b>\n  <c>\n    <!--d-->\n    <e/>\n  </c>\n</a>");
  // Spaces that may be content: the text stays as it is.
  for (const kept of ["<p><b>x</b> <b>y</b></p>", "<a> <![CDATA[x]]></a>", "<a>\n<![CDATA[x]]>\n</a>", "<a><![CDATA[x]]><b/></a>", "<a><b/>\n\u00a0<c/></a>", '<a xml:space="preserve">\n<b/></a>']) expect(beautifyXml(kept), kept).toBeNull();
  expect(beautifyXml("<a><b><![CDATA[ x ]]></b>\n\n<c>\n</c></a>\n")).toBe("<a>\n  <b><![CDATA[ x ]]></b>\n  <c>\n</c>\n</a>");
  expect(beautifyXml("<a>".repeat(64) + "</a>".repeat(64))).not.toBeNull();
  expect(beautifyXml("<a>".repeat(65) + "</a>".repeat(65))).toBeNull();
});

test("Beautify gives up on what would take long, and never throws", () => {
  const fill = (part: string) => part.repeat(Math.floor((1024 * 1024) / part.length));
  const half = Math.floor((1024 * 1024) / 7);
  const inputs = ["<a>".repeat(half) + "</a>".repeat(half), ...["<!--", "<![CDATA[", "<?", '<a b="', "<a '", "<a ", "<", "<a>", "<a/>\n"].map(fill)];
  // As deep as may be, with as many elements as fit: the spaces would be a hundred times the text.
  inputs.push("<a>".repeat(63) + "<a/>".repeat(260_000) + "</a>".repeat(63));
  const started = performance.now();
  for (const input of inputs) expect(beautifyXml(input), input.slice(0, 12)).toBeNull();
  // Milliseconds each when every character is read once, a minute when it is not.
  expect(performance.now() - started).toBeLessThan(10_000);
  // And what is only large is laid out.
  expect(beautifyXml(`<a>${"<b>1</b>".repeat(130_000)}</a>`)?.split("\n").length).toBe(130_002);
});
