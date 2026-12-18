import { createRef } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { $, $$, click, key, press, waitFor } from "../../../test/interact.ts";
import { checkClasses } from "../../../test/conventions.ts";
import { axeViolations, classesIn, cleanup, render } from "../../../test/render.tsx";
import { DropdownMenuItem } from "../dropdown-menu/dropdown-menu";
import { MenuLink } from "./menu-link";
import { MenuLinkStress } from "./menu-link.example";

afterEach(cleanup);

function Example({ onImport, disabled }: { onImport?: () => void; disabled?: boolean }) {
  return (
    <div>
      <MenuLink label="Import or export" disabled={disabled}>
        <DropdownMenuItem onClick={onImport}>Import profiles…</DropdownMenuItem>
        <DropdownMenuItem>Export profiles…</DropdownMenuItem>
      </MenuLink>
      <button type="button">Outside</button>
    </div>
  );
}

const link = () => $<HTMLButtonElement>('[data-slot="menu-link"]')!;
const menu = () => $('[data-slot="dropdown-menu-content"]');
const item = (text: string) => $$('[role="menuitem"]').find((element) => element.textContent === text)!;

describe("MenuLink", () => {
  test("is a button styled as a link that opens a role=menu", async () => {
    const { container } = render(<Example />);
    expect(link().tagName).toBe("BUTTON");
    expect(link().getAttribute("aria-haspopup")).toBe("menu");
    expect(link().className).toContain("text-fg-link");
    expect(link().textContent).toBe("Import or export");
    await click(link());
    expect(link().getAttribute("aria-expanded")).toBe("true");
    expect(menu()!.getAttribute("role")).toBe("menu");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("keyboard: ArrowDown opens on the first item, Enter chooses and closes, focus returns", async () => {
    const onImport = vi.fn();
    render(<Example onImport={onImport} />);
    link().focus();
    await key("ArrowDown", link());
    await waitFor(() => expect(document.activeElement).toBe(item("Import profiles…")));
    await key("Enter");
    expect(onImport).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(menu()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(link()));
  });

  test("Escape closes and returns focus; a press outside closes", async () => {
    render(<Example />);
    link().focus();
    await click(link());
    await key("Escape");
    await waitFor(() => expect(menu()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(link()));
    await click(link());
    await press($$("button").find((b) => b.textContent === "Outside")!);
    await waitFor(() => expect(menu()).toBeNull());
  });

  test("disabled does not open", async () => {
    render(<Example disabled />);
    expect(link().hasAttribute("data-disabled")).toBe(true);
    await click(link());
    expect(menu()).toBeNull();
  });

  test("the ref reaches the button", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<MenuLink ref={ref} label="More" />);
    expect(ref.current).toBe(link());
  });

  test("the stress content is token-only and has no axe violations; a long label truncates", async () => {
    const { container } = render(<MenuLinkStress />);
    expect((await checkClasses(classesIn(container))).errors).toEqual([]);
    expect(container.querySelector('[data-slot="menu-link"] span')!.className).toContain("truncate");
    expect(await axeViolations(container)).toEqual([]);
  });
});
