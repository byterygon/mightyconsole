// ui-strings (DOC-26 §3.8): English without a provider, the app's words and locale with one, and
// the words left out stay English.
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_UI_STRINGS, UiStringsProvider, useUiStrings } from "@/lib/ui-strings";
import { cleanup, render } from "./render";

afterEach(cleanup);

function Probe() {
  const { locale, s } = useUiStrings();
  return (
    <p>
      {locale ?? "browser"}|{s.close}|{s.lines(1, "1")}|{s.lines(1240, "1,240")}|{s.matchOf("3", "12")}
    </p>
  );
}

describe("ui-strings", () => {
  it("reads today's English without a provider", () => {
    const { container } = render(<Probe />);
    expect(container.textContent).toBe("browser|Close|1 line|1,240 lines|3 of 12");
    expect(DEFAULT_UI_STRINGS.noResults).toBe("No results.");
  });

  it("reads the app's words and locale, and English for the words it left out", () => {
    const { container } = render(
      <UiStringsProvider locale="vi-VN" strings={{ close: "Đóng", lines: (_n, shown) => `${shown} dòng` }}>
        <Probe />
      </UiStringsProvider>,
    );
    expect(container.textContent).toBe("vi-VN|Đóng|1 dòng|1,240 dòng|3 of 12");
  });
});
