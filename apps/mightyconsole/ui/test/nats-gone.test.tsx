// The "no longer exists" state after a delete made here (TSK-366): the focus is not lost with the dialog.
import { afterEach, expect, test, vi } from "vitest";
import { Gone } from "@/tools/nats/parts";
import { byRole, cleanup, render } from "./support/render";

afterEach(() => {
  cleanup();
  document.querySelector("[role=alertdialog]")?.remove();
  vi.useRealTimers();
});

const dialog = () => {
  const el = document.createElement("div");
  el.setAttribute("role", "alertdialog");
  document.body.append(el);
  return el;
};

test("once the dialog is closed the way back has the focus it lost", () => {
  vi.useFakeTimers();
  const open = dialog();
  render(<Gone name="ORDERS" onBack={() => {}} />);
  vi.advanceTimersByTime(300);
  expect(document.activeElement).toBe(document.body);
  open.remove();
  vi.advanceTimersByTime(100);
  expect(document.activeElement).toBe(byRole("button", "Back to the list"));
});

test("deleted elsewhere, with no dialog: the focus stays where it is", () => {
  vi.useFakeTimers();
  render(<Gone name="ORDERS" onBack={() => {}} />);
  vi.advanceTimersByTime(3000);
  expect(document.activeElement).toBe(document.body);
});
