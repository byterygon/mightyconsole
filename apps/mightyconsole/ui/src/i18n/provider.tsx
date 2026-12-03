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
    loading: t(($) => $.loading),
    noResults: t(($) => $.noResults),
    clear: t(($) => $.clear),
    copy: t(($) => $.copy),
    copied: t(($) => $.copied),
    lines: (count) => t(($) => $.lines, { count }),
    resizeHeight: t(($) => $.resizeHeight),
    matchOf: (index, total) => t(($) => $.matchOf, { index, total }),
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
