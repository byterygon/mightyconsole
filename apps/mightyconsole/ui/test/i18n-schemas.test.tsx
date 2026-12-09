// The schema library in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-179): the Schemas
// tab filled and empty, the schema, mapping and registry sheets, the codec menu and "Decode as…".
// Each passes axe in vi and has no text outside a message.
import { afterEach, describe, expect, test } from "vitest";
import type { ReactNode } from "react";
import { Toast } from "@/components/ui/toast";
import type { MightyClient } from "@/app/client";
import type { LocalSchema, SchemaMapping, SchemasStatusOutput } from "@/gen/api";
import type { MessageRow } from "@/messaging/arrow";
import { CodecMenu } from "@/messaging/schemas/CodecMenu";
import { DecodeAsPanel } from "@/messaging/schemas/DecodeAs";
import { MappingSheet } from "@/messaging/schemas/MappingSheet";
import { RegistrySheet } from "@/messaging/schemas/RegistrySheet";
import { SchemasLibrary } from "@/messaging/schemas/SchemasLibrary";
import { SchemaSheet } from "@/messaging/schemas/SchemaSheet";
import type { ProfileRecord } from "@/profiles/record";
import type { TabProps } from "@/tools/types";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);

const ORDERS: LocalSchema = { id: "s1", name: "orders", type: "protobuf", files: [{ path: "order.proto", text: "syntax" }, { path: "money.proto", text: "" }] };
const AUDIT: LocalSchema = { id: "s2", name: "audit", type: "avro", files: [{ path: "audit.avsc", text: "{}" }] };
const MAPPINGS: SchemaMapping[] = [
  { id: "m1", target: { kind: "subject", pattern: "orders.>" }, part: "value", codec: "protobuf", schemaId: "s1" },
  { id: "m2", target: { kind: "stream", name: "PAYMENTS" }, part: "key", codec: "avro", wireFormat: "confluent" },
];
const profile = (extras: Record<string, unknown>, fields: Record<string, unknown> = {}): ProfileRecord => ({ id: "P", tool: "nats", version: 1, name: "lab", createdAt: "", updatedAt: "", fields, secrets: {}, extras });
const REGISTRY = { url: "https://r:8081", auth: "basic", username: "mc", tls: {}, wireFormatSubjects: ["orders.>"] };

const status: SchemasStatusOutput = { schemas: [{ id: "s1", messageTypes: ["v1.Order", "v1.Refund"] }], issues: [{ schemaId: "s2", message: "bad" }], mappings: [{ id: "m1", count: { decoded: 18204, failed: 2 } }] };
const client = {
  messaging: {
    schemas: { status: async () => status, inspect: async () => ({ type: "protobuf", messageTypes: ["v1.Order"], allMessageTypes: ["v1.Order"], jsonSchema: {}, example: "", text: "", errors: [] }) },
    registry: { test: async () => ({ url: "r", subjects: 1204, mode: "READWRITE", compatibility: "BACKWARD" }), subjects: async () => [], versions: async () => [1] },
  },
} as unknown as MightyClient;

/** Words that are data: names, paths, addresses, the server's own text and the fixtures' values. */
const FIXTURE = [
  "orders", "order.proto", "money.proto", "audit", "audit.avsc", "bad", "v1.Order", "v1.Refund", "PAYMENTS", "r", "https", "mc", "READWRITE", "BACKWARD", "schema.proto", "proto", "syntax",
  "BEGIN", "CERTIFICATE-----", "nope", "boom", "legacy", "a",
  // The registry sheet's example values (placeholders).
  "registry.internal", "payments.",
];

const check = async (lang: "vi" | "pseudo", ui: ReactNode, drive: () => Promise<void> = async () => {}) => {
  await useLanguage(lang);
  render(<Toast>{ui}</Toast>);
  await settle(3);
  await drive();
  await settle(3);
  if (lang === "vi") {
    expect(document.documentElement.lang).toBe("vi");
    expect(await axeViolations()).toEqual([]);
  } else {
    expect(leftovers(document.body, [...DATA, ...NOT_YET, ...FIXTURE])).toEqual([]);
  }
};

const text = () => document.body.textContent ?? "";
const button = (match: (b: HTMLButtonElement) => boolean) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(match)!;
const submit = () => button((b) => b.type === "submit");
const noop = async () => {};

const library = (record: ProfileRecord) => (
  <SchemasLibrary place={{ tab: { params: {} } as TabProps["tab"] }} profile={record} connId="c" client={client} updateProfile={noop} useTabActions={() => {}} targets={["subject", "stream", "kvBucket"]} parts test={async () => ({ source: "", rows: [], decoded: 0, failed: 0, issues: [] })} wireFormatSubjects />
);

describe.each(["vi", "pseudo"] as const)("the schema library (%s)", (lang) => {
  test("the tab with schemas, mappings and a registry", async () => {
    await check(lang, library(profile({ schemas: [ORDERS, AUDIT], mappings: MAPPINGS }, { schemaRegistry: REGISTRY })), () => waitFor(() => text().includes("18"), "the counts"));
    if (lang === "vi") expect(text()).toContain("18.204 · 2 lỗi");
  });

  test("the empty tab", async () => {
    await check(lang, library(profile({})));
  });

  test("the schema sheet: required fields, then a pasted file", async () => {
    await check(lang, <SchemaSheet open onOpenChange={() => {}} kind="protobuf" others={[]} newId="s9" client={client} profileName="lab" onSave={noop} />, async () => {
      await click(submit());
      // "Paste a file", the first button of the file list.
      await click(document.querySelector("#schema-form .w-panel-xs button"));
    });
    if (lang === "vi") expect(text()).toContain("Cần có tên.");
  });

  test.each(["descriptor", "avro", "jsonschema"] as const)("the %s sheet", async (kind) => {
    await check(lang, <SchemaSheet open onOpenChange={() => {}} kind={kind} others={[]} newId="s9" client={client} profileName="lab" onSave={noop} />, () => click(submit()));
  });

  test("the mapping sheet: a new subject mapping with its errors, and a test that failed", async () => {
    await check(
      lang,
      <MappingSheet open onOpenChange={() => {}} mapping={{ id: "m9", target: { kind: "subject", pattern: "" }, part: "value", codec: "avro" }} isNew schemas={[]} targets={["subject"]} parts client={client} connId="c" hasRegistry profileName="lab" test={null} onSave={noop} />,
      () => click(submit()),
    );
    if (lang === "vi") expect(text()).toContain("Cần có mẫu subject.");
  });

  test("the mapping sheet's test results", async () => {
    const rows = ["a", "orders", "legacy", "audit"].map((subject) => ({ subject, codec: "hex" as const, text: "boom", error: "nope" }));
    await check(
      lang,
      <MappingSheet open onOpenChange={() => {}} mapping={MAPPINGS[0]!} isNew={false} schemas={[ORDERS]} targets={["subject"]} parts={false} client={client} connId="c" hasRegistry={false} profileName="lab" test={async () => ({ source: "", rows, decoded: 0, failed: 4, issues: [] })} onSave={noop} />,
      async () => {
        await click(button((b) => b.closest("section") !== null));
        await waitFor(() => document.querySelector("[data-failed]") !== null, "the rows");
      },
    );
  });

  test("the registry sheet, answered", async () => {
    await check(
      lang,
      <RegistrySheet open onOpenChange={() => {}} profile={profile({}, { schemaRegistry: { ...REGISTRY, auth: "none", url: "http://r:8081" } })} client={{ messaging: client.messaging } as MightyClient} wireFormatSubjects onSave={noop} />,
      async () => {
        const footer = () => [...document.querySelectorAll<HTMLButtonElement>('[data-slot="sheet-footer"] button')];
        // Remove, Cancel, Test, Save.
        await click(footer()[2]!);
        await waitFor(() => text().includes("READWRITE"), "the answer");
      },
    );
    if (lang === "vi") expect(text()).toContain("1.204 subject");
  });

  test("the codec menu, open", async () => {
    await check(lang, <CodecMenu label="lab" value={{ codec: "auto" }} onChange={() => {}} schemas={[{ id: "s1", name: "orders", type: "protobuf", messageTypes: ["v1.Order"] }]} onManage={() => {}} />, () => click(document.querySelector("button")));
  });

  test("Decode as…", async () => {
    const decodeAs = { choices: [], placeOf: () => ({ target: { kind: "subject" as const, pattern: "a" }, where: { kind: "subject" as const, subject: "a" }, label: "a" }), preview: async () => ({ codec: "hex" as const }), keep: noop };
    await check(lang, <DecodeAsPanel message={{ payloadRaw: new Uint8Array() } as MessageRow} decodeAs={decodeAs} />);
  });
});
