// Samples, sharing and links (DOC-30 §3.6, §3.17.5, §3.17.7; mockup sm-list, sm-copied, sm-share,
// sm-publish, sm-linked, sm-empty, e-refused, e-secret): the samples of an endpoint, a sample read-only
// with Copy to my requests, Publish as sample with the secret detector's findings moved or kept, the
// links of an API's places, and Move to a secret variable on a saved request.
import type { ReactNode } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { AccessProvider } from "@/app/access-ui";
import { Toast } from "@/components/ui/toast";
import type { ApiSampleSummary, Me } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { PublishDialog } from "@/tools/api/PublishDialog";
import { apiHrefs } from "@/tools/api/routes";
import { SampleTab } from "@/tools/api/SampleTab";
import { SamplesTab } from "@/tools/api/SamplesTab";
import { blocking, moveToSecret, variableName, whereOf } from "@/tools/api/secrets";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";
import { DATA, leftovers } from "./support/pseudo";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [{ id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" }] }, secrets: {}, extras: {} };
const fit = { match: { state: "attached", key: "POST /payments" }, marks: [], more: false };
const REQUEST = { id: "x1", kind: "request", name: "Card payment", endpoint: "POST /payments", method: "POST", path: "/payments", params: [{ in: "query", name: "dryRun", value: "false", sendAnyway: false }], headers: [{ name: "Accept", value: "application/json" }], body: { mediaType: "application/json", text: '{"token":"{{cardToken}}"}', form: [] }, auth: { kind: "inherit" }, variables: {}, after: [], etag: "e", createdAt: 1, updatedAt: 1 };
const SUMMARIES: ApiSampleSummary[] = [
  { id: "s1", name: "Card payment, 3-D Secure", description: "A card that asks for 3-D Secure.", author: "human:oidc:alice", authorName: "Alice Martin", publishedAt: Date.UTC(2026, 11, 2), endpoint: "POST /payments", method: "POST", path: "/payments", fit } as never,
  { id: "s2", name: "Wallet payment", description: "", author: "human:oidc:carol", authorName: "Carol Diaz", publishedAt: Date.UTC(2026, 11, 4), endpoint: "POST /payments", method: "POST", path: "/payments", fit } as never,
];

function fakeClient(over: { samples?: ApiSampleSummary[] } = {}) {
  const calls: Record<string, unknown[]> = { copy: [], delete: [], publish: [], secrets: [] };
  let samples = over.samples ?? SUMMARIES;
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 7, versions: [{ version: 7, fetchedAt: Date.now(), fetchedBy: "x", title: "T", infoVersion: "1", endpoints: 1 }] }),
        index: async () => ({ version: 7, title: "Payments API", infoVersion: "2.4.0", openapi: "3.0.3", servers: [], tags: [], endpoints: [{ key: "POST /payments", method: "POST", path: "/payments", tags: ["payments"], deprecated: false }], page: 0, pages: 1, total: 1 }),
      },
      prefs: { get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false, seenVersion: 7 }) },
      requests: { list: async () => ({ items: [] }) },
      samples: {
        list: async () => ({ samples }),
        get: async ({ id }: { id: string }) => ({ sample: { ...SUMMARIES.find((s) => s.id === id), request: REQUEST, publishedAt: 1 }, fit: { ...fit, marks: [{ field: "query:dryRun", kind: "removed", required: false }] } }),
        copy: async (i: unknown) => (calls["copy"]!.push(i), { ...REQUEST, id: "n1", name: "Card payment, 3-D Secure (copy)" }),
        delete: async (i: { id: string }) => (calls["delete"]!.push(i), (samples = samples.filter((s) => s.id !== i.id)), {}),
      },
      mine: { secrets: { set: async (i: unknown) => (calls["secrets"]!.push(i), {}) } },
    },
  };
  return { client, calls };
}
async function loaded(over?: { samples?: ApiSampleSummary[] }) {
  const fake = fakeClient(over);
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(10);
  return fake;
}
const props = (client: unknown, tab: Record<string, unknown>) => ({ profile: p, connId: "c1", client, active: true, tab, note: (e: unknown) => ({ title: String(e) }), openTab: (o: unknown) => opened.push(o) }) as unknown as Parameters<typeof SamplesTab>[0];
const opened: unknown[] = [];
const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? ""))) ?? null;

describe("the tree and the links", () => {
  test("an endpoint with samples shows them as a row of its own, and the tab follows it", async () => {
    await loaded();
    const tree = apiTool.sidebarTree({ profile: p, connId: "c1" });
    const endpoint = tree.find((n) => n.id === "01API/tag/payments")!.children![0]!;
    const row = endpoint.children!.find((n) => n.id === "01API/smp/POST /payments")!;
    expect(row.label).toBe("Samples");
    expect(row.open).toEqual({ kind: "api.samples", params: { endpoint: "POST /payments", name: "POST /payments" }, title: "POST /payments" });
    expect(apiTool.nodeOfTab({ kind: "api.samples", params: { endpoint: "POST /payments" } }, p)).toEqual(["01API/tag/payments", "01API/ep/POST /payments", "01API/smp/POST /payments"]);
  });

  test("the places that have a link, and the one that has none", () => {
    expect(apiHrefs["api.overview"]!({})).toEqual({ path: "overview" });
    expect(apiHrefs["api.request"]!({ endpoint: "GET /users/{}" })).toEqual({ path: "endpoints/GET%20%2Fusers%2F%7B%7D/request" });
    expect(apiHrefs["api.request"]!({ request: "r1", endpoint: "GET /users/{}" })).toBeNull();
    expect(apiHrefs["api.samples"]!({ endpoint: "POST /payments" })).toEqual({ path: "endpoints/POST%20%2Fpayments/samples" });
    expect(apiHrefs["api.sample"]!({ sample: "s1" })).toEqual({ path: "samples/s1/sample" });
  });
});

describe("the samples of an endpoint", () => {
  test("listed with their authors; the first shown read-only; Copy to my requests; Delete asks first", async () => {
    const { client, calls } = await loaded();
    render(<SamplesTab {...props(client, { kind: "api.samples", params: { endpoint: "POST /payments", name: "POST /payments" } })} />);
    await settle(8);
    expect(document.querySelectorAll("[data-testid=sample]")).toHaveLength(2);
    expect(byText(/Alice Martin/)).not.toBeNull();
    expect(document.querySelector("[data-testid=sample-view]")?.textContent).toContain("/payments");
    expect(byText("1 mark after spec v7")).not.toBeNull();
    await click(button("Copy to my requests"));
    await settle();
    expect(calls["copy"]).toEqual([{ connId: "c1", id: "s1" }]);
    expect(document.querySelector("[data-testid=copied]")?.textContent).toContain("(copy)");
    await click(button("Delete"));
    await settle();
    expect(calls["delete"]).toEqual([]);
    await click([...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent === "Delete") ?? null);
    await settle(6);
    expect(calls["delete"]).toEqual([{ connId: "c1", id: "s1" }]);
    expect(document.querySelectorAll("[data-testid=sample]")).toHaveLength(1);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a viewer's Delete is off with the reason: the gate names the procedure, not a permission", async () => {
    const viewer = { user: "human:oidc:bob", displayName: "Bob", roles: [{ role: "viewer", scope: null, via: "direct" }], permissions: [{ perm: "api.read", everywhere: true, scope: [] }], workspaces: [], groups: [] } as unknown as Me;
    const wrap = (n: ReactNode) => (
      <Toast>
        <AccessProvider value={{ me: viewer, admins: null, openMyAccess: () => undefined }}>{n}</AccessProvider>
      </Toast>
    );
    const { client, calls } = await loaded();
    render(wrap(<SamplesTab {...props(client, { kind: "api.samples", params: { endpoint: "POST /payments", name: "POST /payments" } })} />));
    await settle(8);
    const del = button("Delete");
    expect(del?.getAttribute("data-denied")).toBe("api.write");
    await click(del);
    await settle();
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(calls["delete"]).toEqual([]);
  });

  test("no samples yet says how to publish one", async () => {
    const { client } = await loaded({ samples: [] });
    render(<SamplesTab {...props(client, { kind: "api.samples", params: { endpoint: "POST /payments" } })} />);
    await settle(8);
    expect(document.querySelector("[data-testid=no-samples]")?.textContent).toContain("More actions menu");
  });

  test("Vietnamese and pseudo-language", async () => {
    const { client } = await loaded();
    await useLanguage("vi");
    render(<SamplesTab {...props(client, { kind: "api.samples", params: { endpoint: "POST /payments", name: "POST /payments" } })} />);
    await settle(8);
    expect(byText("Chép vào request của tôi")).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const { container } = render(<SamplesTab {...props(client, { kind: "api.samples", params: { endpoint: "POST /payments", name: "POST /payments" } })} />);
    await settle(8);
    expect(leftovers(container, [...DATA, "Alice", "Martin", "Carol", "Diaz", "POST", "payments", "dryRun", "Card", "payment", "D", "Secure", "Wallet", "AM", "PM", "Dec", "cardToken", "application", "Accept", "Secure.", "false", "query", "for", "that", "asks", "A", "card"])).toEqual([]);
  });
});

describe("a sample opened from its link", () => {
  test("read-only, with whose it is; Copy to my requests opens the copy", async () => {
    const { client, calls } = await loaded();
    opened.length = 0;
    render(<SampleTab {...props(client, { kind: "api.sample", params: { sample: "s1" } })} />);
    await settle(8);
    expect(document.querySelector("[data-testid=sample-banner]")?.textContent).toContain("Alice Martin's sample");
    await click(button("Copy to my requests"));
    await settle(6);
    expect(calls["copy"]).toEqual([{ connId: "c1", id: "s1" }]);
    expect(opened[0]).toMatchObject({ kind: "api.request", params: { request: "n1" } });
  });
});

describe("the secret detector's findings on a request", () => {
  const draft = { kind: "request", name: "x", params: [{ in: "query", name: "api_token", value: "tok", sendAnyway: false }, { in: "header", name: "X-Api-Key", value: "sk-1", sendAnyway: false }], headers: [{ name: "X-Trace", value: "ghp-1" }, { name: "Authorization", value: "Bearer abc" }], auth: { kind: "inherit" }, variables: { pw: "hunter2" }, after: [] } as never;

  test("a place is found in the draft; a header a sample leaves out never blocks a publish", () => {
    expect(whereOf(draft, "headers.0")).toMatchObject({ label: "header X-Trace", value: "ghp-1", name: "x_trace", leftOut: false });
    expect(whereOf(draft, "params.1")).toMatchObject({ leftOut: true });
    expect(whereOf(draft, "variables.pw")).toMatchObject({ name: "pw" });
    expect(whereOf(draft, "body.text")).toBeNull();
    expect(blocking(draft, [{ place: "headers.0", why: "keyPrefix" }, { place: "headers.1", why: "credential" }, { place: "params.1", why: "secretHeader" }, { place: "body.text", why: "random" }]).map((f) => f.place)).toEqual(["headers.0", "body.text"]);
    expect(variableName("X-Api-Key")).toBe("x_api_key");
    expect(variableName("9lives")).toBe("_lives");
  });

  test("Move to a secret variable keeps the value in my store and leaves {{name}} in the field", async () => {
    const { client, calls } = fakeClient();
    const moved = await moveToSecret(client as never, "c1", "staging", draft, "headers.0");
    expect(calls["secrets"]).toEqual([{ connId: "c1", field: "environments.staging.variables.x_trace", value: "ghp-1" }]);
    expect(moved.headers[0]).toEqual({ name: "X-Trace", value: "{{x_trace}}" });
  });
});

describe("Publish as sample", () => {
  function setup(findings: { place: string; why: string }[]) {
    const state = { findings, published: [] as unknown[], moved: [] as string[] };
    render(
      <PublishDialog
        open
        onOpenChange={() => undefined}
        draft={{ kind: "request", name: "Card payment", params: [], headers: [{ name: "X-Trace", value: "ghp-1" }], auth: { kind: "inherit" }, variables: {}, after: [] } as never}
        canMove
        onCheck={async () => state.findings as never}
        onMove={async (place) => (state.moved.push(place), (state.findings = []), [])}
        onPublish={async (input) => void state.published.push(input)}
      />,
    );
    return state;
  }
  const dialog = () => document.querySelector("[role=dialog]")!;

  test("with nothing found: name and description, what goes in and what is left out, then Publish", async () => {
    const state = setup([]);
    await settle(8);
    expect(dialog().textContent).toContain("What goes in");
    expect(dialog().textContent).toContain("Left out");
    await type(dialog().querySelector("textarea")!, "The smallest card payment");
    await click(button("Publish"));
    await settle();
    expect(state.published).toEqual([{ name: "Card payment", description: "The smallest card payment", kept: [] }]);
  });

  test("a finding refuses the publish until it is moved or kept on purpose", async () => {
    const state = setup([{ place: "headers.0", why: "keyPrefix" }]);
    await settle(8);
    expect(document.querySelector("[data-testid=publish-findings]")?.textContent).toContain("header X-Trace starts like a known key");
    expect((button("Publish") as HTMLButtonElement).disabled).toBe(true);
    await click(button("Mark as not a secret"));
    await settle();
    expect((button("Publish") as HTMLButtonElement).disabled).toBe(false);
    await click(button("Publish"));
    await settle();
    expect(state.published).toEqual([{ name: "Card payment", description: "", kept: ["headers.0"] }]);
  });

  test("moving a finding clears it", async () => {
    const state = setup([{ place: "headers.0", why: "keyPrefix" }]);
    await settle(8);
    await click(button("Move to a secret variable"));
    await settle();
    expect(state.moved).toEqual(["headers.0"]);
    expect(document.querySelector("[data-testid=publish-findings]")).toBeNull();
  });
});

describe("a request: Move to a secret variable, and Publish as sample", () => {
  async function open(findings: { place: string; why: string }[]) {
    const fake = await loaded();
    const api = fake.client.api as Record<string, unknown>;
    const saved: unknown[] = [];
    Object.assign(api.spec as object, { endpoint: async () => ({ version: 7, key: "POST /payments", method: "POST", path: "/payments", pathParameters: [], operation: {}, refs: {}, leftOut: [], external: [] }) });
    Object.assign(api.requests as object, {
      get: async () => ({ request: { ...REQUEST, headers: [{ name: "X-Trace", value: "ghp-1" }], body: null }, inherited: { auth: { kind: "inherit" }, headers: [], variables: {} }, fit }),
      save: async ({ request }: { request: Record<string, unknown> }) => (saved.push(request), { ...request, id: "x1", etag: "e2", createdAt: 1, updatedAt: 1, findings: saved.length === 1 ? findings : [] }),
    });
    const { RequestTab } = await import("@/tools/api/RequestTab");
    const { LeaveGuardContext } = await import("@/app/leave-guard");
    render(
      <LeaveGuardContext value={() => undefined}>
        <RequestTab {...(props(fake.client, { kind: "api.request", params: { request: "x1" } }) as unknown as Parameters<typeof RequestTab>[0])} />
      </LeaveGuardContext>,
    );
    await settle(10);
    return { ...fake, saved };
  }

  test("a saved request's finding can be moved: the value goes to my store and the field becomes {{name}}", async () => {
    const { calls, saved } = await open([{ place: "headers.0", why: "keyPrefix" }]);
    await type(document.querySelector("input[aria-label='Request name']") as HTMLInputElement, "Card payment 2");
    await click(button("Save"));
    await settle(6);
    expect(document.querySelector("[data-testid=secret-findings]")?.textContent).toContain("header X-Trace looks like a secret.");
    await click(button("Move to a secret variable"));
    await settle(8);
    expect(calls["secrets"]).toEqual([{ connId: "c1", field: "environments.staging.variables.x_trace", value: "ghp-1" }]);
    expect(saved.at(-1)).toMatchObject({ headers: [{ name: "X-Trace", value: "{{x_trace}}" }] });
    expect(document.querySelector("[data-testid=secret-findings]")).toBeNull();
  });

  test("Mark as not a secret dismisses the warning", async () => {
    await open([{ place: "headers.0", why: "keyPrefix" }]);
    await type(document.querySelector("input[aria-label='Request name']") as HTMLInputElement, "Card payment 2");
    await click(button("Save"));
    await settle(6);
    await click(button("Mark as not a secret"));
    expect(document.querySelector("[data-testid=secret-findings]")).toBeNull();
  });

  test("More actions offers Publish as sample, which saves first and opens the dialog", async () => {
    await open([]);
    await click(document.querySelector("button[aria-label='More actions']"));
    await settle();
    await click([...document.querySelectorAll("[role=menuitem]")].find((i) => i.textContent?.includes("Publish as sample")) ?? null);
    await settle(8);
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("Publish as sample");
  });
});
