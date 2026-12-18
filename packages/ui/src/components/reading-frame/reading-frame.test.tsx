import { createRef } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { checkClasses } from "../../../test/conventions.ts";
import { axeViolations, classesIn, cleanup, render } from "../../../test/render.tsx";
import { ReadingFrame } from "./reading-frame";
import { ReadingFrameStress } from "./reading-frame.example";

afterEach(cleanup);

describe("ReadingFrame", () => {
  test("stops at the reading width, starts at the page's edge and spaces its blocks", () => {
    const { container } = render(<ReadingFrame>Text</ReadingFrame>);
    const classes = container.querySelector('[data-slot="reading-frame"]')!.className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["max-w-reading", "w-full", "gap-stack-xl"]));
    expect(classes).not.toContain("mx-auto");
  });

  test("the max-w-reading utility reads size.reading (1000 px)", async () => {
    expect((await checkClasses(new Set(["max-w-reading"]))).tokens).toEqual(["size.reading"]);
  });

  test("the ref reaches the element; render swaps it", () => {
    const ref = createRef<HTMLElement>();
    render(<ReadingFrame ref={ref as never} render={<main />} />);
    expect(ref.current?.tagName).toBe("MAIN");
  });

  test("the stress content is token-only and has no axe violations", async () => {
    const { container } = render(<ReadingFrameStress />);
    expect((await checkClasses(classesIn(container))).errors).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});
