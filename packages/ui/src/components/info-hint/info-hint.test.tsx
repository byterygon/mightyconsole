import { afterEach, describe, expect, test } from "vitest";
import { createRef, useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../alert-dialog/alert-dialog";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../dialog/dialog";
import { Field, FieldDescription, FieldLabel } from "../field/field";
import { Input } from "../input/input";
import { $, $$, click, focus, honoursReducedMotion, hover, key, unhover, waitFor, zLayer } from "../../../test/interact.ts";
import { act, axeViolations, cleanup, render } from "../../../test/render.tsx";
import { InfoHint } from "./info-hint";

afterEach(cleanup);

const HINT = "Checked every time anything connects to this host.";

function Example({ onSubmit = () => {} }: { onSubmit?: () => void }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Field>
        <div>
          <FieldLabel>Host key</FieldLabel>
          <InfoHint label="About Host key" delay={0} closeDelay={0}>
            {HINT}
          </InfoHint>
        </div>
        <Input />
        <FieldDescription>Trusted.</FieldDescription>
      </Field>
    </form>
  );
}

/** A finger's tap: touch pointer events, then the click the browser sends after them. */
async function tap(element: Element) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "touch" }));
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, button: 0, pointerType: "touch" }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  });
}

const icon = () => $<HTMLButtonElement>('[data-slot="info-hint"]')!;
const popup = () => $('[data-slot="info-hint-content"]');
const describedBy = (element: Element) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "");

describe("InfoHint", () => {
  test("the icon is a named button that never submits the form; the hint is closed at first", async () => {
    let submitted = 0;
    const { container } = render(<Example onSubmit={() => submitted++} />);
    expect(icon().tagName).toBe("BUTTON");
    expect(icon().getAttribute("type")).toBe("button");
    expect(icon().getAttribute("aria-label")).toBe("About Host key");
    expect(icon().getAttribute("aria-expanded")).toBe("false");
    expect(popup()).toBeNull();
    await click(icon());
    expect(submitted).toBe(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  test("the text stays in the DOM: the icon and the field's control name it in aria-describedby", () => {
    render(<Example />);
    expect(describedBy(icon())).toEqual([HINT]);
    // The control hears the visible line and the hint, as it heard the whole sub-text before.
    const input = $<HTMLInputElement>("input")!;
    expect(describedBy(input)).toEqual(expect.arrayContaining(["Trusted.", HINT]));
    // The copy is visually hidden, not hidden from assistive technology.
    const copy = $('[data-slot="info-hint-text"]')!;
    expect(copy.className).toContain("sr-only");
    expect(copy.getAttribute("aria-hidden")).toBeNull();
  });

  test("hovering the icon shows the hint and leaving hides it", async () => {
    render(<Example />);
    await hover(icon());
    await waitFor(() => expect(popup()).not.toBeNull());
    expect(popup()!.textContent).toBe(HINT);
    await unhover(icon());
    await waitFor(() => expect(popup()).toBeNull());
  });

  test("a tap toggles it, so it works without hover", async () => {
    render(<Example />);
    await tap(icon());
    await waitFor(() => expect(popup()).not.toBeNull());
    expect(icon().getAttribute("aria-expanded")).toBe("true");
    await tap(icon());
    await waitFor(() => expect(popup()).toBeNull());
  });

  test("from the keyboard: Enter opens it, Escape closes it and focus returns to the icon", async () => {
    render(<Example />);
    await focus(icon());
    // A native button turns Enter and Space into a click with detail 0.
    await act(async () => {
      icon().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    });
    await waitFor(() => expect(popup()).not.toBeNull());
    await key("Escape", document.activeElement);
    await waitFor(() => expect(popup()).toBeNull());
    expect(document.activeElement).toBe(icon());
  });

  test("outside a Field the icon still names the text, and nothing else picks it up", () => {
    render(
      <p>
        One short line.
        <InfoHint label="More on routes">{HINT}</InfoHint>
      </p>,
    );
    expect(describedBy(icon())).toEqual([HINT]);
  });

  test("takes the icon's theme and density, at z.popover, and honours reduced motion", async () => {
    render(<Example />, { theme: "dark", density: "compact" });
    await click(icon());
    await waitFor(() => expect(popup()).not.toBeNull());
    const positioner = $('[data-slot="popover-positioner"]')!;
    expect(positioner.getAttribute("data-theme")).toBe("dark");
    expect(positioner.getAttribute("data-density")).toBe("compact");
    expect(zLayer(positioner)).toBe(500);
    expect(honoursReducedMotion($$("[data-slot^='info-hint'], [data-slot^='popover-']"))).toEqual([]);
  });
});

describe("a dialog whose description holds an InfoHint", () => {
  function WithHint({ initial }: { initial?: React.RefObject<HTMLInputElement | null> }) {
    return (
      <Dialog open>
        <DialogContent {...(initial ? { initialFocus: initial } : {})}>
          <DialogHeader>
            <DialogTitle>Add a connection</DialogTitle>
            <DialogDescription>
              Secrets are write-only. <InfoHint label="About secrets">{HINT}</InfoHint>
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <input aria-label="Name" />
            <input aria-label="Address" ref={initial} />
          </DialogBody>
        </DialogContent>
      </Dialog>
    );
  }

  test("opens with focus on its first control, not on the info icon", async () => {
    render(<WithHint />);
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Name"));
  });

  test("an explicit initialFocus still wins", async () => {
    const address = createRef<HTMLInputElement>();
    render(<WithHint initial={address} />);
    await waitFor(() => expect(document.activeElement).toBe(address.current));
  });

  test("a control the dialog's own code focuses keeps the focus", async () => {
    // As Move my profiles does: a click switches to a step whose effect focuses Stop.
    function Steps() {
      const [moving, setMoving] = useState(false);
      const stop = useRef<HTMLButtonElement>(null);
      useEffect(() => {
        if (moving) stop.current?.focus();
      }, [moving]);
      return (
        <Dialog open>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Move</DialogTitle>
              <DialogDescription>
                One line. <InfoHint label="About moving">{HINT}</InfoHint>
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              {moving ? (
                <button type="button" ref={stop}>
                  Stop
                </button>
              ) : (
                <button type="button" onClick={() => setMoving(true)}>
                  Move
                </button>
              )}
            </DialogBody>
          </DialogContent>
        </Dialog>
      );
    }
    render(<Steps />);
    await click($$("button").find((b) => b.textContent === "Move")!);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(document.activeElement?.textContent).toBe("Stop");
  });

  test("an alert dialog opens on Cancel, not on the icon", async () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the route?</AlertDialogTitle>
            <AlertDialogDescription>
              Its profiles then show Route missing. <InfoHint label="About deleting">{HINT}</InfoHint>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Cancel"));
  });
});
