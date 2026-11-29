// The pseudo-language, for the tests only (DOC-26 §3.12): English with every message wrapped in
// ⟦ ⟧. Rendered on a converted screen, any text with letters outside the brackets that is not
// fixture data is a hard-coded string.
import type { PostProcessorModule } from "i18next";

export const PSEUDO_OPEN = "⟦";
export const PSEUDO_CLOSE = "⟧";

export const pseudo: PostProcessorModule = {
  type: "postProcessor",
  name: "pseudo",
  process: (value: string) => `${PSEUDO_OPEN}${value}${PSEUDO_CLOSE}`,
};

/** A text with the bracketed messages taken out: what is left was not translated. */
export function outsidePseudo(text: string): string {
  let out = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === PSEUDO_OPEN) depth += 1;
    else if (ch === PSEUDO_CLOSE) depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out;
}
