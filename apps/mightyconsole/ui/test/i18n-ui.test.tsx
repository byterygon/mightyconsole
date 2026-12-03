// The shared components' words (DOC-26 §3.8, TSK-175): the app's English is exactly the
// components' own, and in Vietnamese and the pseudo-language no built-in word of theirs is left.
import { afterEach, describe, expect, test } from "vitest";
import { Alert } from "@/components/ui/alert";
import { Breadcrumb, BreadcrumbEllipsis, BreadcrumbItem, BreadcrumbList } from "@/components/ui/breadcrumb";
import { Chart, ChartSparkline } from "@/components/ui/chart";
import { GraphView } from "@/components/ui/graph-view";
import { HexView } from "@/components/ui/hex-view";
import { JsonViewer } from "@/components/ui/json-viewer";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { LogViewer, type LogViewerHandle } from "@/components/ui/log-viewer";
import { NumberInput } from "@/components/ui/number-input";
import { PasswordInput } from "@/components/ui/password-input";
import { RelativeTime } from "@/components/ui/relative-time";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Timeline } from "@/components/ui/timeline";
import { Tree } from "@/components/ui/tree";
import { i18n } from "@/i18n/i18n";
import { uiStringsFor } from "@/i18n/provider";
import { DEFAULT_UI_STRINGS } from "@/lib/ui-strings";
import { leftovers } from "./support/pseudo";
import { axeViolations, cleanup, render, settle, useLanguage } from "./support/render";

afterEach(() => {
  cleanup();
  filled = false;
});

const now = Date.parse("2026-12-03T10:00:00Z");

// A log with lines and its search open: the handle is the way to both.
let filled = false;
const fillLog = (log: LogViewerHandle | null) => {
  if (!log || filled) return;
  filled = true;
  queueMicrotask(() => {
    log.append([{ text: "o-1" }, { text: "o-2" }]);
    log.openSearch();
  });
};

const screen = (
  <>
    <Spinner />
    <SearchInput aria-label="o-1" defaultValue="o-2" />
    <PasswordInput aria-label="o-1" />
    <NumberInput aria-label="o-1" />
    <Tree nodes={[{ id: "o-1", label: "o-1", children: [], loading: true }]} defaultExpanded={["o-1"]} />
    <KeyValueEditor value={[{ key: "", value: "o-1" }]} />
    <KeyValueEditor />
    <HexView bytes={[1, 2]} />
    <JsonViewer value={{ id: "o-1" }} />
    <LogViewer follow={false} />
    <Timeline lanes={[]} items={[]} aria-label="o-1" />
    <RelativeTime date={now - 90_000} now={now} />
    {/* Filled, so the words only a filled component says are rendered too. */}
    <Timeline aria-label="o-2" now={now} lanes={[{ id: "o-1", label: "o-1" }]} items={[{ id: "o-1", laneId: "o-1", label: "o-1", status: "success", start: now - 5_000, end: now - 1_000 }, { id: "o-2", laneId: "o-1", label: "o-2", status: "running", start: now - 1_000, end: null }]} />
    <LogViewer ref={fillLog} follow={false} aria-label="o-2" />
    <Tree aria-label="o-2" nodes={[{ id: "o-2", label: "o-2", children: [], error: "o-1" }]} defaultExpanded={["o-2"]} onRetry={() => {}} />
    <GraphView nodes={[{ id: "o-1", label: "o-1" }, { id: "o-2", label: "o-2" }]} edges={[{ source: "o-1", target: "o-2", conditional: true }]} activeIds={["o-1"]} visitedIds={["o-2"]} />
    <Chart aria-label="o-1" data={[{ id: "o-1", n: 1 }]} x="id" series={[{ key: "n", label: "o-2" }, { key: "n2", label: "o-1" }]} />
    <ChartSparkline aria-label="o-1" values={[1, 2]} />
    <Tabs defaultValue="o-1">
      <TabsList>
        <TabsTrigger value="o-1" count={50} countMore onClose={() => {}}>
          o-1
        </TabsTrigger>
      </TabsList>
    </Tabs>
    <Alert onDismiss={() => {}}>o-1</Alert>
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbEllipsis />
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  </>
);

describe("the shared components' words", () => {
  test("the app's English is the components' own", () => {
    const words = uiStringsFor(i18n.getFixedT("en", "ui")) as unknown as Record<string, string | ((...args: unknown[]) => string)>;
    const own = DEFAULT_UI_STRINGS as unknown as typeof words;
    expect(Object.keys(words).sort()).toEqual(Object.keys(own).sort());
    for (const [key, value] of Object.entries(own)) {
      const mine = words[key]!;
      if (typeof value === "string") expect(mine, key).toBe(value);
      // A sentence with a plural takes its count first, tried as one and as many; the other values
      // are told apart by position.
      else for (const first of ["lines", "bytesAt", "levels", "linesDropped"].includes(key) ? [1, 2] : ["aA"]) expect((mine as typeof value)(first, "bB", "cC", "dD", "eE"), key).toBe(value(first, "bB", "cC", "dD", "eE"));
    }
  });

  test("Vietnamese: no message is missing and there are no axe violations", async () => {
    await useLanguage("vi");
    const { container } = render(screen);
    await settle();
    expect(document.documentElement.lang).toBe("vi");
    expect(container.textContent).toContain("Không có gì để hiển thị");
    expect(container.querySelector('[aria-label="Hiện mật khẩu"]')).not.toBeNull();
    // The filled states really rendered: the log's search, a failed tree row, a timeline item's name.
    expect(container.querySelector('[aria-label="Tìm trong nhật ký"]')).not.toBeNull();
    expect(container.textContent).toContain("Thử lại");
    expect(container.querySelector('[aria-label="o-1, thành công, 4 s"]')).not.toBeNull();
    expect(container.textContent).toContain("o-1 đến o-2 (có điều kiện)");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("pseudo-language: nothing the components say is hard-coded", async () => {
    await useLanguage("pseudo");
    const { container } = render(screen);
    await settle();
    // Data, brands and units: JSON, the match-case "Aa", the values shown; "Dec", "ago" are Intl's en-GB, not messages.
    expect(leftovers(container, ["o-1", "o-2", "id", "JSON", "Aa", "ms", "s", "min", "h", "d", "Dec", "ago"])).toEqual([]);
  });
});
