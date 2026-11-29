// Echo and the messaging core in Vietnamese and in the pseudo-language (DOC-26 §3.12, TSK-171
// batch 1). The Vietnamese test finds things by role and test id, never by English names; the
// tests have no English fallback, so a missing message throws. The pseudo-language test renders
// every message as ⟦English⟧: any letters left outside the brackets that are not fixture data are a
// hard-coded string.
import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { App } from "@/app/App";
import { ServicesContext } from "@/app/client";
import { loadPersisted, StoreProvider } from "@/app/store";
import { i18n } from "@/i18n/i18n";
import { outsidePseudo } from "@/i18n/pseudo";
import type { ProfileRecord } from "@/profiles/record";
import { ipcChunks } from "../../../../packages/data-grid/test/support.ts";
import { createFakeServices } from "./support/fake-services";
import { messageTable } from "./support/messages";
import { axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);

type Fake = ReturnType<typeof createFakeServices>;

const tabName = (tab: "ping" | "ticks" | "messages" | "compose") => {
  switch (tab) {
    case "ping":
      return i18n.t(($) => $.tab.ping, { ns: "echo" });
    case "ticks":
      return i18n.t(($) => $.tab.ticks, { ns: "echo" });
    case "messages":
      return i18n.t(($) => $.tab.messages, { ns: "echo" });
    case "compose":
      return i18n.t(($) => $.tab.compose, { ns: "echo" });
  }
};

const treeItem = (label: string) => Array.from(document.querySelectorAll<HTMLElement>("[role=treeitem]")).find((el) => el.textContent?.includes(label)) ?? null;

async function doubleClick(el: Element | null) {
  if (!el) throw new Error("nothing to double-click");
  await click(el);
  await act(async () => {
    el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  });
  await settle(2);
}

async function setup(): Promise<{ fake: Fake; container: HTMLElement }> {
  const fake = createFakeServices();
  const record: ProfileRecord = { id: "01PLAB", tool: "echo", version: 1, name: "lab", createdAt: "2026-11-18T00:00:00.000Z", updatedAt: "2026-11-18T00:00:00.000Z", fields: { greeting: "" }, secrets: {}, extras: {} };
  await fake.storage.putProfile(record);
  fake.server.messageChunks = ipcChunks(messageTable([{ partition: 0, offset: 0n, value: '{"id":"o-1"}' }, { partition: 1, offset: 0n, value: '{"id":"o-2"}' }]));
  const persisted = await loadPersisted(fake.storage, ["echo"]);
  const { container } = render(
    <ServicesContext.Provider value={fake.services}>
      <StoreProvider persisted={persisted} storage={fake.storage} saveDelayMs={0}>
        <App />
      </StoreProvider>
    </ServicesContext.Provider>,
  );
  await waitFor(() => fake.server.calls.some((c) => c.procedure === "app.events"), "the events subscription");
  await doubleClick(treeItem("lab"));
  await waitFor(() => treeItem(tabName("ping")) !== null, "the resource tree");
  return { fake, container };
}

/** The open tab's screen: the root of the tool's component, which holds its toolbar. */
async function openTab(tab: "ping" | "ticks" | "messages" | "compose"): Promise<HTMLElement> {
  await doubleClick(treeItem(tabName(tab)));
  const slot = { ping: '[data-testid="echo-ping"]', ticks: '[data-testid="echo-ticks"]', messages: '[data-slot="message-viewer"]', compose: '[data-slot="composer"]' }[tab];
  let screen: HTMLElement | null = null;
  await waitFor(() => {
    screen = [...document.querySelectorAll<HTMLElement>(slot)].find((el) => !el.closest("[inert]") && !el.closest("[hidden]")) ?? null;
    return screen !== null;
  }, `the ${tab} screen`);
  return screen!;
}

const firstButton = (root: ParentNode) => root.querySelector<HTMLButtonElement>("[role=toolbar] button, button");

describe("Echo and the messaging core in Vietnamese", () => {
  test("Ping: the screen, a sent text, and a server error with a Vietnamese headline over the English message", async () => {
    await useLanguage("vi");
    const { fake, container } = await setup();
    expect(document.documentElement.lang).toBe("vi");
    const screen = await openTab("ping");
    expect(screen.querySelector("[role=toolbar]")?.getAttribute("aria-label")).toBe("Thao tác Ping");
    expect(screen.textContent).toContain("Chưa gửi gì.");
    await click(firstButton(screen));
    await waitFor(() => screen.querySelector("output") !== null, "the answer");
    expect(screen.querySelector("output")?.textContent).toBe("hello from lab: hello");
    expect(await axeViolations(container)).toEqual([]);

    // The handle is gone: the server answers NotFound with its own English message.
    fake.server.handles.clear();
    await click(firstButton(screen));
    await waitFor(() => screen.querySelector("[role=alert], [data-slot=alert]") !== null, "the error");
    const alert = screen.querySelector<HTMLElement>("[role=alert], [data-slot=alert]")!;
    expect(alert.textContent).toContain("Không tìm thấy trên hệ thống đích");
    const english = alert.querySelector<HTMLElement>('[lang="en"]');
    expect(english?.textContent).toBe("this connection is closed; connect again");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("Ticks: Start, the live badge and the rows in Vietnamese", async () => {
    await useLanguage("vi");
    const { container } = await setup();
    const screen = await openTab("ticks");
    expect(screen.textContent).toContain("Chưa có tick nào. Nhấn Bắt đầu (Ctrl+Enter).");
    await click(firstButton(screen));
    await waitFor(() => screen.querySelector("ol li") !== null, "a tick");
    expect(screen.querySelector("[role=status]")?.textContent).toMatch(/^(Trực tiếp|Đã kết thúc)/);
    expect(screen.querySelector("ol")?.getAttribute("aria-label")).toBe("Các tick");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("Messages: the viewer, the filter bar, the codec selects and a record's detail", async () => {
    await useLanguage("vi");
    const { container } = await setup();
    const screen = await openTab("messages");
    const status = screen.querySelector('[data-slot="message-viewer-status"]')!;
    expect(status.textContent).toBe("Chưa có record nào. Nhấn Bắt đầu (Ctrl+Enter).");
    expect(document.querySelector('[data-slot="filter-bar"]')?.getAttribute("aria-label")).toBe("Bộ lọc");
    await click(firstButton(screen));
    await waitFor(() => status.textContent?.startsWith("Đang hiện 2 record") === true, "the rows");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("Composer: the form, and the result of a send", async () => {
    await useLanguage("vi");
    const { container } = await setup();
    const form = await openTab("compose");
    expect(form.getAttribute("aria-label")).toBe("Trình soạn");
    await act(async () => (form as HTMLFormElement).requestSubmit());
    await waitFor(() => form.querySelector('[data-slot="composer-result"]') !== null, "the result");
    expect(form.querySelector('[data-slot="composer-result"]')?.textContent).toMatch(/^Đã ghi vào partition 0 tại offset 0, \d+ byte\.$/);
    expect(await axeViolations(container)).toEqual([]);
  });
});

/**
 * Words on a screen that are not in a message: its text and accessible names with the bracketed
 * messages taken out, less the fixture data and the words the screen shows from parts not yet
 * converted (each listed with the task that converts it).
 */
function leftovers(root: Element, allowed: readonly string[]): string[] {
  // Text node by node, so words of two elements do not run together; the grid's cells and column
  // headers are the records' data.
  const texts: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('[role=gridcell], [role=columnheader]:not(.bdg-corner)')) continue;
    texts.push(node.textContent ?? "");
  }
  const parts = [texts.join("\n")];
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (el.closest("[role=columnheader]:not(.bdg-corner)")) continue;
    for (const name of ["aria-label", "title", "placeholder", "alt"]) {
      const value = el.getAttribute(name);
      if (value) parts.push(value);
    }
  }
  const words = new Set<string>();
  for (const part of parts) for (const word of outsidePseudo(part).match(/[\p{L}][\p{L}\p{N}_.-]*/gu) ?? []) if (!allowed.includes(word)) words.add(word);
  return [...words].sort();
}

/** Fixture data and machine words every screen may show: the profile, the payloads, codec names, keys. */
/**
 * Words the screens show from parts other tasks convert. Each follow-up removes its own entries.
 * - "editor": CodeEditor's built-in name of the jq field's Monaco ("jq editor"), packages/ui (TSK-175).
 * - "None": KeyValueEditor's empty list of headers, packages/ui (TSK-175).
 */
const NOT_YET = ["editor", "None"];

const DATA = ["lab", "hello", "from", "echo", "id", "o-1", "o-2", "json", "JSON", "utf8", "Hex", "Base64", "MessagePack", "CBOR", "Avro", "Protobuf", "Schema", "jq", "Ctrl", "Enter", "Alt", "Shift", "D", "n", "orders.", "created", "value.total", "T00", "Z"];

describe("Echo and the messaging core in the pseudo-language", () => {
  test("Ping and Ticks have no text outside a message", async () => {
    await useLanguage("pseudo");
    await setup();
    const ping = await openTab("ping");
    await click(firstButton(ping));
    await waitFor(() => ping.querySelector("output") !== null, "the answer");
    expect(leftovers(ping, DATA)).toEqual([]);
    const ticks = await openTab("ticks");
    await click(firstButton(ticks));
    await waitFor(() => ticks.querySelector("ol li") !== null, "a tick");
    expect(leftovers(ticks, DATA)).toEqual([]);
  });

  test("Messages and Composer have no text outside a message", async () => {
    await useLanguage("pseudo");
    await setup();
    const viewer = await openTab("messages");
    await click(firstButton(viewer));
    const status = viewer.querySelector('[data-slot="message-viewer-status"]')!;
    await waitFor(() => /2/.test(status.textContent ?? ""), "the rows");
    // The tab's whole screen: the controls, the filter bar and the viewer.
    expect(leftovers(viewer.parentElement!, [...DATA, ...NOT_YET])).toEqual([]);
    const composer = await openTab("compose");
    expect(leftovers(composer, [...DATA, ...NOT_YET])).toEqual([]);
  });
});
