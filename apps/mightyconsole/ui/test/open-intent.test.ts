// Where a place opens (DOC-21 §3.2.1, Open question 68 (e), (l)): one rule for every place.
import { describe, expect, test } from "vitest";
import { browserTabsOn, enableBrowserTabs, openIntent, wantsNewTab } from "@/app/open-intent";

describe("openIntent", () => {
  test("a plain click is a step here; Ctrl or Cmd and the middle button a tab behind; with Shift in front; Shift alone a browser tab", () => {
    expect(openIntent(undefined)).toBe("here");
    expect(openIntent({ button: 0 })).toBe("here");
    expect(openIntent({ ctrlKey: true })).toBe("background");
    expect(openIntent({ metaKey: true })).toBe("background");
    expect(openIntent({ button: 1 })).toBe("background");
    expect(openIntent({ ctrlKey: true, shiftKey: true })).toBe("front");
    expect(openIntent({ metaKey: true, shiftKey: true })).toBe("front");
    expect(openIntent({ shiftKey: true })).toBe("browser");
    expect(wantsNewTab({ shiftKey: true })).toBe(true);
    expect(wantsNewTab({})).toBe(false);
  });

  test("new browser tabs are off until the window holds its own tab set (batch 4)", () => {
    expect(browserTabsOn()).toBe(false);
    enableBrowserTabs();
    expect(browserTabsOn()).toBe(true);
    enableBrowserTabs(false);
  });
});
