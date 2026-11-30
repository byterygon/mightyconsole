// The pseudo-language check (DOC-26 §3.12): the words of a screen that are not inside a message.
import { outsidePseudo } from "@/i18n/pseudo";

/**
 * Words on a screen that are not in a message: its text and accessible names with the bracketed
 * messages taken out, less the fixture data and the words the screen shows from parts not yet
 * converted (each listed with the task that converts it).
 */
export function leftovers(root: Element, allowed: readonly string[]): string[] {
  const skipped = (el: Element | null) => el !== null && el.closest(NOT_CHECKED) !== null && el.closest(APP_OWNED) === null;
  // Text node by node, so words of two elements do not run together.
  const texts: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (skipped(node.parentElement)) continue;
    texts.push(node.textContent ?? "");
  }
  const parts = [texts.join("\n")];
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (skipped(el)) continue;
    for (const name of ["aria-label", "title", "placeholder", "alt"]) {
      const value = el.getAttribute(name);
      if (value) parts.push(value);
    }
  }
  const words = new Set<string>();
  for (const part of parts) for (const word of outsidePseudo(part).match(/[\p{L}][\p{L}\p{N}_.-]*/gu) ?? []) if (!allowed.includes(word)) words.add(word);
  return [...words].sort();
}

/**
 * Parts of a screen whose words are not the app's own: the records' data (the grid's cells and
 * column headers, a JSON value's tree and text, a hex dump), and the chrome of packages/ui
 * components that TSK-175 converts through ui-strings: JsonViewer's toolbar (Copy, Expand all,
 * Collapse all, Depth, Find, Tree | Text, "<label> tools"), its Find bar, HexView's footer.
 */
const NOT_CHECKED = [
  "[role=gridcell]",
  "[role=columnheader]:not(.bdg-corner)",
  '[data-slot="json-viewer-tree"]',
  '[data-slot="code-block-scroller"]',
  '[data-slot="hex-view-grid"]',
  '[data-slot="json-viewer-toolbar"]',
  '[data-slot="json-viewer-find"]',
  '[data-slot="hex-view-footer"]',
].join(", ");

/** The app's own controls placed inside those parts (the Query button in JsonViewer's toolbar). */
const APP_OWNED = '[data-testid="value-query"]';

/**
 * Words the screens show from parts other tasks convert. Each follow-up removes its own entries.
 * - "editor": CodeEditor's built-in name of the jq field's Monaco ("jq editor"), packages/ui (TSK-175).
 * - "None": KeyValueEditor's empty list of headers, packages/ui (TSK-175).
 * - "Show password": PasswordInput's toggle; "Clear search": SearchInput's clear button;
 *   "Increase", "Decrease": NumberInput's steppers; all packages/ui (TSK-175).
 */
export const NOT_YET = ["editor", "None", "Show", "password", "Clear", "search", "Increase", "Decrease"];

/** Fixture data and machine words every screen may show: the profile, the payloads, codec names, keys. */
export const DATA = ["lab", "hello", "from", "echo", "id", "o-1", "o-2", "json", "JSON", "utf8", "Hex", "Base64", "MessagePack", "CBOR", "Avro", "Protobuf", "Schema", "jq", "Ctrl", "Enter", "Alt", "Shift", "D", "n", "orders.", "created", "value.total", "T00", "Z"];
