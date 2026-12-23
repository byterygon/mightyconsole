/**
 * The text on a light brand's compound fills when the theme brings its own fill. The engine's values
 * (steps 11 and 12 with step 1 on them) fit each other, not a mid-tone fill the theme chose: dark ink
 * may read there where the near-white step 1 does not. Pure; runs in the browser.
 */
import { wcagContrast } from "./color/index.js";
import type { ColorValue, Token, TokenSet, TokenValue } from "./model.js";
import { paint, resolve } from "./resolve.js";
import { isPlainObject } from "./util.js";

const FILL = "color.accent.compound";
const TEXT = "color.accent.compound-fg";
const FILLS = [FILL, `${FILL}-hover`, `${FILL}-active`];
/** What a brand that is not light has in light. The press is step 11 for both. */
const ORDINARY: Readonly<Record<string, string>> = { [`${FILL}-hover`]: "{color.brand.10}", [TEXT]: "{color.brand.contrast}" };

/**
 * Gives the parts the theme leaves alone their ordinary light values, when it overrides the compound
 * fill in light, the derived text misses the contrast target there and the ordinary one reads better.
 */
export function fitCompoundText(set: TokenSet, tokens: Map<string, Token>, overrides: Readonly<Record<string, unknown>>): void {
  const own = (path: string) => {
    const input = overrides[path];
    return input !== undefined && (!isPlainObject(input) || "light" in input);
  };
  if (!own(FILL) || own(TEXT)) return;
  const derived = lowestContrast(set);
  if (derived === undefined || derived >= set.contrast.text) return;
  const before = Object.keys(ORDINARY).filter((path) => !own(path)).map((path) => tokens.get(path)!);
  for (const token of before) tokens.set(token.path, { ...token, modes: { ...token.modes, light: ORDINARY[token.path] as TokenValue } });
  if ((lowestContrast(set) ?? 0) <= derived) for (const token of before) tokens.set(token.path, token);
}

/** The lowest WCAG ratio of the text on the three fills in light; undefined when a value does not resolve. */
function lowestContrast(set: TokenSet): number | undefined {
  const [text, ...fills] = [TEXT, ...FILLS].map((path) => {
    const found = resolve(set, path, { theme: "light", density: "comfortable" });
    return found.ok ? paint(found.value as ColorValue) : undefined;
  });
  if (!text || fills.some((fill) => !fill)) return undefined;
  return Math.min(...fills.map((fill) => wcagContrast(text, fill!)));
}
