// Connection sheets, batch 1 (TSK-305, guidelines §4.2 and §6): basics first, the rest in sections
// that open when they hold another value or a wrong one, Save always pressable and marking every
// wrong field on press, never while typing; NATS stressed with an 80-character name and in Vietnamese.
import { afterEach, describe, expect, test, vi } from "vitest";
import { useState } from "react";
import { ProfileSheet } from "@/app/dialogs/ProfileDialogs";
import { FormSection } from "@/app/form-parts";
import { Toast } from "@/components/ui/toast";
import type { ProfileRecord } from "@/profiles/record";
import { kafkaTool } from "@/tools/kafka";
import { natsTool } from "@/tools/nats";
import type { ToolModule } from "@/tools/types";
import { axeViolations, blur, byRole, byText, cleanup, click, render, settle, type as typeText, useLanguage } from "./support/render";

afterEach(cleanup);

const LONG = "orders-eu-west-1-production-replica-0123456789-abcdefghijklmnopqrstuvwxyz-0123";
const trigger = (title: string) => [...document.querySelectorAll<HTMLElement>("[data-slot=collapsible-trigger]")].find((b) => b.textContent?.startsWith(title)) ?? null;
const expanded = (title: string) => trigger(title)?.getAttribute("aria-expanded");
const field = (label: string) => {
  const l = [...document.querySelectorAll("label")].find((x) => x.textContent?.trim() === label);
  return (l ? document.getElementById(l.htmlFor) : null) as HTMLInputElement | null;
};
const save = () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent?.trim() === "Save" || b.textContent?.trim() === "Lưu")!;

async function sheet(tool: ToolModule, more: { base?: ProfileRecord; mode?: "add" | "edit" } = {}) {
  const onSave = vi.fn(async (_record: ProfileRecord) => undefined);
  render(
    <Toast>
      <ProfileSheet open onOpenChange={() => undefined} tool={tool} mode={more.mode ?? "add"} {...(more.base ? { base: more.base } : {})} takenNames={new Set(["taken"])} onSave={onSave} />
    </Toast>,
  );
  await settle(2);
  return onSave;
}

describe("FormSection", () => {
  function Harness({ changed: first }: { changed: boolean }) {
    const [changed, setChanged] = useState(first);
    const [invalid, setInvalid] = useState(false);
    return (
      <>
        <button onClick={() => setInvalid(true)}>mark</button>
        <button onClick={() => setChanged(false)}>reset</button>
        <FormSection title="Security" changed={changed} invalid={invalid} summary="TLS on">
          <input aria-label="inside" />
        </FormSection>
      </>
    );
  }

  test("closed on its defaults, with the title alone", async () => {
    render(<Harness changed={false} />);
    await settle(1);
    expect(expanded("Security")).toBe("false");
    expect(trigger("Security")?.textContent).toBe("Security");
    expect(byRole("textbox", "inside")).toBeNull();
  });

  test("open on a non-default value, the value in its header; it stays open when the value goes back", async () => {
    render(<Harness changed />);
    await settle(1);
    expect(expanded("Security")).toBe("true");
    expect(trigger("Security")?.textContent).toBe("Security · TLS on");
    await click(byRole("button", "reset"));
    expect(expanded("Security")).toBe("true");
    expect(trigger("Security")?.textContent).toBe("Security");
  });

  test("opens when one of its fields turns wrong", async () => {
    render(<Harness changed={false} />);
    await settle(1);
    await click(byRole("button", "mark"));
    expect(expanded("Security")).toBe("true");
    expect(byRole("textbox", "inside")).not.toBeNull();
  });
});

describe("the NATS sheet", () => {
  test("basics first, every section closed, no message on open", async () => {
    await sheet(natsTool);
    for (const label of ["Name", "Servers"]) expect(field(label), label).not.toBeNull();
    for (const title of ["Security", "JetStream", "Client and timeout", "Reached from", "Label colour"]) expect(expanded(title), title).toBe("false");
    expect(field("Inbox prefix")).toBeNull();
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    expect(save().disabled).toBe(false);
    expect(await axeViolations()).toEqual([]);
  });

  test("Save with an empty name marks it and moves focus to it", async () => {
    const onSave = await sheet(natsTool);
    await click(save());
    expect(byText("A name is required.")).not.toBeNull();
    expect(document.activeElement).toBe(field("Name"));
    expect(onSave).not.toHaveBeenCalled();
  });

  test("a wrong value is not marked while typing or on leaving before Save; Save opens its section and focuses it; fixing it clears on leaving", async () => {
    const onSave = await sheet(natsTool);
    await typeText(field("Name")!, "orders");
    await click(trigger("Client and timeout"));
    await typeText(field("Inbox prefix")!, "a b");
    expect(byText("No spaces, * or > in the inbox prefix.") ?? document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    await blur(field("Inbox prefix")!);
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    await click(trigger("Client and timeout"));
    expect(field("Inbox prefix")).toBeNull();
    await click(save());
    expect(expanded("Client and timeout")).toBe("true");
    expect(document.activeElement).toBe(field("Inbox prefix"));
    expect(document.querySelector("[data-slot=field][data-invalid]")).not.toBeNull();
    expect(onSave).not.toHaveBeenCalled();
    await typeText(field("Inbox prefix")!, "_APP");
    await blur(field("Inbox prefix")!);
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    expect(trigger("Client and timeout")?.textContent).toBe("Client and timeout · _APP");
    await click(save());
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  test("an 80-character name saves; an 80-character connection name opens its section and stays on one line in the header", async () => {
    const onSave = await sheet(natsTool);
    await typeText(field("Name")!, LONG);
    await click(save());
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ name: LONG });
    cleanup();
    const base: ProfileRecord = { id: "P1", tool: "nats", version: 2, name: LONG, createdAt: "", updatedAt: "", fields: { servers: ["nats://a:4222"], auth: "none", tls: { enabled: true }, connectionName: LONG }, secrets: {}, extras: {} };
    await sheet(natsTool, { base, mode: "edit" });
    expect(expanded("Security")).toBe("true");
    expect(trigger("Security")?.textContent).toBe("Security · TLS on");
    expect(expanded("Client and timeout")).toBe("true");
    const summary = trigger("Client and timeout")?.querySelector("[data-slot=form-section-summary]");
    expect(summary?.textContent).toBe(` · ${LONG}`);
    expect(summary?.className).toContain("truncate");
  });

  test("in Vietnamese: the sections, and an error after Save opening its section", async () => {
    await useLanguage("vi");
    const onSave = await sheet(natsTool);
    for (const title of ["Bảo mật", "JetStream", "Client và thời hạn"]) expect(expanded(title), title).toBe("false");
    await click(save());
    expect(byText("Cần có tên.")).not.toBeNull();
    await typeText(field("Tên")!, "đơn-hàng");
    await click(trigger("Client và thời hạn"));
    await typeText(field("Thời hạn request (ms)")!, "abc");
    await click(trigger("Client và thời hạn"));
    await click(save());
    expect(expanded("Client và thời hạn")).toBe("true");
    expect(document.activeElement).toBe(field("Thời hạn request (ms)"));
    expect(onSave).not.toHaveBeenCalled();
    expect(await axeViolations()).toEqual([]);
  });
});

describe("the Kafka sheet", () => {
  test("bootstrap servers and the security protocol first; TLS certificates only for SSL; the address map counts its mappings", async () => {
    await sheet(kafkaTool);
    expect(field("Bootstrap servers")).not.toBeNull();
    expect(byRole("radiogroup")).not.toBeNull();
    for (const title of ["Address map", "Client and timeout", "Reached from"]) expect(expanded(title), title).toBe("false");
    expect(trigger("TLS certificates")).toBeNull();
    await click(byRole("radio", "SSL"));
    expect(expanded("TLS certificates")).toBe("false");
    expect(await axeViolations()).toEqual([]);
    cleanup();
    const base: ProfileRecord = { id: "K1", tool: "kafka", version: 1, name: "k", createdAt: "", updatedAt: "", fields: { bootstrapServers: ["b:9092"], security: "PLAINTEXT", addressMap: { "a:9092": "127.0.0.1:19092", "b:9092": "127.0.0.1:29092" } }, secrets: {}, extras: {} };
    await sheet(kafkaTool, { base, mode: "edit" });
    expect(trigger("Address map")?.textContent).toBe("Address map · 2 mappings");
  });
});
