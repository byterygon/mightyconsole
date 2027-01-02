// The API client's profile and connection form (DOC-30 §3.2, §3.7, §3.14; mockup a-found,
// a-defs, a-nothing, a-plain, a-edit): what is valid, Test's answer shown in the form (the spec
// found and its servers proposed as environments, the definitions to pick from, what was tried),
// a plain HTTP API and its Unencrypted mark, and the edit that says how many people keep their own
// data before the save removes the secrets bound to what changed (OQ 51); the delete note (OQ 61).
// English and Vietnamese, axe.
import { act, useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { ApiTestOutput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { ConnectionForm } from "@/tools/api/ConnectionForm";
import { environmentId, envColor, profile } from "@/tools/api/profile";
import { axeViolations, byRole, byText, cleanup, click, render, settle, type, useLanguage, waitFor } from "./support/render";

afterEach(async () => {
  cleanup();
  await useLanguage("en");
});

function record(fields: Record<string, unknown>, patch: Partial<ProfileRecord> = {}): ProfileRecord {
  return { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "2026-12-12T10:00:00.000Z", updatedAt: "2026-12-12T10:00:00.000Z", fields, secrets: {}, extras: {}, ...patch };
}

const STAGING = { id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" };

const FOUND: ApiTestOutput = {
  spec: {
    url: "https://payments.example/v3/api-docs",
    via: "config",
    title: "Payments API",
    version: "2.4.0",
    openapi: "3.0.3",
    endpoints: 21,
    tags: 5,
    servers: [
      { url: "https://payments.dev.example/api", description: "dev" },
      { url: "https://payments.example/api", description: "production" },
    ],
    schemes: [{ name: "bearerAuth", kind: "http bearer" }],
  },
  definitions: [],
  tried: [],
  fetches: 3,
  elapsedMs: 640,
  environments: [],
};

function Harness({ initial, tested, client, profileId, onChange = () => undefined }: { initial: Record<string, unknown>; tested?: unknown; client?: unknown; profileId?: string; onChange?(fields: Record<string, unknown>): void }) {
  const [fields, setFields] = useState(initial);
  const [secrets, setSecrets] = useState<Record<string, unknown>>({});
  return (
    <form aria-label="API">
      <ConnectionForm
        fields={fields}
        secrets={secrets}
        storedSecrets={new Set()}
        errors={profile.validate(record(fields, { secrets }))}
        {...(tested ? { tested } : {})}
        {...(client ? { client: client as never } : {})}
        {...(profileId ? { profileId } : {})}
        onFields={(patch) =>
          setFields((f) => {
            const next = { ...f, ...patch };
            onChange(next);
            return next;
          })
        }
        onSecrets={(patch) => setSecrets((s) => ({ ...s, ...patch }))}
      />
    </form>
  );
}

describe("profile", () => {
  test("an API needs an environment with an http(s) base URL, without ? or #; an empty link is plain HTTP", () => {
    // The server refuses an empty link: an API whose link is never touched has no spec.
    expect(profile.defaults().fields["spec"]).toBeNull();
    expect(Object.keys(profile.validate(record({ spec: null, environments: [] })))).toEqual(["environments"]);
    expect(profile.validate(record({ spec: null, environments: [STAGING] }))).toEqual({});
    // Test comes before the environments: it proposes them from the spec's servers.
    expect(profile.validate(record({ spec: { link: "https://a.example/docs", credential: "none" }, environments: [] }), "test")).toEqual({});
    const bad = profile.validate(record({ spec: { link: "ftp://x", credential: "none" }, environments: [{ ...STAGING, baseUrl: "https://a.example/?x=1" }, { id: "b", name: "staging", baseUrl: "nope" }] }));
    expect(Object.keys(bad).sort()).toEqual(["environments.0.baseUrl", "environments.1.baseUrl", "environments.1.name", "spec.link"]);
    expect(Object.keys(profile.validate(record({ spec: { link: "https://a.example/docs", credential: "header", headerName: "bad name" }, environments: [STAGING] })))).toEqual(["spec.headerName"]);
  });

  test("environment ids come from names, once in the API; production is red unless coloured", () => {
    expect(environmentId("Production EU", [])).toBe("production-eu");
    expect(environmentId("dev", ["dev"])).toBe("dev-2");
    expect(envColor({ name: "prod-eu" })).toBe("red");
    expect(envColor({ name: "prod-eu", color: "amber" })).toBe("amber");
    expect(envColor({ name: "dev" })).toBe("green");
  });

  test("the GraphQL and gRPC addresses of an environment, and the schema's credential", () => {
    const wrong = (patch: Record<string, unknown>, fields: Record<string, unknown> = {}) => Object.keys(profile.validate(record({ spec: null, environments: [{ ...STAGING, ...patch }], ...fields })));
    expect(wrong({ graphqlUrl: "https://a.example/graphql", subscriptionUrl: "wss://live.a.example/graphql", grpcUrl: "http://a.example:9090" })).toEqual([]);
    expect(wrong({ graphqlUrl: "", subscriptionUrl: " ", grpcUrl: "" })).toEqual([]);
    for (const url of ["wss://a.example/graphql", "a.example", "https://a.example/graphql?x=1", "https://a.example/#x"]) expect(wrong({ graphqlUrl: url }), url).toEqual(["environments.0.graphqlUrl"]);
    for (const url of ["ftp://a.example", "wss://a.example/?token=1"]) expect(wrong({ subscriptionUrl: url }), url).toEqual(["environments.0.subscriptionUrl"]);
    for (const url of ["wss://a.example", "https://a.example/shop", "https://a.example/?x"]) expect(wrong({ grpcUrl: url }), url).toEqual(["environments.0.grpcUrl"]);
    for (const name of ["graphqlUrl", "subscriptionUrl", "grpcUrl"]) for (const login of ["user:pw@", "user@", ":pw@"]) expect(wrong({ [name]: `https://${login}a.example` }), `${name} ${login}`).toEqual([`environments.0.${name}`]);
    expect(wrong({ graphqlUrl: "https://a.example/users/@me" })).toEqual([]);
    expect(wrong({}, { schema: { credential: "basic" } })).toEqual(["schema.username"]);
    for (const headerName of ["", "bad name", "grpc-timeout", "X-Trace-Bin"]) expect(wrong({}, { schema: { credential: "header", headerName } }), headerName).toEqual(["schema.headerName"]);
    expect(wrong({}, { schema: { credential: "header", headerName: "X-Docs-Token" } })).toEqual([]);
  });

  test("an http:// base URL carries the Unencrypted badge", () => {
    expect(apiTool.profileBadges?.(record({ environments: [{ ...STAGING, baseUrl: "http://billing.corp.example:8080" }] }))).toEqual([expect.objectContaining({ label: "Unencrypted", tone: "warning" })]);
    expect(apiTool.profileBadges?.(record({ environments: [STAGING] }))).toEqual([]);
  });
});

describe("the form", () => {
  test("Test found the spec: what it found, its servers proposed as environments, its schemes for the API's credentials", async () => {
    let fields: Record<string, unknown> = {};
    render(<Harness initial={{ spec: { link: "https://payments.example/swagger-ui/index.html", credential: "none" }, environments: [] }} tested={FOUND} onChange={(f) => (fields = f)} />);
    await settle();
    expect(byText("Found the spec behind the page")).not.toBeNull();
    expect(byText(/Through the page's swagger-config, 3 fetches, 640 ms/)).not.toBeNull();
    expect(byText("21 in 5 tags")).not.toBeNull();
    expect(fields["environments"]).toEqual([
      { id: "dev", name: "dev", baseUrl: "https://payments.dev.example/api" },
      { id: "production", name: "production", baseUrl: "https://payments.example/api" },
    ]);
    expect(byText("bearerAuth")).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("several definitions: one is picked, and the sync follows it by name", async () => {
    let fields: Record<string, unknown> = {};
    const tested = { ...FOUND, spec: undefined, definitions: [{ name: "payments-public", url: "/v3/api-docs/payments-public" }, { name: "actuator", url: "/v3/api-docs/actuator" }] };
    render(<Harness initial={{ spec: { link: "https://payments.example/swagger-ui.html", credential: "none" }, environments: [STAGING] }} tested={tested} onChange={(f) => (fields = f)} />);
    await settle();
    expect(byText("This page lists 2 definitions")).not.toBeNull();
    await click(byRole("radio", /payments-public/));
    expect((fields["spec"] as Record<string, unknown>)["definition"]).toBe("payments-public");
    expect(byText(/Test again/)).not.toBeNull();
  });

  test("nothing found: what was tried, and the API can be added without a spec", async () => {
    let fields: Record<string, unknown> = {};
    const tested = { ...FOUND, spec: undefined, fetches: 2, elapsedMs: 2100, tried: [{ url: "https://billing.corp.example/docs", reason: "nothingNamed" as const }, { url: "https://billing.corp.example/openapi.json", reason: "status" as const, status: 404 }] };
    render(<Harness initial={{ spec: { link: "https://billing.corp.example/docs", credential: "none" }, environments: [STAGING] }} tested={tested} onChange={(f) => (fields = f)} />);
    await settle();
    expect(byText("No spec found behind this page")).not.toBeNull();
    expect(byText(/Tried 2 addresses in 2\.1 s/)).not.toBeNull();
    expect(byText("404")).not.toBeNull();
    expect(byText("HTML, no spec named in the page or its scripts")).not.toBeNull();
    await click(byRole("button", "Add as plain HTTP"));
    expect(fields["spec"]).toBeNull();
  });

  test("a plain HTTP API on http:// says Unencrypted; the link's credential shows only with a link", async () => {
    render(<Harness initial={{ spec: null, environments: [{ id: "default", name: "default", baseUrl: "http://billing.corp.example:8080" }] }} />);
    await settle();
    // What an empty link means is behind the link's info icon (TSK-305).
    expect(byRole("button", "About Swagger UI or spec link")).not.toBeNull();
    expect(byRole("group", "The link's credential")).toBeNull();
    expect(byText(/sends requests, and any credential, in clear text/)).not.toBeNull();
    await type(byRole("textbox", "Swagger UI or spec link") as HTMLInputElement, "https://billing.corp.example/docs");
    expect(byRole("group", "The link's credential")).not.toBeNull();
  });

  test("editing a base URL says how many people keep their own data before the save", async () => {
    const asked: unknown[] = [];
    const client = { api: { people: async (input: unknown) => (asked.push(input), { people: 4 }) } };
    render(<Harness initial={{ spec: null, environments: [STAGING] }} client={client} profileId="01API" />);
    await settle();
    expect(byText(/Saving removes the secrets/)).toBeNull();
    expect(asked).toEqual([]);
    await type(byRole("textbox", "Base URL of staging") as HTMLInputElement, "https://payments-v2.staging.example/api");
    await waitFor(() => byText(/4 people keep their own data on this API/) !== null, "the count");
    expect(asked).toEqual([{ profileId: "01API" }]);
    expect(await axeViolations()).toEqual([]);
  });

  test("the other addresses: kept in the environment, the schema's credential shows with one, a change is a target change", async () => {
    let fields: Record<string, unknown> = {};
    const client = { api: { people: async () => ({ people: 4 }) } };
    render(<Harness initial={{ spec: null, environments: [{ ...STAGING, subscriptionUrl: "wss://live.a.example/graphql" }] }} client={client} profileId="01API" onChange={(f) => (fields = f)} />);
    await settle();
    expect(byRole("group", "The schema's credential")).toBeNull();
    expect((byRole("textbox", "Subscriptions") as HTMLInputElement).value).toBe("wss://live.a.example/graphql");
    await type(byRole("textbox", "Queries and mutations") as HTMLInputElement, "https://a.example/graphql");
    expect(fields["environments"]).toEqual([{ ...STAGING, graphqlUrl: "https://a.example/graphql", subscriptionUrl: "wss://live.a.example/graphql" }]);
    await waitFor(() => byText(/4 people keep their own data on this API/) !== null, "the count");
    expect(byRole("group", "The schema's credential")).not.toBeNull();
    await click([...document.querySelectorAll('[aria-label="The schema\'s credential"] button')].at(-1)!);
    await type(byRole("textbox", "Header name") as HTMLInputElement, "X-Docs-Token");
    expect(fields["schema"]).toEqual({ credential: "header", headerName: "X-Docs-Token" });
    expect(await axeViolations()).toEqual([]);
  });

  test("not an editor: the rule without a number", async () => {
    const client = { api: { people: async () => Promise.reject(new Error("forbidden")) } };
    render(<Harness initial={{ spec: null, environments: [STAGING] }} client={client} profileId="01API" />);
    await type(byRole("textbox", "Base URL of staging") as HTMLInputElement, "https://other.example/api");
    await waitFor(() => byText(/A secret is bound to where it is sent/) !== null, "the rule");
  });
});

describe("the delete note", () => {
  test("an editor sees how many people keep data; anyone else the rule", async () => {
    const editor = { api: { people: async () => ({ people: 1 }) } } as never;
    expect(await apiTool.deleteNote?.(editor, record({}))).toMatch(/^1 person keeps their own requests/);
    const other = { api: { people: async () => Promise.reject(new Error("forbidden")) } } as never;
    expect(await apiTool.deleteNote?.(other, record({}))).toMatch(/^Every person's own requests/);
  });
});

describe("Vietnamese", () => {
  test("Test's answer and the environments in Vietnamese; spec and endpoint stay English (glossary)", async () => {
    await useLanguage("vi");
    render(<Harness initial={{ spec: { link: "https://payments.example/swagger-ui/index.html", credential: "none" }, environments: [] }} tested={FOUND} />);
    await settle();
    expect(byText("Đã tìm thấy spec sau trang")).not.toBeNull();
    expect(byText("21 trong 5 tag")).not.toBeNull();
    expect(byRole("textbox", "URL gốc của dev")).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test("pseudo: every word of the form is translated", async () => {
    await useLanguage("pseudo");
    render(<Harness initial={{ spec: { link: "https://payments.example/docs", credential: "basic", username: "u" }, environments: [{ ...STAGING, graphqlUrl: "https://a.example/graphql" }] }} tested={FOUND} />);
    await settle();
    expect(byText("Found the spec behind the page")).toBeNull();
    expect(byText("The link's credential")).toBeNull();
    expect(byText("The schema's credential")).toBeNull();
    expect(byText("Queries and mutations")).toBeNull();
  });
});

describe("the API's page", () => {
  const index = { version: 7, title: "Payments API", infoVersion: "2.4.0", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 21 };
  function fakeClient(over: { current?: number; failed?: boolean; syncRefused?: boolean } = {}) {
    const chosen: unknown[] = [];
    const syncs: unknown[] = [];
    const versions = { ...(over.current !== undefined ? { current: over.current } : {}), resolvedUrl: "https://payments.example/v3/api-docs", versions: over.current !== undefined ? [{ version: 7, fetchedAt: Date.now() - 240_000, fetchedBy: "human:oidc:carol", title: "Payments API", infoVersion: "2.4.0", endpoints: 21 }] : [], ...(over.failed ? { lastAttempt: { at: Date.now() - 180_000, by: "human:oidc:carol", outcome: "failed", error: "payments.staging.example answered 503" } } : {}) };
    const client = {
      api: {
        spec: { versions: async () => versions, index: async () => index, sync: async (input: unknown) => {
          syncs.push(input);
          if (over.syncRefused) throw new Error("timed out");
          return { outcome: "unchanged", at: Date.now() };
        },
      },
        requests: { list: async () => ({ items: [] }) },
        prefs: { get: async () => ({ environmentChosen: false, variables: {}, favourites: [], recent: [] }), set: async (input: { activeEnvironment?: string }) => (input.activeEnvironment !== undefined && chosen.push(input.activeEnvironment), { activeEnvironment: input.activeEnvironment, environmentChosen: true, variables: {}, favourites: [], recent: [] }) },
      },
    };
    return { client, chosen, syncs };
  }
  async function page(connId: string, client: unknown) {
    const { ApiPage } = await import("@/tools/api/ApiPage");
    const { apiTreeData } = await import("@/tools/api/state");
    const p = record({ spec: { link: "https://payments.example/swagger-ui/index.html", credential: "none" }, environments: [STAGING, { id: "prod", name: "production", baseUrl: "https://payments.example/api", protected: true }] });
    apiTreeData.load({ profile: p, connId, client: client as never });
    render(<ApiPage {...({ profile: p, connId, client, tab: { kind: "api.overview", params: {} }, note: (e: unknown) => ({ title: String(e) }) } as unknown as Parameters<typeof ApiPage>[0])} />);
    await settle(8);
  }

  test("the stored copy and the API's name; the environment is chosen in a request, not here", async () => {
    const { client } = fakeClient({ current: 7 });
    await page("c1", client);
    expect(byText("Payments API 2.4.0")).not.toBeNull();
    expect(byTestId("spec-copy")?.textContent).toMatch(/^Spec v7 · /);
    expect(document.querySelector("[role=radio]")).toBeNull();
    expect([...document.querySelectorAll("[role=tab]")].map((x) => x.textContent)).toEqual(["Docs", "Changes", "Drift report", "Samples", "Runs", "History", "Scripts", "Trash"]);
    expect(await axeViolations()).toEqual([]);
  });

  test("opened before the connection is up, the page keeps its hooks when it is", async () => {
    // A link opens the page while the profile still connects: connId goes from null to a value.
    const { ApiPage } = await import("@/tools/api/ApiPage");
    const { apiTreeData } = await import("@/tools/api/state");
    const { client } = fakeClient({ current: 7 });
    const p = record({ spec: { link: "https://payments.example/swagger-ui/index.html", credential: "none" }, environments: [STAGING] });
    const props = (connId: string | null) => ({ profile: p, connId, client, tab: { kind: "api.overview", params: {} }, note: (e: unknown) => ({ title: String(e) }) }) as unknown as Parameters<typeof ApiPage>[0];
    let connect: (id: string) => void = () => undefined;
    function Late() {
      const [id, setId] = useState<string | null>(null);
      connect = setId;
      return <ApiPage {...props(id)} />;
    }
    render(<Late />);
    await settle(2);
    apiTreeData.load({ profile: p, connId: "c9", client: client as never });
    act(() => connect("c9"));
    await settle(8);
    expect(byTestId("spec-copy")?.textContent).toMatch(/^Spec v7 · /);
  });

  test("a failed sync keeps the old copy; no copy yet says the first sync", async () => {
    await page("c2", fakeClient({ current: 7, failed: true }).client);
    expect(byTestId("sync-failed")?.textContent).toMatch(/payments\.staging\.example answered 503\. The copy v7 is kept and used\./);
    cleanup();
    const none = fakeClient();
    await page("c3", none.client);
    expect(byTestId("first-sync")).not.toBeNull();
    // The connect's first sync is waited for once, so the page reads the copy when it lands.
    expect(none.syncs).toEqual([{ connId: "c3", force: null }]);
    cleanup();
    // A first sync that throws keeps the page; it does not turn into the error state.
    const refused = fakeClient({ syncRefused: true });
    await page("c4", refused.client);
    expect(refused.syncs).toHaveLength(1);
    expect(byTestId("first-sync")).not.toBeNull();
  });
});

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("extra schemes (OQ 66)", () => {
  test("names are letters, digits, - and _, once; AWS needs its region and service, OAuth 2 a token URL and client id", () => {
    const keys = (extraSchemes: unknown[]) => Object.keys(profile.validate(record({ spec: null, environments: [STAGING], extraSchemes }))).sort();
    expect(keys([{ type: "jwtBearer", name: "signed", algorithm: "HS256" }])).toEqual([]);
    expect(keys([{ type: "digest", name: "a.b" }, { type: "digest", name: "x" }, { type: "digest", name: "x" }])).toEqual(["extraSchemes.0.name", "extraSchemes.2.name"]);
    expect(keys([{ type: "awsSigV4", name: "aws", region: "", service: " " }])).toEqual(["extraSchemes.0.region", "extraSchemes.0.service"]);
    expect(keys([{ type: "oauth2ClientCredentials", name: "cc", tokenUrl: "nope", clientId: "", scopes: [], clientAuth: "basic" }])).toEqual(["extraSchemes.0.clientId", "extraSchemes.0.tokenUrl"]);
  });

  test("added, its type changed, its settings set; its parts are the API's credentials per environment", async () => {
    let fields: Record<string, unknown> = {};
    render(<Harness initial={{ spec: null, environments: [STAGING] }} onChange={(f) => (fields = f)} />);
    await settle();
    await click(byRole("button", "Add an auth type"));
    expect(fields["extraSchemes"]).toEqual([{ type: "jwtBearer", name: "scheme1", algorithm: "HS256" }]);
    await type(byRole("textbox", "Issuer (iss)") as HTMLInputElement, "mightyconsole");
    expect(fields["extraSchemes"]).toEqual([{ type: "jwtBearer", name: "scheme1", algorithm: "HS256", issuer: "mightyconsole" }]);
    // An optional setting emptied goes: the server refuses an empty one.
    await type(byRole("textbox", "Issuer (iss)") as HTMLInputElement, "");
    expect(fields["extraSchemes"]).toEqual([{ type: "jwtBearer", name: "scheme1", algorithm: "HS256" }]);
    // Its one part (the key) per environment, in the credentials.
    expect(document.querySelectorAll("[data-credential=scheme1] textarea")).toHaveLength(1);
    await type(byRole("textbox", "Name") as HTMLInputElement, "bad name");
    expect(byText("Letters, digits, - and _ only")).not.toBeNull();
    await click(byRole("button", "Remove bad name"));
    expect(fields["extraSchemes"]).toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a change of an extra scheme's settings is a target change: the people note shows", async () => {
    const client = { api: { people: async () => ({ people: 2 }) } };
    render(<Harness initial={{ spec: null, environments: [STAGING], extraSchemes: [{ type: "awsSigV4", name: "aws", region: "eu-west-1", service: "s3" }] }} client={client} profileId="01API" />);
    await settle();
    expect(document.querySelector("[data-testid=people-affected]")).toBeNull();
    await type(byRole("textbox", "Region") as HTMLInputElement, "us-east-1");
    await waitFor(() => byText(/2 people keep their own data on this API/) !== null, "the count");
  });
});

