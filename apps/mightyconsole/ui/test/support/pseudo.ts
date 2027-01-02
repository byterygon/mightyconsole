// The pseudo-language check (DOC-26 §3.12): the words of a screen that are not inside a message.
import { outsidePseudo } from "@/i18n/pseudo";

/** Intl's en-GB months: which one a date shows depends on the day the tests run. */
const MONTHS = Array.from({ length: 12 }, (_, month) => new Intl.DateTimeFormat("en-GB", { month: "short" }).format(new Date(2026, month, 15)));

/**
 * Words on a screen that are not in a message: its text and accessible names with the bracketed
 * messages taken out, less the fixture data and the words the screen shows from parts not yet
 * converted (NOT_YET, each listed with the task that converts it).
 */
export function leftovers(root: Element, allowed: readonly string[]): string[] {
  const skipped = (el: Element | null) => el !== null && el.closest(NOT_CHECKED) !== null;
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
  for (const part of parts) for (const word of outsidePseudo(part).match(/[\p{L}][\p{L}\p{N}_.-]*/gu) ?? []) if (!allowed.includes(word) && !MONTHS.includes(word)) words.add(word);
  return [...words].sort();
}

/** Parts of a screen whose words are not the app's own: the records' data (the grid's cells and column headers, a JSON value's tree and text, a hex dump). */
const NOT_CHECKED = [
  "[role=gridcell]",
  "[role=columnheader]:not(.bdg-corner)",
  '[data-slot="json-viewer-tree"]',
  '[data-slot="code-block-scroller"]',
  '[data-slot="hex-view-grid"]',
].join(", ");

/** Words the screens show from parts other tasks convert. Each follow-up removes its own entries. */
export const NOT_YET: readonly string[] = [];

/** Fixture data and machine words every screen may show: the profile, the payloads, codec names, keys. */
export const DATA = ["lab", "hello", "from", "echo", "id", "o-1", "o-2", "json", "JSON", "utf8", "Hex", "Base64", "MessagePack", "CBOR", "Avro", "Protobuf", "Schema", "jq", "Ctrl", "Enter", "Alt", "Shift", "D", "n", "orders.", "created", "value.total", "T00", "Z"];
