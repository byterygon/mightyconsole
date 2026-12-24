// What a tool's list tables share (TSK-218): the sort a person picked, kept in the tab's params per
// table, and the column widths, kept in this browser.
import { afterEach, describe, expect, test, vi } from "vitest";
import { columnWidths, useTableSort } from "@/app/table-prefs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { TabProps } from "@/tools/types";
import { stepped } from "./support/stepped";
import { byRole, cleanup, click, render } from "./support/render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const ROWS = [
  { name: "node-10", size: 5 },
  { name: "node-9", size: 20 },
  { name: "node-2", size: undefined },
];

function List(props: TabProps) {
  const sort = useTableSort<(typeof ROWS)[number]>(props, "list", { name: (r) => r.name, size: (r) => r.size });
  return (
    <Table aria-label="List" {...columnWidths("test.list")}>
      <TableHeader>
        <TableRow>
          <TableHead {...sort.head("name")}>Name</TableHead>
          <TableHead {...sort.head("size")}>Size</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sort.rows(ROWS).map((r) => (
          <TableRow key={r.name}>
            <TableCell>{r.name}</TableCell>
            <TableCell>{r.size}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const base = (params: Record<string, unknown>) => ({ tab: { id: "t", tool: "x", profileId: "p", kind: "x.list", title: "List", pinned: false, params } }) as unknown as TabProps;
const names = () => Array.from(document.querySelectorAll("tbody tr td:first-child"), (td) => td.textContent);
const head = (name: string) => byRole("button", name)!;

describe("useTableSort", () => {
  test("ascending, descending, then the rows' own order; the tab's params keep it", async () => {
    const { element, seen } = stepped(List, base({ view: "all" }));
    await render(element);
    expect(names()).toEqual(["node-10", "node-9", "node-2"]);
    await click(head("Name"));
    expect(names()).toEqual(["node-2", "node-9", "node-10"]);
    expect(seen.params).toEqual({ view: "all", sort: { list: { column: "name", direction: "ascending" } } });
    await click(head("Size"));
    expect(names()).toEqual(["node-10", "node-9", "node-2"]);
    await click(head("Size"));
    expect(names()).toEqual(["node-9", "node-10", "node-2"]);
    await click(head("Size"));
    expect(names()).toEqual(["node-10", "node-9", "node-2"]);
    // Nothing sorted leaves no trace, so the place is the one a link asks for.
    expect(seen.params).toEqual({ view: "all" });
  });

  test("a tab opens with its kept sort; another table's and a column that is gone are left alone", async () => {
    const navigate = vi.fn();
    await render(<List {...base({ sort: { list: { column: "name", direction: "descending" }, other: { column: "x", direction: "ascending" } } })} navigate={navigate} />);
    expect(names()).toEqual(["node-10", "node-9", "node-2"]);
    await click(head("Name"));
    expect(navigate.mock.calls[0]![0].params).toEqual({ sort: { other: { column: "x", direction: "ascending" } } });
    cleanup();
    await render(<List {...base({ sort: { list: { column: "mode", direction: "ascending" } } })} />);
    expect(names()).toEqual(["node-10", "node-9", "node-2"]);
  });
});

describe("a kept sort by a column that is gone", () => {
  function Sorted({ values, ...props }: TabProps & { values: Record<string, () => number> }) {
    return <output>{useTableSort(props, "list", values).sort?.column ?? "own order"}</output>;
  }
  const kept = base({ sort: { list: { column: "service", direction: "ascending" } } });
  test.each([
    ["is dropped by a table that sorts here", { name: () => 1 }, "own order"],
    ["stays while the column is there", { service: () => 1 }, "service"],
    ["stays in a table its server sorts, which has no values", {}, "service"],
  ])("%s", async (_, values, text) => {
    await render(<Sorted {...kept} values={values} />);
    expect(document.querySelector("output")!.textContent).toBe(text);
  });
});

describe("columnWidths", () => {
  const cols = () => Array.from(document.querySelectorAll<HTMLElement>("col"), (c) => c.style.width);

  test("kept widths pin the columns; anything else in storage is ignored", async () => {
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:columns.test.list", JSON.stringify([120, 80]));
    await render(<List {...base({})} />);
    expect(cols()).toEqual(["120px", "80px"]);
    cleanup();
    localStorage.setItem("mightyconsole:@human%3Aaccount%3A01ADMIN:columns.test.list", "{oops");
    await render(<List {...base({})} />);
    expect(cols()).toEqual([]);
  });

  test("a resize is written for next time", async () => {
    columnWidths("test.other").onColumnWidthsChange([64, 200]);
    expect(columnWidths("test.other").columnWidths).toEqual([64, 200]);
  });
});
