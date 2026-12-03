// The shared components' words (DOC-26 §3.8, TSK-175): the app's English is exactly the
// components' own, and in Vietnamese and the pseudo-language no built-in word of theirs is left.
import { afterEach, describe, expect, test } from "vitest";
import { HexView } from "@/components/ui/hex-view";
import { JsonViewer } from "@/components/ui/json-viewer";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { LogViewer } from "@/components/ui/log-viewer";
import { NumberInput } from "@/components/ui/number-input";
import { PasswordInput } from "@/components/ui/password-input";
import { RelativeTime } from "@/components/ui/relative-time";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { Timeline } from "@/components/ui/timeline";
import { Tree } from "@/components/ui/tree";
import { i18n } from "@/i18n/i18n";
import { uiStringsFor } from "@/i18n/provider";
import { DEFAULT_UI_STRINGS } from "@/lib/ui-strings";
import { leftovers } from "./support/pseudo";
import { axeViolations, cleanup, render, settle, useLanguage } from "./support/render";

afterEach(cleanup);

const now = Date.parse("2026-12-03T10:00:00Z");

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
