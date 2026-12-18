import { createRef, Fragment } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { checkClasses } from "../../../test/conventions.ts";
import { axeViolations, classesIn, cleanup, render } from "../../../test/render.tsx";
import { Select, SelectItem } from "../select/select";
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

  test("the control stays level with the name's first line: the name's own row is a control tall, the caption sits below", () => {
    const { container } = render(<SettingsCardStress />);
    const first = container.querySelector('[data-slot="settings-card"]')!;
    const control = first.querySelector('[data-slot="settings-card-control"]')!;
    const label = first.querySelector('[data-slot="settings-card-label"]')!;
    const nameRow = label.parentElement!;
    expect(control.parentElement!.className).toContain("items-start");
    expect(control.className).toContain("min-h-control-md");
    expect(nameRow.className).toContain("min-h-control-md");
    expect(nameRow.className).toContain("items-center");
    expect(label.className).toContain("wrap-break-word");
    // The caption is a sibling after the name row, so it never shifts the name's row.
    expect(nameRow.nextElementSibling).toBe(first.querySelector('[data-slot="settings-card-description"]'));
    expect(nameRow.parentElement!.className).not.toContain("justify-center");
  });

  test("disabled disables the control it holds; the caller's own disabled wins", () => {
    const { container } = render(
      <>
        <SettingsCard label="A" disabled disabledReason="Managed" control={<Switch />} />
        <SettingsCard label="B" disabled disabledReason="Managed" control={<Switch disabled={false} />} />
      </>,
    );
    const [a, b] = [...container.querySelectorAll('[role="switch"]')];
    expect(a!.hasAttribute("data-disabled")).toBe(true);
    expect(b!.hasAttribute("data-disabled")).toBe(false);
  });

  test("a Fragment control is left as it is", () => {
    const { container } = render(
      <SettingsCard
        label="Pair"
        control={
          <Fragment>
            <Switch aria-label="One" />
          </Fragment>
        }
      />,
    );
    expect(container.querySelector('[role="switch"]')!.hasAttribute("aria-describedby")).toBe(false);
  });

  test("a Select in a card is named by the card without its own aria-label", () => {
    const { container } = render(
      <SettingsCard
        label="Language"
        description="Applies at once"
        control={
          <Select items={[{ value: "en", label: "English" }]} defaultValue="en">
            <SelectItem value="en">English</SelectItem>
          </Select>
        }
      />,
    );
    const select = container.querySelector('[data-slot="select"]')!;
    expect(document.getElementById(select.getAttribute("aria-labelledby")!)!.textContent).toBe("Language");
    expect(document.getElementById(select.getAttribute("aria-describedby")!)!.textContent).toBe("Applies at once");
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
