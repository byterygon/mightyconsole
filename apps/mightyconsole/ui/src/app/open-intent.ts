// Where a place opens (DOC-21 §3.2.1, Open question 68 (e), (l)): every place opens the same way,
// from a tree node, a list row, a link in a page, a breadcrumb segment, a palette entry or the New
// tab page. A plain click is a step in the tab one is in; Ctrl or Cmd + click and the middle button
// open a new tab behind it; Ctrl or Cmd + Shift + click opens it in front; Shift + click opens a
// new browser tab or window.

/** What an event says about where a place opens. */
export type OpenIntent = "here" | "background" | "front" | "browser";

/** The keys and button of a click or a key press, as much as an event gives. */
export interface IntentEvent {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  button?: number;
}

export function openIntent(event: IntentEvent | null | undefined): OpenIntent {
  if (!event) return "here";
  const mod = event.ctrlKey === true || event.metaKey === true;
  if (mod && event.shiftKey === true) return "front";
  if (mod || event.button === 1) return "background";
  if (event.shiftKey === true) return "browser";
  return "here";
}

/** Whether an intent asks for another tab: anything but a step here. */
export const wantsNewTab = (event: IntentEvent | null | undefined): boolean => openIntent(event) !== "here";

/**
 * Whether the app offers a new browser tab or window (Open in new browser tab, Shift + click).
 * Off until each browser window keeps its own tabs (TSK-194 batch 4, Open question 68 (h) to (k)):
 * a second window on the one shared tab set would restore every tab and overwrite the first's.
 * Meanwhile the browser intent opens an app tab in front.
 */
export const BROWSER_TABS = false;
