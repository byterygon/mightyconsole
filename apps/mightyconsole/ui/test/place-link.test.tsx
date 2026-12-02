// Links to places (DOC-21 §3.2.1, Open question 68 (l), TSK-194 batch 2): inside a tab a link to a
// place is a real `<a href>` that opens where openIntent says, the tab's place menu offers Open,
// Open in new tab and Copy link on it, and anywhere else the browser keeps its own menu. Outside
// the shell the same component stays a button that calls `onOpen`.
import { afterEach, describe, expect, test, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { LinkButton } from "@/app/page";
import { type PlaceLinks, PlaceLinkContext, PlaceMenu, PlaceRowButton, placeButton } from "@/app/place-link";
import type { TabPlace } from "@/tools/types";
import { act, byRole, cleanup, click, render, settle } from "./support/render";

afterEach(() => cleanup());

const ORDERS: TabPlace = { kind: "nats.stream", params: { stream: "ORDERS" }, title: "ORDERS" };

function links() {
  return {
    href: (p: TabPlace) => `/c/01P/nats/streams/${String(p.params["stream"])}`,
    open: vi.fn<PlaceLinks["open"]>(),
    copy: vi.fn<PlaceLinks["copy"]>(),
    browser: false,
  } satisfies PlaceLinks;
}

function mount(value: PlaceLinks | null, onOpen = vi.fn()) {
  render(
    <PlaceLinkContext value={value}>
      <PlaceMenu>
        <p>Plain text</p>
        <LinkButton place={ORDERS} onOpen={onOpen}>
          ORDERS
        </LinkButton>
        <Button {...placeButton(value, ORDERS, onOpen)}>Streams</Button>
        <PlaceRowButton place={ORDERS} />
      </PlaceMenu>
    </PlaceLinkContext>,
  );
  return onOpen;
}

async function mouse(el: Element, type: string, init: MouseEventInit = {}) {
  let event!: MouseEvent;
  await act(async () => {
    event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(event);
  });
  await settle(2);
  return event;
}

describe("a link to a place (TSK-194 batch 2)", () => {
  test("is an <a href> marked data-place; a click is a step here, Mod a tab behind, Mod+Shift in front, the middle button behind", async () => {
    const l = links();
    const onOpen = mount(l);
    const a = byRole("link", "ORDERS")!;
    expect(a.tagName).toBe("A");
    expect(a.getAttribute("href")).toBe("/c/01P/nats/streams/ORDERS");
    expect(JSON.parse(a.getAttribute("data-place")!)).toEqual({ kind: "nats.stream", params: { stream: "ORDERS" }, title: "ORDERS" });

    expect((await mouse(a, "click")).defaultPrevented).toBe(true);
    await mouse(a, "click", { ctrlKey: true });
    await mouse(a, "click", { metaKey: true, shiftKey: true });
    await mouse(a, "auxclick", { button: 1 });
    // Shift alone asks for a browser tab; until batch 4 it opens an app tab in front.
    expect((await mouse(a, "click", { shiftKey: true })).defaultPrevented).toBe(true);
    expect(l.open.mock.calls.map((c) => c[1])).toEqual(["here", "background", "front", "background", "browser"]);
    expect(l.open.mock.calls.every((c) => c[0] === ORDERS)).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("a Button made a link renders an <a href> too", async () => {
    const l = links();
    mount(l);
    const a = byRole("link", "Streams")!;
    expect(a.tagName).toBe("A");
    expect(byRole("button", "Streams")).toBeNull();
    expect(a.getAttribute("href")).toBe("/c/01P/nats/streams/ORDERS");
    await mouse(a, "click", { ctrlKey: true });
    expect(l.open).toHaveBeenCalledWith(ORDERS, "background");
  });

  test("the place menu on a link offers Open, Open in new tab and Copy link; elsewhere the browser keeps its menu", async () => {
    const l = links();
    mount(l);
    const plain = await mouse(document.querySelector("p")!, "contextmenu", { clientX: 5, clientY: 5 });
    expect(plain.defaultPrevented).toBe(false);
    expect(byRole("menu")).toBeNull();

    const onLink = await mouse(byRole("link", "ORDERS")!, "contextmenu", { clientX: 10, clientY: 10 });
    expect(onLink.defaultPrevented).toBe(true);
    const menu = byRole("menu", "ORDERS");
    expect(menu).not.toBeNull();
    expect(Array.from(menu!.querySelectorAll("[role=menuitem]")).map((el) => el.textContent)).toEqual(["Open", "Open in new tab Ctrl+click", "Copy link"]);
    // As a browser's menu does, Open in new tab leaves the new tab behind.
    await click(byRole("menuitem", /Open in new tab/)!);
    expect(l.open).toHaveBeenCalledWith(ORDERS, "background");

    await mouse(byRole("link", "ORDERS")!, "contextmenu", { clientX: 10, clientY: 10 });
    await click(byRole("menuitem", "Copy link")!);
    expect(l.copy).toHaveBeenCalledWith(ORDERS);
  });

  test("the row's Open in new tab button opens behind, with Shift in front; the keyboard does not reach it", async () => {
    const l = links();
    mount(l);
    const button = byRole("button", "Open ORDERS in new tab")!;
    expect(button.getAttribute("tabindex")).toBe("-1");
    expect(button.getAttribute("title")).toMatch(/^Open in new tab \((Ctrl|⌘)\+click\)$/);
    await mouse(button, "click");
    await mouse(button, "click", { shiftKey: true });
    expect(l.open.mock.calls).toEqual([
      [ORDERS, "background"],
      [ORDERS, "front"],
    ]);
  });

  test("outside the shell it is a button that calls onOpen", async () => {
    const onOpen = mount(null);
    expect(byRole("link", "ORDERS")).toBeNull();
    await click(byRole("button", "ORDERS"));
    await click(byRole("button", "Streams"));
    expect(onOpen).toHaveBeenCalledTimes(2);
    // No tab to open it in: no row button.
    expect(byRole("button", "Open ORDERS in new tab")).toBeNull();
  });
});
