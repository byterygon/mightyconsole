// A theme has two names: the free text a person reads and types ("Shop green, 2026"), and the name in
// its file, which allows only lower-case letters, digits and dashes and names every download. The
// second is made from the first. The free text is kept beside the theme in this browser; the file and
// the link hold only the file name, so opened elsewhere the theme shows as `presetLabel` writes it.
import { THEME_NAME_PATTERN, presetLabel } from "@byterygon/design-tokens";

/** The file name for a typed name: "Cửa hàng xanh" -> "cua-hang-xanh". */
export function slugOf(label: string): string {
  const slug = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "my-theme" : slug;
}

/** What a theme file's name reads as; a name the pattern does not allow is shown as it is. */
export const labelOf = (name: string): string => (THEME_NAME_PATTERN.test(name) ? presetLabel(name) : name.trim() || "My theme");

/**
 * A free name: "Byterygon copy", then "Byterygon copy 2". Two names are the same when their file
 * names are, because the file name is what tells kept themes apart.
 */
export function freshLabel(label: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(slugOf));
  const [, stem = label, at = "1"] = /^(.*\S) (\d{1,3})$/.exec(label) ?? [];
  let out = label;
  for (let n = Number(at) + 1; used.has(slugOf(out)); n += 1) out = `${stem} ${n}`;
  return out;
}
