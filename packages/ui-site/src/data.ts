// What the pages are made of. generate/data.ts reads it from the manifests, the examples, the
// registry and docs/design/guidelines.md at build time; vite.config.ts serves it as this module.
import generated from "virtual:byterygon-ui-site";

export interface PropDoc {
  readonly name: string;
  readonly type: string;
  readonly default?: string | number | boolean | null;
  readonly description: string;
  readonly deprecated?: string;
}

export interface StateDoc {
  readonly name: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly description: string;
}

export interface ExampleDoc {
  /** The name of the export in the example file. */
  readonly id: string;
  readonly code: string;
}

export type ExampleKind = "minimal" | "realistic";

export interface ComponentDoc {
  readonly name: string;
  readonly title: string;
  readonly group: string;
  readonly order: number;
  /** The "Use for" and "Rules" columns of the guidelines' component table; null without a row. */
  readonly use: string | null;
  readonly rules: string | null;
  readonly description: string;
  readonly usage: readonly string[];
  /** "for X use Y" of the manifest's usage text. */
  readonly others: readonly { readonly need: string; readonly use: string }[];
  /** Rows of `SiteData.choices` that name the component. */
  readonly choices: readonly number[];
  readonly base: string | null;
  readonly deps: readonly string[];
  /** The registry items an install brings along; null for a package that is not in the registry. */
  readonly items: readonly string[] | null;
  readonly variants: Readonly<Record<string, readonly string[]>>;
  readonly states: readonly StateDoc[];
  readonly props: readonly PropDoc[];
  readonly parts: readonly { readonly name: string; readonly description: string }[];
  readonly popup: boolean;
  readonly keyboard: readonly string[];
  readonly access: readonly string[];
  readonly examples: Readonly<Record<ExampleKind, ExampleDoc>>;
  /** The minimal example is the bare component, so a variant or a state is that example with one property changed. */
  readonly vary: boolean;
}

export interface RuleSection {
  readonly id: string;
  readonly title: string;
  readonly html: string;
}

export interface RuleChapter {
  readonly id: string;
  readonly title: string;
  readonly subs: readonly RuleSection[];
}

export interface SiteData {
  readonly components: readonly ComponentDoc[];
  readonly groups: readonly string[];
  readonly choices: readonly { readonly need: string; readonly use: string; readonly not: string }[];
  readonly rules: readonly RuleChapter[];
  /** The table of patterns (§3): what each one is called and which content it is for. */
  readonly patterns: Readonly<Record<string, { readonly name: string; readonly content: string }>>;
  /** The files a block's install writes: its own code, by registry name. */
  readonly blockCode: Readonly<Record<string, string>>;
}

export const DATA: SiteData = generated;
export const COMPONENTS = new Map(DATA.components.map((c) => [c.name, c]));
export const BY_TITLE = new Map(DATA.components.map((c) => [c.title, c]));
export const RULES = new Map(DATA.rules.flatMap((chapter) => chapter.subs.map((sub) => [sub.id, { ...sub, chapter }] as const)));

/** The pattern's name, or the section's title. */
export const patternName = (id: string) => DATA.patterns[id]?.name ?? RULES.get(id)?.title ?? id;
