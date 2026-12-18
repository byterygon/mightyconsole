import { createRef } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { checkClasses } from "../../../test/conventions.ts";
import { axeViolations, classesIn, cleanup, render } from "../../../test/render.tsx";
import { SettingsCard } from "../settings-card/settings-card";
import { SettingsGroup } from "./settings-group";
import { SettingsGroupStress } from "./settings-group.example";

afterEach(cleanup);

describe("SettingsGroup", () => {
  test("is a section named by its header, the cards stacked almost touching", () => {
    const { container } = render(
      <SettingsGroup label="Network">
        <SettingsCard label="Keep connections open" />
      </SettingsGroup>,
    );
    const root = container.querySelector('[data-slot="settings-group"]')!;
    const header = container.querySelector('[data-slot="settings-group-header"]')!;
    expect(root.tagName).toBe("SECTION");
    expect(root.getAttribute("aria-labelledby")).toBe(header.id);
    expect(header.className).toContain("text-body-1-strong");
    expect(container.querySelector('[data-slot="settings-group-cards"]')!.className).toContain("gap-stack-xs");
  });

  test("without a label there is no header and no aria-labelledby", () => {
    const { container } = render(<SettingsGroup aria-label="Hidden" />);
    expect(container.querySelector('[data-slot="settings-group-header"]')).toBeNull();
    expect(container.querySelector('[data-slot="settings-group"]')!.hasAttribute("aria-labelledby")).toBe(false);
  });

  test("the ref reaches the section", () => {
    const ref = createRef<HTMLElement>();
    render(<SettingsGroup ref={ref as never} label="Network" />);
    expect(ref.current?.dataset.slot).toBe("settings-group");
  });

  test("the stress content is token-only and has no axe violations", async () => {
    const { container } = render(<SettingsGroupStress />);
    expect((await checkClasses(classesIn(container))).errors).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});
