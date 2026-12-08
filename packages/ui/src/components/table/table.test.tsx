import { createRef, useState } from "react";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { click, key } from "../../../test/interact.ts";
import { axeViolations, cleanup, render } from "../../../test/render.tsx";
import { tokenPx } from "@/lib/theme-scope";
import { sortRows, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableNull, TableRow, tableSortProps, TableVirtualBody, type TableSort, type TableSortValue } from "./table";

afterEach(cleanup);

function Small(props: { onSort?: () => void }) {
  return (
    <Table aria-label="Columns" variant="striped">
      <TableCaption>3 columns</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead sort="ascending" onSort={props.onSort}>
            Name
          </TableHead>
          <TableHead align="end">Position</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {["id", "status", "total"].map((name, i) => (
          <TableRow key={name} selected={name === "status"}>
            <TableCell>{name}</TableCell>
            <TableCell align="end">{i === 2 ? <TableNull /> : i + 1}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

describe("Table", () => {
  test("is a semantic table named by its label, in a focusable region", async () => {
    const { container } = render(<Small />);
    const region = container.querySelector('[data-slot="table"]') as HTMLElement;
    expect(region.getAttribute("role")).toBe("region");
    expect(region.tabIndex).toBe(0);
    const table = region.querySelector("table")!;
    expect(table.getAttribute("aria-label")).toBe("Columns");
    expect(table.querySelectorAll('thead th[scope="col"]')).toHaveLength(2);
    expect(table.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a sortable head has aria-sort and a button that calls onSort", async () => {
    const onSort = vi.fn();
    const { container } = render(<Small onSort={onSort} />);
    const th = container.querySelector("th")!;
    expect(th.getAttribute("aria-sort")).toBe("ascending");
    await click(th.querySelector("button")!);
    expect(onSort).toHaveBeenCalledOnce();
  });

  test("selected rows, striping marks, alignment and NULL", () => {
    const { container } = render(<Small />);
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows[1]!.getAttribute("aria-selected")).toBe("true");
    expect(rows.map((r) => r.hasAttribute("data-odd"))).toEqual([false, true, false]);
    expect(container.querySelector('td[data-align="end"]')).not.toBeNull();
    const nil = container.querySelector('[data-slot="table-null"]')!;
    expect(nil.textContent).toBe("NULL");
    expect(nil.className).toContain("text-grid-null");
  });

  test("cells truncate unless wrap", () => {
    const { container } = render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>one</TableCell>
            <TableCell wrap>two</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const [one, two] = container.querySelectorAll("td");
    expect(one!.className).toContain("truncate");
    expect(two!.hasAttribute("data-wrap")).toBe(true);
    expect(container.querySelector('[data-slot="table"]')!.hasAttribute("role")).toBe(false);
  });

  test("TableVirtualBody renders a window of 100,000 rows with aria-rowcount and aria-rowindex", async () => {
    const renderRow = vi.fn((i: number) => (
      <TableRow key={i}>
        <TableCell>{i}</TableCell>
      </TableRow>
    ));
    const ref = createRef<HTMLDivElement>();
    const { container } = render(
      <Table ref={ref} aria-label="Result">
        <TableHeader>
          <TableRow>
            <TableHead>id</TableHead>
          </TableRow>
        </TableHeader>
        <TableVirtualBody count={100_000} renderRow={renderRow} overscan={5} />
      </Table>,
    );
    await act(async () => {});
    const table = container.querySelector("table")!;
    expect(table.getAttribute("aria-rowcount")).toBe("100001");
    const rows = [...container.querySelectorAll('tbody tr:not([data-spacer])')];
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.length).toBeLessThan(60);
    expect(rows[0]!.getAttribute("aria-rowindex")).toBe("2");
    expect(renderRow.mock.calls.length).toBeLessThan(200);
    const spacers = container.querySelectorAll<HTMLElement>("tr[data-spacer] td");
    expect(spacers[1]!.style.height).not.toBe("0px");
    expect(await axeViolations(container)).toEqual([]);

    // Scroll to the middle: the window moves, the top spacer grows, rows keep their absolute index.
    const scroller = ref.current!;
    const rowHeight = tokenPx(scroller, "--by-table-row-height-medium", 44);
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    scroller.scrollTop = rowHeight * 50_000;
    await act(async () => {
      scroller.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const moved = [...container.querySelectorAll('tbody tr:not([data-spacer])')];
    const firstIndex = Number(moved[0]!.getAttribute("aria-rowindex"));
    expect(firstIndex).toBeGreaterThan(49_000);
    expect(firstIndex).toBeLessThan(50_100);
    expect(moved.length).toBeLessThan(60);
    expect(Number.parseFloat(spacers[0]!.style.height)).toBeGreaterThan(0);
  });

  test("TableVirtualBody outside a Table throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<table><TableVirtualBody count={1} renderRow={() => <tr />} /></table>)).toThrow(/inside a Table/);
    vi.restoreAllMocks();
  });
});

describe("Table as Fluent 2's (TSK-90)", () => {
  const shell = ["rounded-lg", "border", "bg-layer", "shadow-layer"];

  test("no shell by default: no border, fill or shadow, so it sits on its layer", () => {
    const { container } = render(<Small />);
    const root = container.querySelector<HTMLElement>("[data-slot=table]")!;
    expect(root.dataset["appearance"]).toBe("transparent");
    for (const name of shell) expect(root.classList.contains(name)).toBe(false);
  });

  test("appearance surface brings back the earlier card and its filled header", () => {
    const { container } = render(
      <Table aria-label="Columns" appearance="surface">
        <TableBody>
          <TableRow>
            <TableCell>id</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const root = container.querySelector<HTMLElement>("[data-slot=table]")!;
    expect(root.dataset["appearance"]).toBe("surface");
    for (const name of shell) expect(root.classList.contains(name)).toBe(true);
    expect(root.className).toContain("[&_th]:bg-grid-header");
  });

  test("size sets Fluent's row heights on header and body cells; medium by default", () => {
    const heights = (size?: "medium" | "small" | "extra-small") => {
      const { container, unmount } = render(
        <Table aria-label="t" size={size}>
          <TableBody>
            <TableRow>
              <TableCell>a</TableCell>
            </TableRow>
          </TableBody>
        </Table>,
      );
      const root = container.querySelector<HTMLElement>("[data-slot=table]")!;
      const result = [root.dataset["size"], root.className.match(/\[&_td\]:h-table-row(-sm|-xs)?/)?.[0]];
      unmount();
      return result;
    };
    expect(heights()).toEqual(["medium", "[&_td]:h-table-row"]);
    expect(heights("small")).toEqual(["small", "[&_td]:h-table-row-sm"]);
    expect(heights("extra-small")).toEqual(["extra-small", "[&_td]:h-table-row-xs"]);
  });

  test("the header is strong on the default text colour (the TSK-91 mockup), with a subtle divider; rows hover, press and select", () => {
    const { container } = render(<Small />);
    const head = container.querySelector<HTMLElement>("th")!;
    expect(head.classList.contains("text-body-1-strong")).toBe(true);
    expect(head.classList.contains("text-fg")).toBe(true);
    expect(head.classList.contains("border-border-subtle")).toBe(true);
    expect(container.querySelector<HTMLElement>("td")!.classList.contains("border-border-subtle")).toBe(true);
    const row = container.querySelector<HTMLElement>("tbody tr")!;
    for (const name of ["hover:bg-hover", "active:bg-pressed", "data-selected:bg-selected"]) expect(row.classList.contains(name)).toBe(true);
    expect(container.querySelector("thead")!.className).toContain("[&>tr]:hover:bg-transparent");
  });

  test("the sticky header takes its fill only while the table is scrolled", async () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <Table aria-label="t" ref={ref}>
        <TableBody>
          <TableRow>
            <TableCell>a</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const root = ref.current!;
    expect(root.hasAttribute("data-scrolled")).toBe(false);
    root.scrollTop = 40;
    await act(async () => {
      root.dispatchEvent(new Event("scroll"));
    });
    expect(root.hasAttribute("data-scrolled")).toBe(true);
    root.scrollTop = 0;
    await act(async () => {
      root.dispatchEvent(new Event("scroll"));
    });
    expect(root.hasAttribute("data-scrolled")).toBe(false);
  });
});

function Resizable(props: { columnWidths?: number[]; onColumnWidthsChange?: (widths: number[]) => void; onSort?: () => void }) {
  return (
    <Table aria-label="Containers" resizable columnWidths={props.columnWidths} onColumnWidthsChange={props.onColumnWidthsChange}>
      <TableHeader>
        <TableRow>
          <TableHead sort="none" onSort={props.onSort ?? (() => undefined)}>
            Name
          </TableHead>
          <TableHead>Image</TableHead>
          <TableHead resizable={false}>Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>web-1</TableCell>
          <TableCell>nginx:1.27</TableCell>
          <TableCell>…</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

/** jsdom lays nothing out: give the heads the widths a browser would. */
function layOut(container: HTMLElement, widths: number[]) {
  container.querySelectorAll("thead th").forEach((th, index) => (th.getBoundingClientRect = () => new DOMRect(0, 0, widths[index]! - 0.4, 32)));
}

const pointer = (type: string, target: Element, clientX: number) => act(() => void target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX })));

describe("Table resizable columns", () => {
  test("Alt+Shift+Right on a head pins every column at its width and widens this one; the widths are reported", async () => {
    const onColumnWidthsChange = vi.fn();
    const { container } = render(<Resizable onColumnWidthsChange={onColumnWidthsChange} />);
    const table = container.querySelector("table")!;
    expect(table.hasAttribute("data-pinned")).toBe(false);
    expect(table.querySelector("colgroup")).toBeNull();
    layOut(container, [120, 200, 80]);
    const image = container.querySelectorAll("th")[1]!;
    image.focus();
    await key("ArrowRight", image, { altKey: true, shiftKey: true });
    expect(onColumnWidthsChange).toHaveBeenLastCalledWith([120, 216, 80]);
    expect(table.hasAttribute("data-pinned")).toBe(true);
    expect([...table.querySelectorAll("col")].map((col) => col.style.width)).toEqual(["120px", "216px", "80px"]);
    // Arrows without both modifiers leave it alone.
    await key("ArrowRight", image, { altKey: true });
    expect(onColumnWidthsChange).toHaveBeenCalledOnce();
    // Repeats before a render add up.
    act(() => {
      for (let i = 0; i < 3; i += 1) image.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, shiftKey: true, bubbles: true }));
    });
    expect(onColumnWidthsChange).toHaveBeenLastCalledWith([120, 168, 80]);
  });

  test("the keys work from a sort button and stop at the DataGrid's 48 px minimum", async () => {
    const onColumnWidthsChange = vi.fn();
    const { container } = render(<Resizable columnWidths={[56, 200, 80]} onColumnWidthsChange={onColumnWidthsChange} />);
    layOut(container, [56, 200, 80]);
    const button = container.querySelector('[data-slot="table-sort"]') as HTMLElement;
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Alt+Shift+ArrowLeft Alt+Shift+ArrowRight");
    button.focus();
    await key("ArrowLeft", button, { altKey: true, shiftKey: true });
    expect(onColumnWidthsChange).toHaveBeenLastCalledWith([48, 200, 80]);
  });

  test("dragging a head's edge resizes live and reports once, at the end, without sorting", async () => {
    const onColumnWidthsChange = vi.fn();
    const onSort = vi.fn();
    const { container } = render(<Resizable onColumnWidthsChange={onColumnWidthsChange} onSort={onSort} />);
    layOut(container, [120, 200, 80]);
    const handle = container.querySelector('th [data-slot="table-resize"]')!;
    expect(handle.getAttribute("aria-hidden")).toBe("true");
    await pointer("pointerdown", handle, 300);
    await pointer("pointermove", handle, 360);
    expect([...container.querySelectorAll("col")].map((col) => col.style.width)).toEqual(["180px", "200px", "80px"]);
    expect(onColumnWidthsChange).not.toHaveBeenCalled();
    await pointer("pointermove", handle, 340);
    await pointer("pointerup", handle, 340);
    expect(onColumnWidthsChange).toHaveBeenCalledExactlyOnceWith([160, 200, 80]);
    await click(handle);
    expect(onSort).not.toHaveBeenCalled();
    // Further moves after the pointer was released do nothing.
    await pointer("pointermove", handle, 500);
    expect(onColumnWidthsChange).toHaveBeenCalledOnce();
  });

  test("kept widths pin the table from the start; a missing width is filled, an extra one dropped", () => {
    const short = render(<Resizable columnWidths={[150, 250]} />).container;
    expect([...short.querySelectorAll("col")].map((col) => col.style.width)).toEqual(["150px", "250px", "48px"]);
    cleanup();
    const long = render(<Resizable columnWidths={[150, 250, 90, 300]} />).container;
    expect(long.querySelector("table")!.hasAttribute("data-pinned")).toBe(true);
    expect([...long.querySelectorAll("col")].map((col) => col.style.width)).toEqual(["150px", "250px", "90px"]);
  });

  test("other columnWidths from the app replace the widths resized in the table; the same values do not", async () => {
    let rerender: (widths: number[]) => void = () => undefined;
    function Host() {
      const [widths, setWidths] = useState([100, 100, 100]);
      rerender = (next) => act(() => setWidths(next));
      return <Resizable columnWidths={widths} />;
    }
    const { container } = render(<Host />);
    layOut(container, [100, 100, 100]);
    const image = container.querySelectorAll("th")[1]!;
    await key("ArrowRight", image, { altKey: true, shiftKey: true });
    const cols = () => [...container.querySelectorAll("col")].map((col) => col.style.width);
    expect(cols()).toEqual(["100px", "116px", "100px"]);
    rerender([100, 100, 100]);
    expect(cols()).toEqual(["100px", "116px", "100px"]);
    rerender([60, 70, 80]);
    expect(cols()).toEqual(["60px", "70px", "80px"]);
  });

  test("heads keep their names; a plain resizable head takes focus, resizable={false} and a plain Table add nothing", async () => {
    const { container } = render(<Resizable />);
    const [name, image, actions] = [...container.querySelectorAll("th")];
    expect(name!.tabIndex).toBe(-1);
    expect(image!.tabIndex).toBe(0);
    expect(image!.getAttribute("aria-keyshortcuts")).toBe("Alt+Shift+ArrowLeft Alt+Shift+ArrowRight");
    expect(actions!.hasAttribute("tabindex")).toBe(false);
    expect(actions!.querySelector('[data-slot="table-resize"]')).toBeNull();
    expect(container.querySelectorAll('[data-slot="table-resize"]')).toHaveLength(2);
    expect(await axeViolations(container)).toEqual([]);
    cleanup();
    const plain = render(<Small />).container;
    expect(plain.querySelector('[data-slot="table-resize"]')).toBeNull();
    expect(plain.querySelector("th")!.hasAttribute("tabindex")).toBe(false);
  });
});

describe("Table sorting helpers", () => {
  test("tableSortProps cycles ascending, descending, then the rows' own order", () => {
    let sort: TableSort | undefined;
    const set = (next: TableSort | undefined) => void (sort = next);
    expect(tableSortProps(sort, "name", set).sort).toBe("none");
    tableSortProps(sort, "name", set).onSort!();
    expect(sort).toEqual({ column: "name", direction: "ascending" });
    expect(tableSortProps(sort, "name", set).sort).toBe("ascending");
    expect(tableSortProps(sort, "size", set).sort).toBe("none");
    tableSortProps(sort, "name", set).onSort!();
    expect(sort).toEqual({ column: "name", direction: "descending" });
    tableSortProps(sort, "name", set).onSort!();
    expect(sort).toBeUndefined();
    tableSortProps({ column: "name", direction: "descending" }, "size", set).onSort!();
    expect(sort).toEqual({ column: "size", direction: "ascending" });
  });

  const by = (values: TableSortValue[], direction: "ascending" | "descending", locale?: string) => sortRows(values, (value) => value, direction, locale);

  test("text by collation with numbers read as numbers; empty values last in both directions", () => {
    const names = ["node-10", "", "Node-9", null, "alpha", undefined, "node-2"];
    expect(by(names, "ascending", "en")).toEqual(["alpha", "node-2", "Node-9", "node-10", "", null, undefined]);
    expect(by(names, "descending", "en")).toEqual(["node-10", "Node-9", "node-2", "alpha", "", null, undefined]);
  });

  test("numbers, bigints, dates and flags by value; NaN and an invalid date are empty; numbers before text", () => {
    expect(by([3, Number.NaN, -1, 10n, 2.5], "ascending")).toEqual([-1, 2.5, 3, 10n, Number.NaN]);
    expect(by([3, Number.NaN, -1, 10n, 2.5], "descending")).toEqual([10n, 3, 2.5, -1, Number.NaN]);
    const [early, late, invalid] = [new Date("2026-01-02T00:00:00Z"), new Date("2026-12-08T00:00:00Z"), new Date("nope")];
    expect(by([late, invalid, early], "ascending")).toEqual([early, late, invalid]);
    expect(by([late, invalid, early], "descending")).toEqual([late, early, invalid]);
    expect(by([true, false, true], "ascending")).toEqual([false, true, true]);
    expect(by(["b", 2, "a", 1], "ascending")).toEqual([1, 2, "a", "b"]);
  });

  test("Vietnamese collation follows the locale", () => {
    expect(by(["đ", "e", "d"], "ascending", "vi")).toEqual(["d", "đ", "e"]);
  });

  test("stable: equal rows keep their order in both directions, and the input is not changed", () => {
    const rows = [
      { id: 1, state: "running" },
      { id: 2, state: "exited" },
      { id: 3, state: "running" },
      { id: 4, state: "exited" },
    ];
    const copy = rows.slice();
    expect(sortRows(rows, (row) => row.state, "ascending").map((row) => row.id)).toEqual([2, 4, 1, 3]);
    expect(sortRows(rows, (row) => row.state, "descending").map((row) => row.id)).toEqual([1, 3, 2, 4]);
    expect(rows).toEqual(copy);
  });

  test("inside groups: each group's rows are sorted, the groups stay in their order", () => {
    const groups = [
      { name: "shop", rows: [{ name: "web", cpu: 12 }, { name: "db", cpu: 40 }, { name: "cache", cpu: null }] },
      { name: "auth", rows: [{ name: "api", cpu: 3 }, { name: "keys", cpu: 7 }] },
    ];
    const sorted = groups.map((group) => ({ ...group, rows: sortRows(group.rows, (row) => row.cpu, "descending") }));
    expect(sorted.map((group) => [group.name, group.rows.map((row) => row.name)])).toEqual([
      ["shop", ["db", "web", "cache"]],
      ["auth", ["keys", "api"]],
    ]);
  });
});
