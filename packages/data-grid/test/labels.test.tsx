// The grid's words (DOC-26 §3.8): English with an en-US count by default, the application's words
// and count locale when it gives them, and the ones left out stay English.
import { act } from "react";
import { describe, expect, test } from "vitest";
import { englishGridLabels, type ResultProgress } from "../src/index.ts";
import { render } from "./render.tsx";
import { countingStream, idTable, settle } from "./support.ts";

const status = (el: HTMLElement) => el.querySelector("[role=status]")!.textContent;
const corner = (el: HTMLElement) => el.querySelector(".bdg-corner .bdg-sr-only")!.textContent;

async function loaded(props: Record<string, unknown>) {
  const s = countingStream(idTable(1500, 500));
  const progress: ResultProgress[] = [];
  const el = render({ stream: s.stream, "aria-label": "Result", rowHeight: 20, onProgress: (p: ResultProgress) => progress.push(p), ...props });
  await act(async () => {
    while (progress.at(-1)?.state !== "done") await settle(2);
  });
  return el;
}

describe("the grid's words", () => {
  test("are today's English without labels", async () => {
    const el = await loaded({});
    expect(status(el)).toBe("1,500 rows loaded");
    expect(corner(el)).toBe("Row");
    const en = englishGridLabels();
    expect([en.cancelled(1), en.failed(2), en.paused(1240), en.copied(1, true), en.copyFailed]).toEqual(["Cancelled, 1 row kept", "The result stopped with an error after 2 rows", "Loaded 1,240 rows, scroll for more", "Copied 1 cell with headers", "Could not copy to the clipboard"]);
  });

  test("are the application's when it gives them, English for the rest, counts in its locale", async () => {
    const el = await loaded({ labels: { row: "Dòng" }, locale: "vi-VN" });
    expect(corner(el)).toBe("Dòng");
    expect(status(el)).toBe("1.500 rows loaded");
    const vi = await loaded({ labels: { loaded: (rows: number) => `Đã tải ${rows.toLocaleString("vi-VN")} dòng` } });
    expect(status(vi)).toBe("Đã tải 1.500 dòng");
  });
});
