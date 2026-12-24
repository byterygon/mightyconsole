// The providers around every page (DOC-26 §3.2, §3.8): i18next for the app's own components, and
// ui-strings for the Byterygon components, built from the `ui` namespace with the format locale.
// A language change re-renders both; nothing reloads.
import type { i18n as I18n, TFunction } from "i18next";
import { useMemo, type ReactNode } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import type { GridLabels } from "@byterygon/data-grid";
import { UiStringsProvider, type UiStrings } from "@/lib/ui-strings";
import { formatLocaleOf, i18n as appI18n } from "./i18n";

/** The components' words in the UI's language. */
export function uiStringsFor(t: TFunction<"ui">): UiStrings {
  return {
    close: t(($) => $.close),
    dismiss: t(($) => $.dismiss),
    loading: t(($) => $.loading),
    loadingMore: t(($) => $.loadingMore),
    retry: t(($) => $.retry),
    noResults: t(($) => $.noResults),
    nothingToShow: t(($) => $.nothingToShow),
    noMatches: t(($) => $.noMatches),
    clear: t(($) => $.clear),
    clearAll: t(($) => $.clearAll),
    clearSearch: t(($) => $.clearSearch),
    clearFile: t(($) => $.clearFile),
    remove: t(($) => $.remove),
    removeNamed: (label) => t(($) => $.removeNamed, { label }),
    resizeHeight: t(($) => $.resizeHeight),
    resize: t(($) => $.resize),
    copy: t(($) => $.copy),
    copied: t(($) => $.copied),
    copyCode: t(($) => $.copyCode),
    codeRegion: t(($) => $.codeRegion),
    copiedToClipboard: t(($) => $.copiedToClipboard),
    lines: (count, shown) => t(($) => $.lines, { count, shown }),
    matchOf: (index, total) => t(($) => $.matchOf, { index, total }),
    breadcrumb: t(($) => $.breadcrumb),
    morePlaces: t(($) => $.morePlaces),
    chooseDate: t(($) => $.chooseDate),
    chooseDates: t(($) => $.chooseDates),
    chartNoData: t(($) => $.chartNoData),
    chartRole: t(($) => $.chartRole),
    chartLegend: t(($) => $.chartLegend),
    chartSeries: (label, from, to) => t(($) => $.chartSeries, { label, from, to }),
    chartPoints: (_count, shown, series) => t(($) => $.chartPoints, { shown, series }),
    chartEmpty: (label) => t(($) => $.chartEmpty, { label }),
    chartSparkline: (label, from, to, lowest, highest) => t(($) => $.chartSparkline, { label, from, to, lowest, highest }),
    jsonEditor: t(($) => $.jsonEditor),
    yamlEditor: t(($) => $.yamlEditor),
    protobufEditor: t(($) => $.protobufEditor),
    textEditor: t(($) => $.textEditor),
    jqEditor: t(($) => $.jqEditor),
    codeEditor: t(($) => $.codeEditor),
    sqlEditor: t(($) => $.sqlEditor),
    submit: t(($) => $.submit),
    runSelection: t(($) => $.runSelection),
    commandPlaceholder: t(($) => $.commandPlaceholder),
    noCommands: t(($) => $.noCommands),
    commandPalette: t(($) => $.commandPalette),
    chooseFile: t(($) => $.chooseFile),
    noFile: t(($) => $.noFile),
    dropFile: t(($) => $.dropFile),
    graph: t(($) => $.graph),
    graphRole: t(($) => $.graphRole),
    noNodes: t(($) => $.noNodes),
    graphEdges: (label) => t(($) => $.graphEdges, { label }),
    graphEdge: (from, to) => t(($) => $.graphEdge, { from, to }),
    graphConditionalEdge: (from, to) => t(($) => $.graphConditionalEdge, { from, to }),
    graphRunning: (node) => t(($) => $.graphRunning, { node }),
    graphDone: (node) => t(($) => $.graphDone, { node }),
    diagram: t(($) => $.diagram),
    diagramRole: t(($) => $.diagramRole),
    diagramTools: t(($) => $.diagramTools),
    zoom: t(($) => $.zoom),
    zoomIn: t(($) => $.zoomIn),
    zoomOut: t(($) => $.zoomOut),
    fit: t(($) => $.fit),
    fitEverything: t(($) => $.fitEverything),
    bytes: t(($) => $.bytes),
    noBytes: t(($) => $.noBytes),
    zeroBytes: t(($) => $.zeroBytes),
    hexText: (text) => t(($) => $.hexText, { text }),
    bytesSelected: (selected, total, from) => t(($) => $.bytesSelected, { selected, total, from }),
    bytesAt: (count, at) => t(($) => $.bytesAt, { count, at }),
    copyHex: t(($) => $.copyHex),
    copyText: t(($) => $.copyText),
    jsonInvalid: t(($) => $.jsonInvalid),
    jsonCopiedFormatted: t(($) => $.jsonCopiedFormatted),
    jsonCopiedMinified: t(($) => $.jsonCopiedMinified),
    jsonCopiedValue: t(($) => $.jsonCopiedValue),
    jsonCopiedPath: t(($) => $.jsonCopiedPath),
    jsonCopiedKey: t(($) => $.jsonCopiedKey),
    jsonExpandCapped: (shown, total) => t(($) => $.jsonExpandCapped, { shown, total }),
    toolsFor: (label) => t(($) => $.toolsFor, { label }),
    copyTheValue: t(($) => $.copyTheValue),
    copyFormatted: t(($) => $.copyFormatted),
    copyMinified: t(($) => $.copyMinified),
    expandAll: t(($) => $.expandAll),
    collapseAll: t(($) => $.collapseAll),
    expandToDepth: t(($) => $.expandToDepth),
    depth: t(($) => $.depth),
    levels: (count) => t(($) => $.levels, { count }),
    notWrappedAbove: (shown) => t(($) => $.notWrappedAbove, { shown }),
    wrapLongLines: t(($) => $.wrapLongLines),
    wrapLines: t(($) => $.wrapLines),
    find: t(($) => $.find),
    findWithKey: (key) => t(($) => $.findWithKey, { key }),
    view: t(($) => $.view),
    tree: t(($) => $.tree),
    text: t(($) => $.text),
    findIn: (label) => t(($) => $.findIn, { label }),
    findKeyOrValue: t(($) => $.findKeyOrValue),
    findInText: t(($) => $.findInText),
    previousMatch: t(($) => $.previousMatch),
    nextMatch: t(($) => $.nextMatch),
    matchCase: t(($) => $.matchCase),
    closeFind: t(($) => $.closeFind),
    withKey: (action, key) => t(($) => $.withKey, { action, key }),
    copyValue: t(($) => $.copyValue),
    copyPath: t(($) => $.copyPath),
    copyKey: t(($) => $.copyKey),
    keyNeeded: t(($) => $.keyNeeded),
    duplicateKey: t(($) => $.duplicateKey),
    badBase64: t(($) => $.badBase64),
    key: t(($) => $.key),
    value: t(($) => $.value),
    add: t(($) => $.add),
    keyValuePairs: t(($) => $.keyValuePairs),
    none: t(($) => $.none),
    encodingText: t(($) => $.encodingText),
    encodingOf: (column, row) => t(($) => $.encodingOf, { column: column.toLowerCase(), row }),
    removeRow: (row) => t(($) => $.removeRow, { row }),
    useRow: (row) => t(($) => $.useRow, { row }),
    log: t(($) => $.log),
    noLogLines: t(($) => $.noLogLines),
    searchLog: t(($) => $.searchLog),
    previous: t(($) => $.previous),
    next: t(($) => $.next),
    follow: t(($) => $.follow),
    download: t(($) => $.download),
    linesDropped: (count, shown, dropped) => t(($) => $.linesDropped, { count, shown, dropped }),
    decrease: t(($) => $.decrease),
    increase: t(($) => $.increase),
    pagination: t(($) => $.pagination),
    previousPage: t(($) => $.previousPage),
    nextPage: t(($) => $.nextPage),
    page: (page) => t(($) => $.page, { page }),
    showPassword: t(($) => $.showPassword),
    sidebar: t(($) => $.sidebar),
    toggleSidebar: t(($) => $.toggleSidebar),
    moreOptions: t(($) => $.moreOptions),
    trendUp: t(($) => $.trendUp),
    trendDown: t(($) => $.trendDown),
    trendNone: t(($) => $.trendNone),
    progress: t(($) => $.progress),
    stepCompleted: t(($) => $.stepCompleted),
    stepCurrent: t(($) => $.stepCurrent),
    stepUpcoming: t(($) => $.stepUpcoming),
    stepFailed: t(($) => $.stepFailed),
    moreTabs: t(($) => $.moreTabs),
    closeTab: t(($) => $.closeTab),
    atLeast: (counted) => t(($) => $.atLeast, { counted }),
    terminal: t(($) => $.terminal),
    terminalLoading: t(($) => $.terminalLoading),
    terminalFailed: (reason) => t(($) => $.terminalFailed, { reason }),
    wholeRange: t(($) => $.wholeRange),
    selectedItem: t(($) => $.selectedItem),
    timelineHelp: t(($) => $.timelineHelp),
    axis: t(($) => $.axis),
    clock: t(($) => $.clock),
    sinceStart: t(($) => $.sinceStart),
    now: (time) => t(($) => $.now, { time }),
    timelineItem: (label, status, duration) => t(($) => $.timelineItem, { label, status, duration }),
    statusRunning: t(($) => $.statusRunning),
    statusSuccess: t(($) => $.statusSuccess),
    statusDanger: t(($) => $.statusDanger),
    statusWarning: t(($) => $.statusWarning),
    statusInfo: t(($) => $.statusInfo),
    statusNeutral: t(($) => $.statusNeutral),
    notifications: t(($) => $.notifications),
  };
}

/** The data grid's words (it takes props, not a context: DOC-26 §3.8). */
export function gridLabelsFor(t: TFunction<"ui">): GridLabels {
  return {
    row: t(($) => $.grid.row),
    copyFailed: t(($) => $.grid.copyFailed),
    loaded: (count) => t(($) => $.grid.loaded, { count }),
    cancelled: (count) => t(($) => $.grid.cancelled, { count }),
    failed: (count) => t(($) => $.grid.failed, { count }),
    paused: (count) => t(($) => $.grid.paused, { count }),
    copied: (count, withHeaders) => (withHeaders ? t(($) => $.grid.copiedWithHeaders, { count }) : t(($) => $.grid.copied, { count })),
  };
}

/** The props a DataGrid takes in the UI's language. */
export function useGridWords(): { labels: GridLabels; locale: string } {
  const { t, i18n } = useTranslation("ui");
  const labels = useMemo(() => gridLabelsFor(t), [t]);
  return { labels, locale: formatLocaleOf(i18n.resolvedLanguage ?? i18n.language) };
}

function SharedWords({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation("ui");
  const lng = i18n.resolvedLanguage ?? i18n.language;
  const strings = useMemo(() => uiStringsFor(t), [t]);
  return (
    <UiStringsProvider strings={strings} locale={formatLocaleOf(lng)}>
      {children}
    </UiStringsProvider>
  );
}

export function I18nRoot({ instance = appI18n, children }: { instance?: I18n; children: ReactNode }) {
  return (
    <I18nextProvider i18n={instance}>
      <SharedWords>{children}</SharedWords>
    </I18nextProvider>
  );
}
