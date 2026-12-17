import { createRef } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { axeViolations, cleanup, render } from "../../../test/render.tsx";
import { Meter } from "./meter";

afterEach(cleanup);

const gauge = (container: HTMLElement) => container.querySelector('[data-slot="meter"]') as HTMLElement;

describe("Meter", () => {
  test("is a meter named by its label, with the value and the indicator width", async () => {
    const { container } = render(<Meter value={40} label="Disk used" showValue />);
    const root = gauge(container);
    expect(root.getAttribute("role")).toBe("meter");
    expect(root.getAttribute("aria-valuenow")).toBe("40");
    expect(root.getAttribute("aria-labelledby")).toBe(container.querySelector('[data-slot="meter-label"]')!.id);
    expect(container.querySelector('[data-slot="meter-value"]')!.textContent).toBe("40%");
    expect((container.querySelector('[data-slot="meter-indicator"]') as HTMLElement).style.width).toBe("40%");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("max, getAriaValueText, intent, size and ref", () => {
    const ref = createRef<HTMLDivElement>();
    const { container } = render(<Meter ref={ref} value={5} max={10} intent="danger" size="small" aria-label="Rows" getAriaValueText={() => "5 of 10 rows"} />);
    expect(gauge(container).getAttribute("aria-valuetext")).toBe("5 of 10 rows");
    expect(gauge(container).getAttribute("aria-valuemax")).toBe("10");
    expect(ref.current?.dataset.intent).toBe("danger");
    expect(ref.current?.dataset.size).toBe("small");
  });

  test("without a label it takes aria-label", async () => {
    const { container } = render(<Meter value={10} aria-label="Quota" />);
    expect(gauge(container).getAttribute("aria-label")).toBe("Quota");
    expect(await axeViolations(container)).toEqual([]);
  });
});
