// Using a value of a response (DOC-30 §3.17.3; mockup s-use): a JSON Pointer as a jq path, a name
// proposed from the key, and Use as variable keeping the value as mine for the environment.
import { afterEach, describe, expect, test } from "vitest";
import type { ProfileRecord } from "@/profiles/record";
import { Toolbar } from "@/components/ui/toolbar";
import { UseValue, jqPath, proposedName } from "@/tools/api/UseValue";
import { apiTreeData, release } from "@/tools/api/state";
import { byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://x/docs" }, environments: [{ id: "staging", name: "staging", baseUrl: "https://s" }] }, secrets: {}, extras: {} };

test("a pointer as a jq path, and the name a key suggests", () => {
  expect(jqPath("")).toBe(".");
  expect(jqPath("/id")).toBe(".id");
  expect(jqPath("/items/0/user-id")).toBe('.items[0]["user-id"]');
  expect(proposedName("/id")).toBe("id");
  expect(proposedName("/items/0/user-id")).toBe("user_id");
  expect(proposedName("/items/0")).toBe("items");
  expect(proposedName("")).toBe("value");
});

describe("Use as variable", () => {
  test("names the value, keeps it as mine for the response's environment, and leaves the others alone", async () => {
    const sets: unknown[] = [];
    const client = {
      api: {
        spec: { versions: async () => ({ current: 1, versions: [{ version: 1, fetchedAt: 1, fetchedBy: "x", title: "T", infoVersion: "1", endpoints: 0 }] }), index: async () => ({ version: 1, title: "T", infoVersion: "1", openapi: "3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }), changes: async () => ({}) },
        prefs: { get: async () => ({ environmentChosen: true, variables: { staging: { a: "1" }, "*": { b: "2" } }, favourites: [], recent: [], historyBodies: false }), set: async (i: { variables?: unknown }) => (i.variables !== undefined && sets.push(i.variables), { environmentChosen: true, variables: i.variables ?? {}, favourites: [], recent: [], historyBodies: false }) },
        requests: { list: async () => ({ items: [] }) },
        samples: { list: async () => ({ samples: [] }) },
      },
    };
    apiTreeData.load({ profile: p, connId: "c1", client: client as never });
    await settle(8);
    render(
      <Toolbar aria-label="t">
        <UseValue active={{ pointer: "/id", value: "pay_8Kd2mQ" }} client={client as never} connId="c1" env="staging" />
      </Toolbar>,
    );
    await settle();
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Use value")) ?? null);
    await settle();
    expect(byText(".id = pay_8Kd2mQ")).not.toBeNull();
    await click([...document.querySelectorAll("[role=menuitem]")].find((i) => i.textContent === "Use as variable") ?? null);
    await settle();
    expect((document.querySelector("[role=dialog] input") as HTMLInputElement).value).toBe("id");
    await type(document.querySelector("[role=dialog] input") as HTMLInputElement, "paymentId");
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Set") ?? null);
    await settle(6);
    expect(sets).toEqual([{ staging: { a: "1", paymentId: "pay_8Kd2mQ" }, "*": { b: "2" } }]);
    expect(document.querySelector("[data-testid=variable-set]")?.textContent).toBe("paymentId is set for staging");
  });

  test("an object is copied, not made a variable", async () => {
    render(
      <Toolbar aria-label="t">
        <UseValue active={{ pointer: "/_links", value: { self: "/x" } }} client={{} as never} connId="c1" env="staging" />
      </Toolbar>,
    );
    await settle();
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Use value")) ?? null);
    await settle();
    expect(document.querySelector("[role=menuitem][aria-disabled=true], [role=menuitem][data-disabled]")?.textContent).toBe("Use as variable");
  });
});
