import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { $, $$, click, honoursReducedMotion, key, press, waitFor } from "../../../test/interact.ts";
import { checkClasses } from "../../../test/conventions.ts";
import { axeViolations, classesIn, cleanup, render } from "../../../test/render.tsx";
import { FirstUseHint, firstUseHintDismissed, firstUseHintKey } from "./first-use-hint";
import { FirstUseHintStress } from "./first-use-hint.example";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

let n = 0;
const nextId = () => `test.hint.${++n}`;

function Page({ id, title, onDismiss }: { id: string; title?: string; onDismiss?: () => void }) {
  const target = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={target} type="button">
        Reset consumer…
      </button>
      <FirstUseHint id={id} anchor={target} title={title} onDismiss={onDismiss}>
        Reset moved here from the menu.
      </FirstUseHint>
      <button type="button">Outside</button>
    </div>
  );
}

const hint = () => $('[data-slot="first-use-hint"]');
const dismiss = () => $<HTMLButtonElement>('[data-slot="first-use-hint-dismiss"]')!;
const target = () => $$("button").find((b) => b.textContent === "Reset consumer…")!;

describe("FirstUseHint", () => {
  test("shows on render with an arrow, its title, the body and one dismiss button, without taking focus", async () => {
    const { container } = render(<Page id={nextId()} title="Reset moved" />);
    await waitFor(() => expect(hint()).not.toBeNull());
    expect($('[data-slot="first-use-hint-arrow"]')).not.toBeNull();
    expect($('[data-slot="first-use-hint-title"]')!.textContent).toBe("Reset moved");
    expect($('[data-slot="first-use-hint-body"]')!.className).toContain("line-clamp-5");
    expect(dismiss().textContent).toBe("Dismiss");
    expect(hint()!.querySelectorAll("button")).toHaveLength(1);
    expect(document.activeElement).toBe(document.body);
    expect(await axeViolations(container.ownerDocument.body)).toEqual([]);
  });

  test("without a title the body names the hint", async () => {
    render(<Page id={nextId()} />);
    await waitFor(() => expect(hint()).not.toBeNull());
    expect(hint()!.getAttribute("aria-labelledby")).toBe($('[data-slot="first-use-hint-body"]')!.id);
  });

  test("the dismiss button closes it for good: remembered under its id, never shown again", async () => {
    const id = nextId();
    const onDismiss = vi.fn();
    render(<Page id={id} onDismiss={onDismiss} />);
    await waitFor(() => expect(hint()).not.toBeNull());
    await click(dismiss());
    await waitFor(() => expect(hint()).toBeNull());
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(firstUseHintKey(id))).not.toBeNull();
    cleanup();
    render(<Page id={id} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hint()).toBeNull();
    target().focus();
    await click(target());
    expect(hint()).toBeNull();
  });

  test("Escape closes it and remembers", async () => {
    const id = nextId();
    render(<Page id={id} />);
    await waitFor(() => expect(hint()).not.toBeNull());
    await key("Escape", document.body);
    await waitFor(() => expect(hint()).toBeNull());
    expect(firstUseHintDismissed(id)).toBe(true);
  });

  test("a press outside closes it and remembers", async () => {
    const id = nextId();
    render(<Page id={id} />);
    await waitFor(() => expect(hint()).not.toBeNull());
    await press($$("button").find((b) => b.textContent === "Outside")!);
    await waitFor(() => expect(hint()).toBeNull());
    expect(firstUseHintDismissed(id)).toBe(true);
  });

  test("a hint with another id still shows; focusing the target opens nothing", async () => {
    render(<Page id={nextId()} />);
    await waitFor(() => expect(hint()).not.toBeNull());
    expect(target().getAttribute("aria-haspopup")).toBeNull();
    expect(target().getAttribute("aria-expanded")).toBeNull();
  });

  test("storage refused (private mode): it still closes, and stays closed in this page", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const id = nextId();
    render(<Page id={id} />);
    await waitFor(() => expect(hint()).not.toBeNull());
    await click(dismiss());
    await waitFor(() => expect(hint()).toBeNull());
    cleanup();
    render(<Page id={id} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hint()).toBeNull();
  });

  test("honours reduced motion", async () => {
    render(<Page id={nextId()} />);
    await waitFor(() => expect(hint()).not.toBeNull());
    expect(honoursReducedMotion([hint()!])).toEqual([]);
  });

  test("the stress content (Vietnamese, a long word, a body cut at 5 lines) is token-only and has no axe violations", async () => {
    render(<FirstUseHintStress />);
    await waitFor(() => expect($$('[data-slot="first-use-hint"]')).toHaveLength(2));
    expect((await checkClasses(classesIn(document.body))).errors).toEqual([]);
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
