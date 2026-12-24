// The words of the Byterygon components, in the app's language (DOC-26 §3.8). An app that speaks
// more than English wraps its tree in UiStringsProvider with its own strings and the locale its
// numbers and dates are formatted in; without a provider every component reads exactly today's
// English. A component keeps its label props: a prop given wins, otherwise it reads `s` here.
// Plain strings and small functions only: no translation library comes into the components.
//
// A sentence with a value in it is one function of that value, so a language can order its words.
// A number comes formatted (`shown`), with the number itself first where the plural depends on it.
// Brands and key names (JSON, Base64, Shift+Enter, Home) are written by the components.
import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";

/** The words the components share. */
export interface UiStrings {
  /** A dialog's or a sheet's close button. */
  close: string;
  /** Closes a message: an Alert, a Toast. */
  dismiss: string;
  /** A busy indicator's name. */
  loading: string;
  /** A tree row still loading. */
  loadingMore: string;
  retry: string;
  /** An empty list of suggestions. */
  noResults: string;
  /** An empty Tree or Timeline. */
  nothingToShow: string;
  /** A find or a log search that found nothing. */
  noMatches: string;
  /** Clears a field. */
  clear: string;
  /** Clears all the chosen values. */
  clearAll: string;
  clearSearch: string;
  clearFile: string;
  /** Removes a chip or a tag with no name of its own. */
  remove: string;
  /** Removes a named chip or tag. */
  removeNamed(label: string): string;
  /** The handle that makes a viewer taller or shorter. */
  resizeHeight: string;
  /** The handle between two panels. */
  resize: string;
  /** Copies a block of text. */
  copy: string;
  /** Said once the text was copied. */
  copied: string;
  copyCode: string;
  /** A code region with no name of its own. */
  codeRegion: string;
  copiedToClipboard: string;
  /** "12 lines". */
  lines(count: number, shown: string): string;
  /** "3 of 12": a search match among all of them. */
  matchOf(index: string, total: string): string;

  breadcrumb: string;
  morePlaces: string;
  chooseDate: string;
  chooseDates: string;

  chartNoData: string;
  /** Said after a chart's name: what kind of thing it is. */
  chartRole: string;
  chartLegend: string;
  /** One series' range: "Errors: from 1 to 9". */
  chartSeries(label: string, from: string, to: string): string;
  /** The text under a chart with many points; `series` is the series' ranges joined by ". ". */
  chartPoints(count: number, shown: string, series: string): string;
  /** A sparkline's name with no values. */
  chartEmpty(label: string): string;
  chartSparkline(label: string, from: string, to: string, lowest: string, highest: string): string;

  jsonEditor: string;
  yamlEditor: string;
  protobufEditor: string;
  textEditor: string;
  jqEditor: string;
  codeEditor: string;
  sqlEditor: string;
  /** The editors' own actions in Monaco's menus. */
  submit: string;
  runSelection: string;

  commandPlaceholder: string;
  noCommands: string;
  commandPalette: string;

  chooseFile: string;
  noFile: string;
  /** Before the Choose file button: "Drop a file here, or". */
  dropFile: string;

  graph: string;
  graphRole: string;
  noNodes: string;
  /** Names the text list of a graph's edges. */
  graphEdges(label: string): string;
  graphEdge(from: string, to: string): string;
  graphConditionalEdge(from: string, to: string): string;
  graphRunning(node: string): string;
  graphDone(node: string): string;
  diagram: string;
  diagramRole: string;
  /** Names the diagram's own controls (zoom, fit and the app's). */
  diagramTools: string;
  zoom: string;
  zoomIn: string;
  zoomOut: string;
  /** Fits the whole drawing or range in view. */
  fit: string;
  fitEverything: string;

  /** A HexView's name. */
  bytes: string;
  noBytes: string;
  zeroBytes: string;
  /** The text column of one row. */
  hexText(text: string): string;
  bytesSelected(selected: number, total: number, from: string): string;
  /** "12 bytes, at 0x1f". */
  bytesAt(count: number, at: string): string;
  copyHex: string;
  copyText: string;

  jsonInvalid: string;
  jsonCopiedFormatted: string;
  jsonCopiedMinified: string;
  jsonCopiedValue: string;
  jsonCopiedPath: string;
  jsonCopiedKey: string;
  jsonExpandCapped(shown: string, total: string): string;
  /** Names a viewer's toolbar. */
  toolsFor(label: string): string;
  copyTheValue: string;
  copyFormatted: string;
  copyMinified: string;
  expandAll: string;
  collapseAll: string;
  expandToDepth: string;
  depth: string;
  levels(count: number): string;
  notWrappedAbove(shown: string): string;
  wrapLongLines: string;
  wrapLines: string;
  find: string;
  /** The find button's tooltip, with its key. */
  findWithKey(key: string): string;
  /** Names the Tree or Text switch. */
  view: string;
  tree: string;
  text: string;
  findIn(label: string): string;
  findKeyOrValue: string;
  findInText: string;
  previousMatch: string;
  nextMatch: string;
  matchCase: string;
  closeFind: string;
  /** A tooltip with the key that does the same: "Next match (Enter)". */
  withKey(action: string, key: string): string;
  copyValue: string;
  copyPath: string;
  copyKey: string;

  keyNeeded: string;
  duplicateKey: string;
  badBase64: string;
  /** KeyValueEditor's columns, its add button and its empty list. */
  key: string;
  value: string;
  add: string;
  keyValuePairs: string;
  none: string;
  /** The encoding of a plain-text value. */
  encodingText: string;
  encodingOf(column: string, row: number): string;
  removeRow(row: number): string;
  useRow(row: number): string;

  log: string;
  noLogLines: string;
  searchLog: string;
  previous: string;
  next: string;
  follow: string;
  download: string;
  /** The log's footer once it has dropped its oldest lines. */
  linesDropped(count: number, shown: string, dropped: string): string;

  decrease: string;
  increase: string;
  pagination: string;
  previousPage: string;
  nextPage: string;
  page(page: number): string;
  showPassword: string;
  sidebar: string;
  toggleSidebar: string;
  moreOptions: string;
  trendUp: string;
  trendDown: string;
  trendNone: string;
  progress: string;
  stepCompleted: string;
  stepCurrent: string;
  stepUpcoming: string;
  stepFailed: string;

  moreTabs: string;
  closeTab: string;
  /** A count there is more of: "at least 50 runs". */
  atLeast(counted: string): string;

  terminal: string;
  terminalLoading: string;
  terminalFailed(reason: string): string;

  wholeRange: string;
  selectedItem: string;
  /** How the keyboard moves a Timeline. */
  timelineHelp: string;
  axis: string;
  clock: string;
  sinceStart: string;
  now(time: string): string;
  /** A Timeline item's name: what it is, its status (one of the six below) and how long it took. */
  timelineItem(label: string, status: string, duration: string): string;
  statusRunning: string;
  statusSuccess: string;
  statusDanger: string;
  statusWarning: string;
  statusInfo: string;
  statusNeutral: string;

  notifications: string;
}

const plural = (count: number, shown: string, one: string, many: string) => `${shown} ${count === 1 ? one : many}`;

/** Today's English. */
export const DEFAULT_UI_STRINGS: UiStrings = {
  close: "Close",
  dismiss: "Dismiss",
  loading: "Loading",
  loadingMore: "Loading…",
  retry: "Retry",
  noResults: "No results.",
  nothingToShow: "No items",
  noMatches: "No matches",
  clear: "Clear",
  clearAll: "Clear all",
  clearSearch: "Clear search",
  clearFile: "Clear file",
  remove: "Remove",
  removeNamed: (label) => `Remove ${label}`,
  resizeHeight: "Resize height",
  resize: "Resize",
  copy: "Copy",
  copied: "Copied",
  copyCode: "Copy code",
  codeRegion: "Code",
  copiedToClipboard: "Copied to the clipboard",
  lines: (count, shown) => plural(count, shown, "line", "lines"),
  matchOf: (index, total) => `${index} of ${total}`,

  breadcrumb: "Breadcrumb",
  morePlaces: "More places",
  chooseDate: "Choose date",
  chooseDates: "Choose dates",

  chartNoData: "No data",
  chartRole: "chart",
  chartLegend: "Legend",
  chartSeries: (label, from, to) => `${label}: from ${from} to ${to}`,
  chartPoints: (_count, shown, series) => `${shown} points. ${series}.`,
  chartEmpty: (label) => `${label}: no data`,
  chartSparkline: (label, from, to, lowest, highest) => `${label}: from ${from} to ${to}, lowest ${lowest}, highest ${highest}`,

  jsonEditor: "JSON editor",
  yamlEditor: "YAML editor",
  protobufEditor: "Protobuf editor",
  textEditor: "Text editor",
  jqEditor: "jq editor",
  codeEditor: "Code editor",
  sqlEditor: "SQL editor",
  submit: "Apply",
  runSelection: "Run selection or statement",

  commandPlaceholder: "Type a command",
  noCommands: "No matching commands",
  commandPalette: "Command palette",

  chooseFile: "Choose file",
  noFile: "No file chosen",
  dropFile: "Drop a file here, or",

  graph: "Graph",
  graphRole: "graph",
  noNodes: "No nodes to draw.",
  graphEdges: (label) => `${label}: edges`,
  graphEdge: (from, to) => `${from} to ${to}`,
  graphConditionalEdge: (from, to) => `${from} to ${to} (conditional)`,
  graphRunning: (node) => `${node}, running`,
  graphDone: (node) => `${node}, done`,
  diagram: "Diagram",
  diagramRole: "diagram",
  diagramTools: "Diagram tools",
  zoom: "Zoom",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fit: "Fit",
  fitEverything: "Fit everything",

  bytes: "Bytes",
  noBytes: "No bytes",
  zeroBytes: "0 bytes",
  hexText: (text) => `text: ${text}`,
  bytesSelected: (selected, total, from) => `${selected} of ${total} bytes selected, from ${from}`,
  bytesAt: (count, at) => `${plural(count, String(count), "byte", "bytes")}, at ${at}`,
  copyHex: "Copy hex",
  copyText: "Copy text",

  jsonInvalid: "Incorrect JSON:",
  jsonCopiedFormatted: "Copied the value, formatted",
  jsonCopiedMinified: "Copied the value, minified",
  jsonCopiedValue: "Copied the value",
  jsonCopiedPath: "Copied the path",
  jsonCopiedKey: "Copied the key",
  jsonExpandCapped: (shown, total) => `Opened ${shown} of ${total} rows. The rest stay collapsed.`,
  toolsFor: (label) => `${label} tools`,
  copyTheValue: "Copy the value",
  copyFormatted: "Copy formatted",
  copyMinified: "Copy minified",
  expandAll: "Expand all",
  collapseAll: "Collapse all",
  expandToDepth: "Expand to depth",
  depth: "Depth",
  levels: (count) => plural(count, String(count), "level", "levels"),
  notWrappedAbove: (shown) => `Lines are not wrapped above ${shown} lines`,
  wrapLongLines: "Wrap long lines",
  wrapLines: "Wrap lines",
  find: "Find",
  findWithKey: (key) => `Find (${key})`,
  view: "View",
  tree: "Tree",
  text: "Text",
  findIn: (label) => `Find in ${label}`,
  findKeyOrValue: "Find a key or a value",
  findInText: "Find in the text",
  previousMatch: "Previous match",
  nextMatch: "Next match",
  matchCase: "Match case",
  closeFind: "Close find",
  withKey: (action, key) => `${action} (${key})`,
  copyValue: "Copy value",
  copyPath: "Copy path",
  copyKey: "Copy key",

  keyNeeded: "A key is needed",
  duplicateKey: "Duplicate key",
  badBase64: "Incorrect base64",
  key: "Key",
  value: "Value",
  add: "Add",
  keyValuePairs: "Key and value pairs",
  none: "None",
  encodingText: "Text",
  encodingOf: (column, row) => `Encoding of ${column.toLowerCase()} ${row}`,
  removeRow: (row) => `Remove row ${row}`,
  useRow: (row) => `Use row ${row}`,

  log: "Log",
  noLogLines: "No log lines yet.",
  searchLog: "Search the log",
  previous: "Previous",
  next: "Next",
  follow: "Follow",
  download: "Download",
  linesDropped: (count, shown, dropped) => `${plural(count, shown, "line", "lines")}, ${dropped} older dropped`,

  decrease: "Decrease",
  increase: "Increase",
  pagination: "Pagination",
  previousPage: "Previous page",
  nextPage: "Next page",
  page: (page) => `Page ${page}`,
  showPassword: "Show password",
  sidebar: "Sidebar",
  toggleSidebar: "Toggle sidebar",
  moreOptions: "More options",
  trendUp: "Up",
  trendDown: "Down",
  trendNone: "No change",
  progress: "Progress",
  stepCompleted: "completed",
  stepCurrent: "current step",
  stepUpcoming: "not started",
  stepFailed: "failed",

  moreTabs: "More tabs",
  closeTab: "Close tab",
  atLeast: (counted) => `at least ${counted}`,

  terminal: "Terminal",
  terminalLoading: "Loading the terminal…",
  terminalFailed: (reason) => `Unable to load the terminal: ${reason}`,

  wholeRange: "Whole range",
  selectedItem: "Selected item",
  timelineHelp: "Plus and minus zoom, left and right arrows pan, Home fits everything.",
  axis: "Axis",
  clock: "Clock",
  sinceStart: "Since start",
  now: (time) => `now ${time}`,
  timelineItem: (label, status, duration) => `${label}, ${status}, ${duration}`,
  statusRunning: "running",
  statusSuccess: "success",
  statusDanger: "danger",
  statusWarning: "warning",
  statusInfo: "info",
  statusNeutral: "neutral",

  notifications: "Notifications",
};

export interface UiStringsValue {
  /** The locale numbers and dates are formatted in; `undefined` leaves each component's own. */
  locale: string | undefined;
  s: UiStrings;
}

const UiStringsContext = createContext<UiStringsValue>({ locale: undefined, s: DEFAULT_UI_STRINGS });

export interface UiStringsProviderProps {
  /** The app's words; any left out stay English. */
  strings?: Partial<UiStrings>;
  locale?: string;
  children?: ReactNode;
}

export function UiStringsProvider({ strings, locale, children }: UiStringsProviderProps) {
  const value = useMemo<UiStringsValue>(() => ({ locale, s: { ...DEFAULT_UI_STRINGS, ...strings } }), [strings, locale]);
  return createElement(UiStringsContext.Provider, { value }, children);
}

/** The words and the format locale of the nearest provider, or English. */
export function useUiStrings(): UiStringsValue {
  return useContext(UiStringsContext);
}
