// Connection sheets (TSK-305, guidelines §4.2 and §6): basics first, the rest in sections that open
// when they hold another value or a wrong one, Save always pressable and marking every wrong field
// on press; a value wrong as a whole is never marked while typing, a character or number no typing
// fixes is marked at once. All eight tools, Reached from in the SSH host and proxy forms; NATS
// stressed with an 80-character name and in Vietnamese.
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, useRef, useState } from "react";
import { ProfileSheet } from "@/app/dialogs/ProfileDialogs";
import { FormSection, useFocusFirstInvalid } from "@/app/form-parts";
import { Toast } from "@/components/ui/toast";
import type { ProfileRecord } from "@/profiles/record";
import { ServicesContext } from "@/app/client";
import { ProxyForm } from "@/app/network/ProxyForm";
import { ReachedFrom } from "@/app/network/ReachedFrom";
import { changesWay, draftOfLine, lineInput } from "@/profiles/tree";
import { HostEditor } from "@/app/ssh-hosts/HostEditor";
import { apiTool } from "@/tools/api";
import { dockerTool } from "@/tools/docker";
import { echoTool } from "@/tools/echo";
import { k8sTool } from "@/tools/k8s";
import { kafkaTool } from "@/tools/kafka";
import { langgraphTool } from "@/tools/langgraph";
import { natsTool } from "@/tools/nats";
import { temporalTool } from "@/tools/temporal";
import { createFakeServices } from "./support/fake-services";
import type { ToolModule } from "@/tools/types";
import { axeViolations, blur, byRole, byText, cleanup, click, render, settle, type as typeText, useLanguage } from "./support/render";

afterEach(cleanup);

const LONG = "orders-eu-west-1-production-replica-0123456789-abcdefghijklmnopqrstuvwxyz-0123";
const trigger = (title: string) => [...document.querySelectorAll<HTMLElement>("[data-slot=collapsible-trigger]")].find((b) => b.textContent?.startsWith(title)) ?? null;
// A closed section keeps its panel mounted but hidden (a stored secret keeps its own field).
const shown = (el: Element | null) => el !== null && el.closest("[hidden]") === null;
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

describe("useFocusFirstInvalid", () => {
  // jsdom focuses what a browser would not and has no focus fixup, so the tests play the browser's part.
  function Harness() {
    const form = useRef<HTMLFormElement>(null);
    const [marked, setMarked] = useState(0);
    useFocusFirstInvalid(form, marked);
    return (
      <div role="dialog" aria-label="popup" tabIndex={-1}>
        <form ref={form}>
          <div data-slot="field" data-invalid="">
            <input aria-label="wrong" aria-invalid="true" />
          </div>
          <input aria-label="other" />
        </form>
        <button onClick={() => setMarked((n) => n + 1)}>press</button>
      </div>
    );
  }
  const frames = (n: number) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); });
  const wrong = () => byRole("textbox", "wrong")!;

  test("the dialog that takes focus back on the next frame does not keep it", async () => {
    render(<Harness />);
    // What Base UI does after a section closed with focus inside: its popup takes focus one frame later.
    requestAnimationFrame(() => byRole("dialog", "popup")!.focus());
    await click(byRole("button", "press"));
    await frames(3);
    expect(document.activeElement).toBe(wrong());
  });

  test("a field that cannot take focus yet gets it once it can", async () => {
    render(<Harness />);
    const real = HTMLElement.prototype.focus;
    let hidden = true;
    const focus = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
      if (!(hidden && this === wrong())) real.call(this);
    });
    try {
      await click(byRole("button", "press"));
      expect(document.activeElement).not.toBe(wrong());
      hidden = false;
      await frames(2);
      expect(document.activeElement).toBe(wrong());
    } finally {
      focus.mockRestore();
    }
  });

  test("focus the person moved to another field stays there", async () => {
    render(<Harness />);
    await click(byRole("button", "press"));
    expect(document.activeElement).toBe(wrong());
    act(() => byRole("textbox", "other")!.focus());
    await frames(6);
    expect(document.activeElement).toBe(byRole("textbox", "other"));
  });
});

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
    expect(shown(byRole("textbox", "inside"))).toBe(false);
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
    expect(shown(field("Inbox prefix"))).toBe(false);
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

  test("a value wrong as a whole is not marked while typing or on leaving before Save; Save opens its section and focuses it; fixing it clears on leaving", async () => {
    const onSave = await sheet(natsTool);
    await typeText(field("Name")!, "orders");
    await click(trigger("Client and timeout"));
    await typeText(field("Request timeout (ms)")!, "0");
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    await blur(field("Request timeout (ms)")!);
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    await click(trigger("Client and timeout"));
    expect(shown(field("Request timeout (ms)"))).toBe(false);
    await click(save());
    expect(expanded("Client and timeout")).toBe("true");
    expect(document.activeElement).toBe(field("Request timeout (ms)"));
    expect(document.querySelector("[data-slot=field][data-invalid]")).not.toBeNull();
    expect(onSave).not.toHaveBeenCalled();
    await typeText(field("Request timeout (ms)")!, "7000");
    await blur(field("Request timeout (ms)")!);
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    expect(trigger("Client and timeout")?.textContent).toBe("Client and timeout · 7000 ms");
    await click(save());
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  test("a character that is never allowed is marked at once while typing and goes when fixed, a Save's message too", async () => {
    const onSave = await sheet(natsTool);
    await typeText(field("Name")!, "orders");
    await click(trigger("Client and timeout"));
    await typeText(field("Inbox prefix")!, "a b");
    expect(byText("A subject without wildcards or spaces.")).not.toBeNull();
    await typeText(field("Inbox prefix")!, "ab");
    expect(byText("A subject without wildcards or spaces.")).toBeNull();
    await typeText(field("Request timeout (ms)")!, "12x");
    expect(byText("A whole number of milliseconds, 1 to 300000.")).not.toBeNull();
    await typeText(field("Request timeout (ms)")!, "300001");
    expect(byText("A whole number of milliseconds, 1 to 300000.")).not.toBeNull();
    await click(save());
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("Request timeout (ms)"));
    // Typing fixed, still wrong as a whole: Save's message stays, and goes as batch 1's do, on leaving.
    await typeText(field("Request timeout (ms)")!, "0");
    expect(byText("A whole number of milliseconds, 1 to 300000.")).not.toBeNull();
    await typeText(field("Request timeout (ms)")!, "300");
    await blur(field("Request timeout (ms)")!);
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    // Fixed straight from a character no typing fixes: gone at once.
    await typeText(field("Request timeout (ms)")!, "3x");
    await click(save());
    await typeText(field("Request timeout (ms)")!, "3");
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    await click(save());
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  test("a stored value no typing fixes is not marked on open, only by Save", async () => {
    const base: ProfileRecord = { id: "P1", tool: "nats", version: 2, name: "orders", createdAt: "", updatedAt: "", fields: { servers: ["nats://a:4222"], auth: "none", tls: { enabled: false }, inboxPrefix: "a b" }, secrets: {}, extras: {} };
    const onSave = await sheet(natsTool, { base, mode: "edit" });
    expect(document.querySelector("[data-slot=field][data-invalid]")).toBeNull();
    await click(save());
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("Inbox prefix"));
  });

  test("Save opens a section the person closed again, every time", async () => {
    const onSave = await sheet(natsTool);
    await typeText(field("Name")!, "orders");
    await click(trigger("Client and timeout"));
    await typeText(field("Inbox prefix")!, "a b");
    await click(save());
    expect(expanded("Client and timeout")).toBe("true");
    await click(trigger("Client and timeout"));
    expect(expanded("Client and timeout")).toBe("false");
    await click(save());
    expect(expanded("Client and timeout")).toBe("true");
    expect(document.activeElement).toBe(field("Inbox prefix"));
    expect(onSave).not.toHaveBeenCalled();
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
  test("a refused Reached from line blocks Save, and Save opens that section again", async () => {
    const line = { from: { kind: "proxy" as const, id: "P1" }, method: "connect" as const, args: [], env: [], needsConfirmation: false, etag: "1" };
    const base: ProfileRecord = { id: "D1", tool: "docker", version: 1, name: "d", createdAt: "", updatedAt: "", fields: { transport: "socket", socketPath: "/var/run/docker.sock" }, secrets: {}, extras: {}, line };
    const onSave = await sheet(dockerTool, { base, mode: "edit" });
    expect(expanded("Reached from")).toBe("true");
    await click(trigger("Reached from"));
    expect(expanded("Reached from")).toBe("false");
    await click(save());
    expect(onSave).not.toHaveBeenCalled();
    expect(expanded("Reached from")).toBe("true");
  });

  test("a stored client key stays in its own field while TLS certificates is closed and reopened", async () => {
    const base: ProfileRecord = { id: "K1", tool: "kafka", version: 1, name: "k", createdAt: "", updatedAt: "", fields: { bootstrapServers: ["b:9092"], security: "SSL" }, secrets: {}, extras: {}, storedSecrets: ["clientKeyPem"] };
    await sheet(kafkaTool, { base, mode: "edit" });
    const own = () => document.querySelector('[data-slot=form-section] [data-secret="clientKeyPem"]');
    const other = () => document.querySelector('[data-secret-other="clientKeyPem"]');
    const check = (open: boolean) => {
      expect(own() !== null, "own field").toBe(true);
      expect(shown(own()), "own field shown").toBe(open);
      expect(other(), "other stored secrets").toBeNull();
    };
    expect(expanded("TLS certificates")).toBe("true"); // a stored key makes it a changed section
    check(true);
    await click(trigger("TLS certificates"));
    check(false);
    await click(trigger("TLS certificates"));
    check(true);
  });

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

const invalid = () => document.querySelector("[data-slot=field][data-invalid]");
const edit = (tool: string, fields: Record<string, unknown>, more: Partial<ProfileRecord> = {}): ProfileRecord => ({ id: "P1", tool, version: 1, name: "p", createdAt: "", updatedAt: "", fields, secrets: {}, extras: {}, ...more });

/** Each tool: its basics, its sections closed on a new profile, one opened by a stored value with its header. */
const LAYOUTS: { tool: ToolModule; basics: string[]; sections: string[]; stored: Record<string, unknown>; opens: string }[] = [
  { tool: temporalTool, basics: ["Address", "Namespace"], sections: ["Security", "Workflow list", "Payload codec", "External Storage"], stored: { address: "t:7233", namespace: "default", tls: { enabled: false }, pageSize: 20 }, opens: "Workflow list · 20 per page" },
  { tool: langgraphTool, basics: ["Server URL"], sections: ["Extra headers"], stored: { url: "https://lg.example", tls: { caPem: "-----BEGIN CERTIFICATE-----" } }, opens: "TLS certificates" },
  { tool: dockerTool, basics: ["Socket path"], sections: [], stored: { transport: "socket", socketPath: "/var/run/docker.sock" }, opens: "" },
  { tool: k8sTool, basics: [], sections: ["Security"], stored: { allowExecPlugins: true }, opens: "Security · Exec plugins on" },
  { tool: apiTool, basics: ["Swagger UI or spec link"], sections: ["Other auth types", "Each person sets, per environment", "The API's credentials", "TLS", "Network"], stored: { spec: null, environments: [{ id: "dev", name: "dev", baseUrl: "https://dev.example" }], tls: { caPem: "-----BEGIN CERTIFICATE-----" } }, opens: "TLS · Pinned CA" },
  { tool: echoTool, basics: ["Greeting"], sections: [], stored: { greeting: "hi" }, opens: "" },
];

describe.each(LAYOUTS)("the $tool.label sheet", ({ tool, basics, sections, stored, opens }) => {
  test("basics first, every section closed, no message on open", async () => {
    await sheet(tool);
    for (const label of ["Name", ...basics]) expect(shown(field(label)), label).toBe(true);
    for (const title of [...sections, "Reached from", "Label colour"]) expect(expanded(title), title).toBe("false");
    expect(invalid()).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  test.runIf(opens !== "")("a stored value opens its section with the value in its header", async () => {
    await sheet(tool, { base: edit(tool.id, stored), mode: "edit" });
    const title = opens.split(" · ")[0]!;
    expect(expanded(title)).toBe("true");
    expect(trigger(title)?.textContent).toBe(opens);
  });
});

describe("Save opens the section of a wrong field and focuses it", () => {
  const closeThenSave = async (title: string) => {
    await click(trigger(title));
    expect(expanded(title)).toBe("false");
    await click(save());
    expect(expanded(title)).toBe("true");
  };

  test("Temporal: Workflows per page", async () => {
    const onSave = await sheet(temporalTool);
    await typeText(field("Name")!, "t");
    await click(trigger("Workflow list"));
    await typeText(field("Workflows per page")!, "0");
    expect(invalid()).toBeNull();
    await closeThenSave("Workflow list");
    expect(document.activeElement).toBe(field("Workflows per page"));
    expect(onSave).not.toHaveBeenCalled();
  });

  test("LangGraph: a header line", async () => {
    const onSave = await sheet(langgraphTool);
    await typeText(field("Name")!, "lg");
    await click(trigger("Extra headers"));
    const lines = document.querySelector<HTMLTextAreaElement>('[data-secret="headerLines"] textarea')!;
    await typeText(lines, "no colon");
    await closeThenSave("Extra headers");
    expect(document.activeElement).toBe(lines);
    expect(onSave).not.toHaveBeenCalled();
  });

  test("API: an auth type's missing region", async () => {
    const base = edit("api", { spec: null, environments: [{ id: "dev", name: "dev", baseUrl: "https://dev.example" }], extraSchemes: [{ type: "awsSigV4", name: "aws", region: "", service: "s3" }] });
    const onSave = await sheet(apiTool, { base, mode: "edit" });
    expect(expanded("Other auth types")).toBe("true");
    await closeThenSave("Other auth types");
    expect(document.activeElement).toBe(byRole("textbox", "Region"));
    expect(onSave).not.toHaveBeenCalled();
  });

  test("Docker: the TCP host, with TLS fields indented under Use TLS", async () => {
    const onSave = await sheet(dockerTool);
    await typeText(field("Name")!, "d");
    await click(byRole("radio", "TCP") ?? byRole("button", "TCP"));
    await click(byRole("checkbox", "Use TLS"));
    expect(field("CA certificate (PEM)")?.closest(".ps-inline-xl")).not.toBeNull();
    await click(save());
    expect(document.activeElement).toBe(field("Host"));
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("characters and numbers no typing fixes, in each tool", () => {
  test("Temporal: letters in a number at once; below a minimum waits for Save", async () => {
    await sheet(temporalTool);
    await click(trigger("Workflow list"));
    await typeText(field("Workflows per page")!, "2x");
    expect(byText("A whole number from 1 to 1000.")).not.toBeNull();
    await typeText(field("Workflows per page")!, "1001");
    expect(byText("A whole number from 1 to 1000.")).not.toBeNull();
    await typeText(field("Workflows per page")!, "20");
    expect(invalid()).toBeNull();
    await click(trigger("Payload codec"));
    await click(byRole("checkbox", "Codec server"));
    await typeText(field("Timeout (ms)")!, "5");
    expect(invalid()).toBeNull();
    await typeText(field("Timeout (ms)")!, "5s");
    expect(field("Timeout (ms)")?.value).toBe("5s");
    expect(byText("A whole number of milliseconds, 100 or more.")).not.toBeNull();
  });

  test("Temporal: a half-typed timeout and size are dropped when their box is unticked, so Save is not blocked", async () => {
    const onSave = await sheet(temporalTool);
    await typeText(field("Name")!, "t");
    await click(trigger("Payload codec"));
    await click(byRole("checkbox", "Codec server"));
    await typeText(field("Timeout (ms)")!, "5s");
    await click(byRole("checkbox", "Codec server"));
    await click(save());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(onSave.mock.calls[0]![0].fields)).not.toContain("5s");
  });

  test("Kafka: the request timeout", async () => {
    await sheet(kafkaTool);
    await click(trigger("Client and timeout"));
    await typeText(field("Request timeout (ms)")!, "1o");
    expect(invalid()).not.toBeNull();
    await typeText(field("Request timeout (ms)")!, "10");
    expect(invalid()).toBeNull();
  });

  // The port is a NumberInput: it takes no letters; above 65535 it is marked at once.
  test("Docker: a host with a scheme, a port over 65535", async () => {
    await sheet(dockerTool);
    await click(byRole("radio", "TCP") ?? byRole("button", "TCP"));
    await typeText(field("Host")!, "tcp://docker");
    expect(byText("A host name or an address, without a scheme or a port.")).not.toBeNull();
    await typeText(field("Host")!, "docker");
    expect(invalid()).toBeNull();
    await typeText(field("Port")!, "70000");
    expect(byText("A port from 1 to 65535.")).not.toBeNull();
    await typeText(field("Port")!, "2375");
    expect(invalid()).toBeNull();
  });

  test("API: a header name, a base URL with a query, an auth type's name", async () => {
    const base = edit("api", { spec: { link: "https://docs.example", credential: "header", headerName: "X" }, environments: [{ id: "dev", name: "dev", baseUrl: "https://dev.example" }], extraSchemes: [{ type: "digest", name: "d" }] });
    await sheet(apiTool, { base, mode: "edit" });
    await typeText(field("Header name")!, "X Token");
    expect(byText("Header name", document.querySelector("[data-slot=field][data-invalid]")!)).not.toBeNull();
    await typeText(byRole("textbox", "Base URL of dev") as HTMLInputElement, "https://dev.example?a=1");
    expect(byText("No ? or # in a base URL")).not.toBeNull();
    await typeText(document.querySelector<HTMLInputElement>("[data-scheme=d] input")!, "a.b");
    expect(byText("Letters, digits, - and _ only")).not.toBeNull();
  });

  test("LangGraph: a space in the URL; Echo: a greeting over 200 characters", async () => {
    await sheet(langgraphTool);
    await typeText(field("Server URL")!, "http://a b");
    expect(invalid()).not.toBeNull();
    await typeText(field("Server URL")!, "http://a/b c");
    expect(invalid()).toBeNull();
    cleanup();
    await sheet(echoTool);
    await typeText(field("Greeting")!, "x".repeat(201));
    expect(byText("At most 200 characters.")).not.toBeNull();
  });
});

describe("stored secrets in API sections", () => {
  test("a stored TLS key and a stored credential open their sections and stay in their own fields when closed", async () => {
    const base = edit("api", { spec: null, environments: [{ id: "dev", name: "dev", baseUrl: "https://dev.example" }], extraSchemes: [{ type: "digest", name: "d" }] }, { storedSecrets: ["tls.clientKeyPem", "environments.dev.schemes.d.password"] });
    await sheet(apiTool, { base, mode: "edit" });
    for (const [title, key] of [["TLS", "tls.clientKeyPem"], ["The API's credentials", "environments.dev.schemes.d.password"]] as const) {
      expect(expanded(title), title).toBe("true");
      const own = () => document.querySelector(`[data-slot=form-section] [data-secret="${key}"]`);
      expect(own(), key).not.toBeNull();
      await click(trigger(title));
      expect(own(), key).not.toBeNull();
      expect(shown(own())).toBe(false);
      expect(document.querySelector(`[data-secret-other="${key}"]`)).toBeNull();
    }
  });

  test("LangGraph: stored header lines and client key stay in their own fields while their sections close and reopen", async () => {
    const base = edit("langgraph", { url: "https://lg.example", tls: { enabled: true } }, { storedSecrets: ["headerLines", "clientKeyPem"] });
    await sheet(langgraphTool, { base, mode: "edit" });
    for (const [title, key] of [["Extra headers", "headerLines"], ["TLS certificates", "clientKeyPem"]] as const) {
      const own = () => document.querySelector(`[data-slot=form-section] [data-secret="${key}"]`);
      expect(own(), key).not.toBeNull();
      if (expanded(title) === "true") await click(trigger(title));
      expect(shown(own()), key).toBe(false);
      await click(trigger(title));
      expect(shown(own()), key).toBe(true);
      expect(document.querySelector(`[data-secret-other="${key}"]`)).toBeNull();
    }
  });
});

describe("Reached from in the SSH host and proxy forms", () => {
  const services = createFakeServices();
  test("the proxy form: a closed section on this server", async () => {
    render(
      <ServicesContext.Provider value={services.services}>
        <ProxyForm client={services.services.client} kind="socks5" owner="personal" onSaved={() => undefined} />
      </ServicesContext.Provider>,
    );
    await settle(2);
    expect(expanded("Reached from")).toBe("false");
    expect(trigger("Reached from")?.textContent).toBe("Reached from");
    expect(await axeViolations()).toEqual([]);
  });

  test("the SSH host editor: a closed section for a new host, open with its header for one reached from another host", async () => {
    render(
      <ServicesContext.Provider value={services.services}>
        <HostEditor open onOpenChange={() => undefined} client={services.services.client} />
      </ServicesContext.Provider>,
    );
    await settle(2);
    expect(expanded("Reached from")).toBe("false");
    cleanup();
    const host = { id: "H2", name: "inner", fields: { host: "inner.lan", port: 22, username: "deploy", auth: "agent", keepaliveSec: null, hostKey: null }, owner: { kind: "personal" }, etag: "1", createdAt: "", updatedAt: "", createdBy: "", updatedBy: "", access: "owner", secrets: [], usedBy: [], usedByHidden: 0, line: { from: { kind: "server" }, method: "systemProxy", args: [], env: [], needsConfirmation: false, etag: "1" } };
    render(
      <ServicesContext.Provider value={services.services}>
        <HostEditor open onOpenChange={() => undefined} client={services.services.client} host={host as never} />
      </ServicesContext.Provider>,
    );
    await settle(2);
    expect(expanded("Reached from")).toBe("true");
    expect(trigger("Reached from")?.textContent).toBe("Reached from · This server");
  });

  test("a PAC file: the stored one is shown, a fetched one replaces it, a typed one loses the link", async () => {
    const pac = vi.fn(async () => ({ text: "stored file" }));
    const fetchPac = vi.fn(async ({ url }: { url: string }) => {
      if (url.includes("gone")) throw new Error("answered 404");
      return { text: "fetched file" };
    });
    const client = { ...services.services.client, lines: { pac, fetchPac } } as never;
    const line = { from: { kind: "server" }, method: "pac", args: [], env: [], pac: { bytes: 11, url: "http://wpad/a.pac", user: "ada" }, needsConfirmation: false, etag: "1" } as never;
    let draft = draftOfLine(line);
    function Harness() {
      const [d, setD] = useState(draft);
      draft = d;
      return <ReachedFrom tree={new Map()} owner="personal" name="x" kind={{ kind: "sshHost" }} draft={d} thing={{ kind: "sshHost", id: "H" }} hostAccess onChange={setD} />;
    }
    render(
      <ServicesContext.Provider value={{ ...services.services, client }}>
        <Harness />
      </ServicesContext.Provider>,
    );
    await settle(3);
    expect(pac).toHaveBeenCalledWith({ thing: { kind: "sshHost", id: "H" } });
    const file = () => field("PAC file") as unknown as HTMLTextAreaElement;
    expect(file().value).toBe("stored file");
    expect(changesWay(line, draft)).toBe(false);
    expect(field("Password")!.placeholder).toBe("Set · type to replace");
    let answer!: (v: { text: string }) => void;
    fetchPac.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    await click(byRole("button", "Fetch")!);
    await typeText(field("Username")!, "grace");
    await act(async () => answer({ text: "fetched file" }));
    expect(file().value).toBe("fetched file");
    expect(draft.pac.user).toBe("grace");
    await typeText(field("Username")!, "ada");
    expect(lineInput(draft).pac).toEqual({ text: "fetched file", url: "http://wpad/a.pac", user: "ada", password: null });
    expect(field("Password")!.placeholder).toBe("Not set");
    await typeText(field("Link")!, "http://wpad/gone");
    await click(byRole("button", "Fetch")!);
    await settle(2);
    expect(byText("answered 404")).not.toBeNull();
    expect(file().value).toBe("fetched file");
    await typeText(file() as never, "typed file");
    expect(lineInput(draft).pac).toMatchObject({ text: "typed file", url: null });
    expect(await axeViolations()).toEqual([]);
  });
});
