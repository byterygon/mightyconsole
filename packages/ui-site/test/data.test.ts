// The generated pages: every component has one, nothing is missing, and the few texts written by
// hand here still agree with the files they lean on.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { blocks } from "@/blocks";
import { describe, expect, test } from "vitest";
import { validateManifest } from "../../ui/scripts/lib/manifest.ts";
import { GUIDELINES, exampleCode, returnsBare } from "../generate/data.ts";
import { AGAINST, NOT_IN_TABLE } from "../generate/groups.ts";
import { BY_TITLE, COMPONENTS, DATA, RULES } from "../src/data.ts";
import { DRAWN_RULES } from "../src/drawn-rules.tsx";
import { componentOf, exampleOf } from "../src/examples.ts";
import { find } from "../src/search.ts";

const packages = join(import.meta.dirname, "../..");
const guidelines = readFileSync(GUIDELINES, "utf8");
const oneLine = (text: string) => text.replace(/\s+/g, " ");

describe("components", () => {
  test("every folder of packages/ui/src/components has a page, and so has the data grid", () => {
    const folders = readdirSync(join(packages, "ui/src/components"));
    expect([...COMPONENTS.keys()].sort()).toEqual([...folders, "data-grid"].sort());
  });

  test.each(DATA.components.map((c) => [c.title, c] as const))("%s: its group, texts, code and live examples are there", (_, c) => {
    expect(DATA.groups).toContain(c.group);
    expect(c.description).toBeTruthy();
    expect(c.usage.length).toBeGreaterThan(0);
    expect(c.keyboard.length + c.access.length).toBeGreaterThan(0);
    expect(componentOf(c)).toBeDefined();
    for (const kind of ["minimal", "realistic"] as const) {
      expect(exampleOf(c, kind)).toBeTypeOf("function");
      expect(c.examples[kind].code).toContain(`export function ${c.examples[kind].id}`);
    }
  });

  test("every group has components, and the exceptions of generate/groups.ts are still needed", () => {
    for (const group of DATA.groups) expect(DATA.components.filter((c) => c.group === group).length, group).toBeGreaterThan(0);
    for (const title of Object.keys(NOT_IN_TABLE)) expect(guidelines, title).not.toMatch(new RegExp(`^\\| [^|]*\`${title}\``, "m"));
    for (const [title, wrong] of Object.entries(AGAINST)) for (const other of wrong) expect(BY_TITLE.get(title)!.usage.join(" "), title).toContain(other);
  });
});

describe("the data grid's manifest", () => {
  const manifest = JSON.parse(readFileSync(join(packages, "data-grid/data-grid.manifest.json"), "utf8")) as { props: { name: string }[]; tokens: string[] };
  test("has the shape of every other manifest", () => expect(validateManifest(manifest, "data-grid")).toEqual([]));

  test("lists exactly the props of DataGridProps", () => {
    const source = readFileSync(join(packages, "data-grid/src/DataGrid.tsx"), "utf8");
    const body = /export interface DataGridProps \{([\s\S]*?)\n\}/.exec(source)![1]!;
    expect(manifest.props.map((p) => p.name).sort()).toEqual([...body.matchAll(/^ {2}readonly "?([\w-]+)"?\?/gm)].map((m) => m[1]).sort());
  });

  test("lists exactly the tokens of its stylesheet", () => {
    const css = readFileSync(join(packages, "data-grid/src/data-grid.css"), "utf8");
    expect(manifest.tokens.map((path) => `--by-${path.replaceAll(".", "-")}`).sort()).toEqual([...new Set(css.match(/--by-[a-z0-9-]+/g))].sort());
  });
});

describe("the code of an example", () => {
  const file = `import { useState, useMemo } from "react";
import { Button } from "@/components/button/button";
import { Card } from "@/components/card/card";

const label = "Save";
const other = "Cancel";

/** One. */
export function One() {
  const [on] = useState(true);
  return <Button disabled={on}>{label}</Button>;
}

export function Two() {
  return (
    <Card>
      <Button>{other}</Button>
    </Card>
  );
}
`;
  test("keeps only what the example needs, with the import paths of an installed project", () => {
    expect(exampleCode(file, "One")).toBe(`import { useState } from "react";
import { Button } from "@/components/ui/button";

const label = "Save";

/** One. */
export function One() {
  const [on] = useState(true);
  return <Button disabled={on}>{label}</Button>;
}
`);
  });
  test("tells a bare component from a wrapped one", () => {
    expect(returnsBare(file, "One", "Button")).toBe(true);
    expect(returnsBare(file, "Two", "Button")).toBe(false);
  });
  test("an example that is not there stops the build", () => expect(() => exampleCode(file, "Three")).toThrow("no example Three"));
});

describe("rules", () => {
  test.each(DRAWN_RULES.map((rule) => [rule.title, rule] as const))("%s: the guidelines still say it, in the section named", (_, rule) => {
    const section = RULES.get(rule.rule);
    expect(section).toBeDefined();
    const heading = rule.rule.includes(".") ? `### ${rule.rule} ` : `## ${rule.rule}. `;
    const text = guidelines.slice(guidelines.indexOf(`\n${heading}`) + 1);
    const end = text.slice(3).search(/^#{2,3} \d/m);
    expect(oneLine(text.slice(0, end === -1 ? undefined : end + 3))).toContain(rule.quote);
    for (const name of rule.components) expect(COMPONENTS.has(name), name).toBe(true);
  });

  test("every link inside the rules leads to a page", () => {
    const links = [...RULES.values()].flatMap((rule) => [...rule.html.matchAll(/href="#\/(\w+)\/([^"]+)"/g)]);
    expect(links.length).toBeGreaterThan(50);
    expect(links.filter(([, part, id]) => !(part === "rules" ? RULES : COMPONENTS).has(id!)).map(([all]) => all)).toEqual([]);
  });
});

test("every block has its code, known components and known rules", () => {
  for (const block of blocks) {
    expect(DATA.blockCode[block.id], block.id).toContain("export function");
    expect(block.components.filter((name) => !COMPONENTS.has(name))).toEqual([]);
    expect(block.guidelines.filter((id) => !RULES.has(id))).toEqual([]);
  }
});

describe("search", () => {
  const titles = (query: string) => find(query).map((entry) => entry.title);
  test("a name comes first, a need finds the component for it", () => {
    expect(titles("button")[0]).toBe("Button");
    expect(titles("alert dialog")[0]).toBe("AlertDialog");
    expect(titles("dropdown")).toContain("Select");
    expect(titles("upload a file")).toContain("FileInput");
    expect(titles("save button")).toContain("Button");
    expect(titles("midnight")[0]).toBe("Midnight");
  });
  test("one of so many: the guidelines' counts decide", () => {
    expect(titles("one of 7")).toContain("Select");
    expect(titles("one of 7")).not.toContain("RadioGroup");
    expect(titles("one of 3")).toContain("RadioGroup");
  });
  test("nothing for nothing", () => {
    expect(titles("  ")).toEqual([]);
    expect(titles("zzyzx")).toEqual([]);
  });
});

test("the README and the notes for agents are there", () => {
  for (const file of ["README.md", "AGENTS.md"]) expect(existsSync(join(packages, "ui-site", file))).toBe(true);
});
