import { createRef } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { checkClasses } from "../../../test/conventions.ts";
import { axeViolations, classesIn, cleanup, render } from "../../../test/render.tsx";
import { Switch } from "../switch/switch";
import { Globe } from "@/lib/icons";
import { SettingsCard } from "./settings-card";
import { SettingsCardStress } from "./settings-card.example";

afterEach(cleanup);

const card = (container: HTMLElement) => container.querySelector('[data-slot="settings-card"]') as HTMLElement;

describe("SettingsCard", () => {
  test("names its control with the card's name and caption", () => {
    const { container } = render(<SettingsCard icon={Globe} label="Keep connections open" description="Reconnects after a drop" control={<Switch />} />);
    const control = container.querySelector('[role="switch"]')!;
    const label = container.querySelector('[data-slot="settings-card-label"]')!;
    const caption = container.querySelector('[data-slot="settings-card-description"]')!;
    expect(control.getAttribute("aria-labelledby")).toBe(label.id);
    expect(control.getAttribute("aria-describedby")).toBe(caption.id);
    expect(caption.textContent).toBe("Reconnects after a drop");
  });

  test("a control with its own name keeps it", () => {
    const { container } = render(<SettingsCard label="Language" control={<Switch aria-label="Own name" />} />);
    const control = container.querySelector('[role="switch"]')!;
    expect(control.getAttribute("aria-label")).toBe("Own name");
    expect(control.hasAttribute("aria-labelledby")).toBe(false);
  });

  test("disabled dims the card and shows the reason in place of the caption", () => {
    const { container } = render(<SettingsCard label="Sign in with SSO" description="Uses the workspace's provider" disabled disabledReason="Managed by your administrator" control={<Switch disabled />} />);
    expect(card(container).hasAttribute("data-disabled")).toBe(true);
    expect(container.textContent).toContain("Managed by your administrator");
    expect(container.textContent).not.toContain("Uses the workspace's provider");
  });

  test("no caption and no control: neither slot renders", () => {
    const { container } = render(<SettingsCard label="Workspace" />);
    expect(container.querySelector('[data-slot="settings-card-description"]')).toBeNull();
    expect(container.querySelector('[data-slot="settings-card-control"]')).toBeNull();
  });

  test("the control sits on the first line's row: the row aligns to the start, a long name wraps", () => {
    const { container } = render(<SettingsCard label="orders-eu-west-1-production-replica-reader-pool-primary-connection-limit-override" control={<Switch />} />);
    const control = container.querySelector('[data-slot="settings-card-control"]')!;
    expect(control.parentElement!.className).toContain("items-start");
    expect(control.className).toContain("min-h-control-md");
    expect(container.querySelector('[data-slot="settings-card-label"]')!.className).toContain("wrap-break-word");
  });

  test("the ref reaches the root; render swaps the element", () => {
    const ref = createRef<HTMLElement>();
    const { container } = render(<SettingsCard ref={ref as never} render={<section />} label="Name" />);
    expect(ref.current).toBe(card(container));
    expect(ref.current?.tagName).toBe("SECTION");
  });

  test("the stress content is token-only and has no axe violations", async () => {
    const { container } = render(<SettingsCardStress />);
    expect((await checkClasses(classesIn(container))).errors).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});
