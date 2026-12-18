import { createRef } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { checkClasses } from "../../../test/conventions.ts";
import { click, honoursReducedMotion, waitFor } from "../../../test/interact.ts";
import { axeViolations, classesIn, cleanup, render } from "../../../test/render.tsx";
import { Globe } from "@/lib/icons";
import { SettingsExpander } from "./settings-expander";
import { SettingsExpanderRealistic, SettingsExpanderStress } from "./settings-expander.example";

afterEach(cleanup);

function Proxy(props: { defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; disabled?: boolean }) {
  return (
    <SettingsExpander icon={Globe} label="Proxy" description="For outside connections" value="proxy.internal:3128" disabledReason="Managed by your administrator" {...props}>
      <label>
        Proxy URL <input />
      </label>
    </SettingsExpander>
  );
}

const trigger = (container: HTMLElement) => container.querySelector('[data-slot="settings-expander-trigger"]') as HTMLButtonElement;

describe("SettingsExpander", () => {
  test("the header is a button with the name and the value; the fields are hidden until opened", async () => {
    const onOpenChange = vi.fn();
    const { container } = render(<Proxy onOpenChange={onOpenChange} />);
    const button = trigger(container);
    expect(button.tagName).toBe("BUTTON");
    expect(button.type).toBe("button");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toContain("Proxy");
    expect(container.querySelector('[data-slot="settings-expander-value"]')!.textContent).toBe("proxy.internal:3128");
    expect(container.textContent).not.toContain("Proxy URL");
    await click(button);
    await waitFor(() => expect(button.getAttribute("aria-expanded")).toBe("true"));
    expect(onOpenChange).toHaveBeenLastCalledWith(true, expect.anything());
    const panel = container.querySelector('[data-slot="settings-expander-panel"]')!;
    expect(button.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.textContent).toContain("Proxy URL");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("open, the fields are a group named by the setting, indented under the name", () => {
    const { container } = render(<Proxy defaultOpen />);
    const panel = container.querySelector('[data-slot="settings-expander-panel"]')!;
    expect(panel.getAttribute("role")).toBe("group");
    expect(document.getElementById(panel.getAttribute("aria-labelledby")!)!.textContent).toBe("Proxy");
    const indent = panel.querySelector("[aria-hidden]")!;
    expect(indent.className).toContain("size-icon-lg");
    expect(container.querySelector('[data-slot="settings-expander-chevron"]')!.className).toContain("in-data-panel-open:rotate-180");
  });

  test("disabled: does not open and the caption says why", async () => {
    const { container } = render(<Proxy disabled />);
    expect(container.textContent).toContain("Managed by your administrator");
    expect(container.textContent).not.toContain("For outside connections");
    await click(trigger(container));
    expect(trigger(container).getAttribute("aria-expanded")).toBe("false");
  });

  test("disabled with defaultOpen starts closed", () => {
    const { container } = render(<Proxy disabled defaultOpen />);
    expect(trigger(container).getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("Proxy URL");
  });

  test("disabled: stays in the tab order with aria-disabled, and a press does not open or report", async () => {
    const onOpenChange = vi.fn();
    const { container } = render(<Proxy disabled onOpenChange={onOpenChange} />);
    const button = trigger(container);
    expect(button.disabled).toBe(false);
    expect(button.tabIndex).toBe(0);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("data-disabled")).toBe(true);
    button.focus();
    expect(document.activeElement).toBe(button);
    await click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test("the ref reaches the card", () => {
    const ref = createRef<HTMLDivElement>();
    render(<SettingsExpander ref={ref} label="Proxy" />);
    expect(ref.current?.dataset.slot).toBe("settings-expander");
  });

  test("honours reduced motion", () => {
    const { container } = render(<Proxy defaultOpen />);
    expect(honoursReducedMotion([...container.querySelectorAll("[data-slot]")])).toEqual([]);
  });

  test("the realistic and stress content is token-only and has no axe violations", async () => {
    const { container } = render(
      <>
        <SettingsExpanderRealistic />
        <SettingsExpanderStress />
      </>,
    );
    expect((await checkClasses(classesIn(container))).errors).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});
