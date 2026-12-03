// The words of the Byterygon components, in the app's language (DOC-26 §3.8). An app that speaks
// more than English wraps its tree in UiStringsProvider with its own strings and the locale its
// numbers and dates are formatted in; without a provider every component reads exactly today's
// English. A component keeps its label props: a prop given wins, otherwise it reads `s` here.
// Plain strings and small functions only: no translation library comes into the components.
import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";

/** The words the components share. Counted ones are functions of the count. */
export interface UiStrings {
  /** A dialog's or a sheet's close button. */
  close: string;
  /** A busy indicator's name. */
  loading: string;
  /** An empty list of suggestions. */
  noResults: string;
  /** Clears a field. */
  clear: string;
  /** The handle that makes a viewer taller or shorter. */
  resizeHeight: string;
  /** Copies a block of text. */
  copy: string;
  /** Said once the text was copied. */
  copied: string;
  /** "12 lines". */
  lines(count: number): string;
  /** "3 of 12": a search match among all of them. */
  matchOf(index: number, total: number): string;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** Today's English. */
export const DEFAULT_UI_STRINGS: UiStrings = {
  close: "Close",
  loading: "Loading",
  noResults: "No results.",
  clear: "Clear",
  resizeHeight: "Resize height",
  copy: "Copy",
  copied: "Copied",
  lines: (count) => plural(count, "line", "lines"),
  matchOf: (index, total) => `${index.toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")}`,
};

export interface UiStringsValue {
  /** The locale numbers and dates are formatted in; `undefined` is the browser's. */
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
