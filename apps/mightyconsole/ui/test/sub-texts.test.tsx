// Shorter sub-texts (TSK-163, feedback 4): a form field or a dialog shows one short line of
// sub-text at most, and the rest sits behind an info icon (InfoHint, HintLabel). The guard reads
// the source: the fixed words of every FieldDescription, DialogDescription, SheetDescription and
// AlertDialogDescription, with what an InfoHint holds left out, must fit the limit of its kind.
// Words built at run time (names, counts) are not measured; the screens' walk checks those by eye.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { HintLabel } from "@/app/form-parts";
import { Field, FieldDescription } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cleanup, render } from "./support/render";

afterEach(cleanup);

const SRC = join(import.meta.dirname, "..", "src");

/**
 * Characters of fixed text per kind: about one line of caption-1 in a field (a sheet's column is
 * about 400 px), one line of body-1 under a dialog's title. A destructive confirmation keeps what
 * it destroys in view, so it may take two lines; its why goes behind the icon.
 */
const LIMITS = { FieldDescription: 64, DialogDescription: 80, SheetDescription: 80, AlertDialogDescription: 120 } as const;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "gen" || path.endsWith(join("components", "ui")) ? [] : sources(path);
    return entry.name.endsWith(".tsx") && !entry.name.includes(".test.") ? [path] : [];
  });
}

/** The fixed pieces of text in a JSX body: text between tags and the literal parts of strings. */
function fixedPieces(body: string): string[] {
  const visible = body.replace(/<InfoHint\b[\s\S]*?<\/InfoHint>/g, "");
  const pieces: string[] = [];
  // String literals, a template's literal parts split at its ${…}.
  for (const m of visible.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    if (m[1] !== undefined) pieces.push(m[1]);
    else pieces.push(...m[2]!.split(/\$\{[^}]*\}/));
  }
  // JSX text: what is left outside braces and tags.
  let depth = 0;
  let text = "";
  for (const ch of visible) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (depth === 0) text += ch;
  }
  pieces.push(...text.replace(/<[^>]*>/g, "\n").split("\n"));
  return pieces.map((p) => p.replace(/\s+/g, " ").trim()).filter((p) => /[a-z]{2}/i.test(p));
}

describe("sub-texts stay short", () => {
  test("every description's fixed text fits one short line of its kind", () => {
    const tooLong: string[] = [];
    let seen = 0;
    let longest = 0;
    for (const file of sources(SRC)) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/<(FieldDescription|DialogDescription|SheetDescription|AlertDialogDescription)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
        const kind = m[1] as keyof typeof LIMITS;
        seen++;
        for (const piece of fixedPieces(m[2]!)) {
          if (kind === "FieldDescription") longest = Math.max(longest, piece.length);
          if (piece.length > LIMITS[kind]) {
            const line = source.slice(0, m.index).split("\n").length;
            tooLong.push(`${relative(SRC, file)}:${line} ${kind} (${piece.length} > ${LIMITS[kind]}): ${piece}`);
          }
        }
      }
    }
    // It read the app's descriptions (about 200), and the longest field line is near the limit.
    expect(seen).toBeGreaterThan(150);
    expect(longest).toBeGreaterThan(40);
    expect(tooLong, "move the rest behind an InfoHint (HintLabel beside a field's label)").toEqual([]);
  });

  test("a description passed as a prop (a confirmation's, a setting's) fits two lines", () => {
    const tooLong: string[] = [];
    for (const file of sources(SRC)) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/\bdescription="([^"]*)"/g)) {
        if (m[1]!.length > LIMITS.AlertDialogDescription) tooLong.push(`${relative(SRC, file)}:${source.slice(0, m.index).split("\n").length} (${m[1]!.length}): ${m[1]}`);
      }
    }
    expect(tooLong).toEqual([]);
  });

  test("the guard measures what shows and skips what the hint holds", () => {
    expect(fixedPieces(`Short line.{" "}<InfoHint label="x">${"long ".repeat(40)}</InfoHint>`)).toEqual(["Short line."]);
    expect(fixedPieces('{n > 0 ? `${n} left over here` : "None"}')).toEqual(["left over here", "None"]);
  });
});

describe("HintLabel", () => {
  test("puts the info icon beside the label, not inside it, and the hint describes the control", () => {
    const { container } = render(
      <Field>
        <HintLabel hint="Temporal Cloud: your-namespace.a1b2c.tmprl.cloud:7233.">Address</HintLabel>
        <Input />
        <FieldDescription>The frontend's host:port.</FieldDescription>
      </Field>,
    );
    const label = container.querySelector("label")!;
    expect(label.textContent).toBe("Address");
    expect(label.querySelector("button")).toBeNull();
    const icon = container.querySelector<HTMLButtonElement>('[data-slot="info-hint"]')!;
    expect(icon.getAttribute("aria-label")).toBe("About Address");
    const input = container.querySelector("input")!;
    const described = (input.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);
    expect(described).toEqual(expect.arrayContaining(["The frontend's host:port.", "Temporal Cloud: your-namespace.a1b2c.tmprl.cloud:7233."]));
  });
});
