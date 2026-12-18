// The language on the account and the shell in Vietnamese (DOC-26 §3.6, §3.12, TSK-171 batch 2):
// the account's value wins after sign-in and is mirrored to this browser; Settings → Language
// writes the account and the browser, and says so when the account refused; the sign-in page's
// menu changes the browser only; the sign-in page, the account gate, the shell and Settings in
// Vietnamese (found by role and slot), and in the pseudo-language with no text outside a message.
import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { App } from "@/app/App";
import { Gate, gateApi } from "@/app/account-gate";
import { ServicesContext } from "@/app/client";
import { signInState } from "@/app/sign-in";
import { SignInPage } from "@/app/sign-in-page";
import { loadPersisted, StoreProvider } from "@/app/store";
import { applyAccountLanguage, chooseLanguage } from "@/i18n/account";
import { createI18n, i18n } from "@/i18n/i18n";
import { LOCALE_KEY } from "@/i18n/language";
import type { ProfileRecord } from "@/profiles/record";
import { createFakeServices } from "./support/fake-services";
import { DATA, NOT_YET, leftovers } from "./support/pseudo";
import { axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(cleanup);

const stored = () => window.localStorage.getItem(LOCALE_KEY);

describe("the language on the account", () => {
  test("after sign-in the account's language wins and is kept for this browser's next sign-in page", async () => {
    const instance = createI18n();
    await applyAccountLanguage(instance, "vi");
    expect(instance.language).toBe("vi");
    expect(stored()).toBe("vi");
    expect(document.documentElement.lang).toBe("vi");
  });

  test("an account with no language leaves this browser's choice alone and writes nothing", async () => {
    const instance = createI18n();
    window.localStorage.setItem(LOCALE_KEY, "vi");
    await applyAccountLanguage(instance, null);
    await applyAccountLanguage(instance, "fr");
    expect(stored()).toBe("vi");
    expect(instance.language).toBe("en");
  });

  test("Settings writes the account and the browser; Same as the browser clears both", async () => {
    const instance = createI18n();
    const saved: (string | null)[] = [];
    expect(await chooseLanguage(instance, "vi", async (l) => saved.push(l))).toBe(true);
    expect([instance.language, stored()]).toEqual(["vi", "vi"]);
    expect(await chooseLanguage(instance, "system", async (l) => saved.push(l))).toBe(true);
    expect(stored()).toBeNull();
    expect(saved).toEqual(["vi", null]);
  });

  test("a refused write keeps the choice for this browser and says it was not saved", async () => {
    const instance = createI18n();
    expect(
      await chooseLanguage(instance, "vi", async () => {
        throw new Error("the store cannot be written");
      }),
    ).toBe(false);
    expect([instance.language, stored()]).toEqual(["vi", "vi"]);
  });
});

function signInPage(): ReturnType<typeof signInState> & { kind: "page" } {
  const doc = document.implementation.createHTMLDocument("t");
  for (const [name, content] of Object.entries({ "mightyconsole-auth": "signed-out", "mightyconsole-pre": "a".repeat(64), "mightyconsole-idp": "Keycloak" })) {
    const meta = doc.createElement("meta");
    meta.name = name;
    meta.content = content;
    doc.head.append(meta);
  }
  const state = signInState(doc, new URL("https://mc.test/?login_error=unreachable"));
  if (state.kind !== "page") throw new Error("a page");
  return state;
}

describe("the sign-in page", () => {
  test("speaks Vietnamese, and its language menu re-words it at once and changes this browser only", async () => {
    await useLanguage("vi");
    const writes: unknown[] = [];
    const { container } = render(<SignInPage state={signInPage()} post={async (path, body) => (writes.push({ path, body }), { status: 401, body: { error: "invalid" } })} />);
    expect(document.documentElement.lang).toBe("vi");
    expect(container.querySelector("h1")?.textContent).toBe("Đăng nhập");
    // A failed IdP sign-in, worded at render.
    expect(container.querySelector("[data-login-error]")?.textContent).toContain("Mightyconsole không liên lạc được với Keycloak");
    expect(await axeViolations(container)).toEqual([]);

    const menu = container.querySelector<HTMLElement>('[role="combobox"]')!;
    expect(menu.getAttribute("aria-label")).toBe("Ngôn ngữ");
    await click(menu);
    await waitFor(() => document.querySelector('[role="option"][lang="en"]') !== null, "the languages");
    await click(document.querySelector('[role="option"][lang="en"]'));
    await waitFor(() => container.querySelector("h1")?.textContent === "Sign in", "the page in English");
    expect(container.querySelector("[data-login-error]")?.textContent).toContain("Mightyconsole can't reach Keycloak");
    expect(document.documentElement.lang).toBe("en");
    expect(stored()).toBe("en");
    // The menu never wrote to an account: there is none before sign-in.
    expect(writes).toEqual([]);
  });

  test("has no text outside a message in the pseudo-language", async () => {
    await useLanguage("pseudo");
    const { container } = render(<SignInPage state={signInPage()} post={async () => ({ status: 401, body: {} })} />);
    // The brand, the IdP's name, the server's host and the language names are data.
    expect(leftovers(container, [...DATA, ...NOT_YET, "Mightyconsole", "Keycloak", "localhost", "admin", "admin-password", "docker", "cp", "container", "data", "English", "Tiếng", "Việt"])).toEqual([]);
  });
});

describe("the account gate", () => {
  const me = () => createFakeServices().server.me;

  test("each page in Vietnamese, the server's own message marked English", async () => {
    await useLanguage("vi");
    const fake = createFakeServices();
    const api = gateApi(fake.services.client);
    const { container, unmount } = render(<Gate api={{ ...api, changePassword: async () => Promise.reject(new Error("the password is too short")) }} me={{ ...me(), mustChangePassword: true }} done={() => {}} signOut={() => {}} />);
    expect(container.querySelector("h1")?.textContent).toBe("Chọn mật khẩu mới");
    const fields = container.querySelectorAll<HTMLInputElement>("input");
    for (const f of fields) {
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        set.call(f, "correct horse battery staple");
        f.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await act(async () => container.querySelector("form")!.requestSubmit());
    await settle(3);
    expect(container.querySelector('[lang="en"]')?.textContent).toBe("the password is too short");
    expect(await axeViolations(container)).toEqual([]);
    unmount();

    const enrol = render(<Gate api={api} me={{ ...me(), mustEnrolTotp: true }} done={() => {}} signOut={() => {}} />);
    expect(enrol.container.querySelector("h1")?.textContent).toBe("Thiết lập đăng nhập hai bước");
    enrol.unmount();
    const none = render(<Gate api={api} me={{ ...me(), roles: [], permissions: [] }} done={() => {}} signOut={() => {}} />);
    expect(none.container.querySelector("h1")?.textContent).toBe("Bạn đã đăng nhập, nhưng chưa có vai trò nào ở đây");
    expect(await axeViolations(none.container)).toEqual([]);
  });
});

type Fake = ReturnType<typeof createFakeServices>;

async function shell(): Promise<{ fake: Fake; container: HTMLElement }> {
  const fake = createFakeServices();
  const record: ProfileRecord = { id: "01PLAB", tool: "echo", version: 1, name: "lab", createdAt: "2026-11-18T00:00:00.000Z", updatedAt: "2026-11-18T00:00:00.000Z", fields: { greeting: "" }, secrets: {}, extras: {} };
  await fake.storage.putProfile(record);
  await fake.storage.putWorkspace("tabs", { version: 1, tabs: [{ id: "t1", tool: "echo", profileId: record.id, kind: "echo.ticks", params: {}, title: "Ticks · lab", pinned: false }], activeTab: "t1" });
  const persisted = await loadPersisted(fake.storage, ["echo"]);
  const { container } = render(
    <ServicesContext.Provider value={fake.services}>
      <StoreProvider persisted={persisted} storage={fake.storage} saveDelayMs={0}>
        <App />
      </StoreProvider>
    </ServicesContext.Provider>,
  );
  await waitFor(() => fake.server.calls.some((c) => c.procedure === "app.events"), "the events subscription");
  await waitFor(() => document.querySelector('[data-testid="account-button"]') !== null, "the account menu");
  return { fake, container };
}

/** The Echo tab: its tooltip names the profile, its text is the tab's name (DOC-21 §3.2). */
const tabTrigger = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.getAttribute("title")?.includes("lab")) ?? null;

async function openSettings(): Promise<HTMLElement> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", ctrlKey: !/Mac/.test(navigator.platform), metaKey: /Mac/.test(navigator.platform), bubbles: true }));
  });
  await waitFor(() => document.querySelector('[data-testid="settings-appearance"]') !== null, "Settings");
  return document.querySelector<HTMLElement>('[data-testid="settings-page"]')!;
}

async function chooseInSettings(lang: "en" | "vi" | null) {
  const appearance = document.querySelector<HTMLElement>('[data-testid="settings-appearance"]')!;
  await click(appearance.querySelector('[role="combobox"]'));
  const option = lang === null ? [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => !o.hasAttribute("lang")) : document.querySelector<HTMLElement>(`[role="option"][lang="${lang}"]`);
  await waitFor(() => option !== undefined && option !== null, "the languages");
  await click(option!);
  await settle(4);
}

describe("the shell and Settings → Language", () => {
  test("the shell in Vietnamese: title area, navigation, tabs, status bar; Settings switches it to English live and writes the account", async () => {
    await useLanguage("vi");
    const { fake, container } = await shell();
    expect(document.querySelector("header")?.getAttribute("aria-label")).toBe("Vùng tiêu đề");
    expect(document.querySelector('[data-pane="rail"]')?.getAttribute("aria-label")).toBe("Công cụ");
    expect(document.querySelector('[data-slot="tabs-list"]')?.getAttribute("aria-label")).toBe("Các tab");
    await waitFor(() => tabTrigger()?.textContent?.trim() === "Tick", "the Echo tab titled in Vietnamese");
    expect(await axeViolations(container)).toEqual([]);

    const page = await openSettings();
    const title = () => page.querySelector('[data-testid="settings-appearance"] nav')?.textContent;
    expect(title()).toBe("Cài đặtGiao diện");
    expect(page.querySelector('[data-testid="settings-appearance"] [role="combobox"]')?.getAttribute("aria-label")).toBe("Ngôn ngữ");
    expect(await axeViolations(page)).toEqual([]);
    await chooseInSettings("en");
    await waitFor(() => document.documentElement.lang === "en", "English");
    expect(title()).toBe("SettingsAppearance");
    await waitFor(() => tabTrigger()?.textContent?.trim() === "Ticks", "the tab re-titled");
    expect(fake.server.calls.filter((c) => c.procedure === "app.preferences.set").map((c) => c.input)).toEqual([{ locale: "en" }]);
    expect(stored()).toBe("en");
  });

  test("a language the account refused stays for this browser, and a toast says it was not saved", async () => {
    const { fake } = await shell();
    fake.server.preferencesFail = true;
    await openSettings();
    await chooseInSettings("vi");
    await waitFor(() => document.documentElement.lang === "vi", "Vietnamese");
    await waitFor(() => (document.body.textContent ?? "").includes("Chưa lưu được ngôn ngữ vào tài khoản"), "the toast");
    expect(stored()).toBe("vi");
  });

  test("Same as the browser clears the account's language", async () => {
    const { fake } = await shell();
    await openSettings();
    await chooseInSettings(null);
    expect(fake.server.calls.filter((c) => c.procedure === "app.preferences.set").map((c) => c.input)).toEqual([{ locale: null }]);
    expect(stored()).toBeNull();
  });

  test("the shell and Settings have no text outside a message in the pseudo-language", async () => {
    await useLanguage("pseudo");
    await shell();
    // Tool names, the profile, the person, the server and the version are data.
    const allowed = [...DATA, ...NOT_YET, "Mightyconsole", "Echo", "NATS", "Kafka", "Docker", "Kubernetes", "Temporal", "LangGraph", "US", "https", "K", "Uy", "Son", "uy.son", "corp.example", "admin", "localhost", "0.1.0", "UI", "SO", "Ticks", "Ping", "Messages", "Composer"];
    const parts = ["header", '[data-pane="rail"]', '[data-pane="sidebar"]', '[data-slot="status-bar"]'];
    const found: Record<string, string[]> = {};
    for (const selector of parts) {
      const root = document.querySelector(selector);
      if (!root) continue;
      const words = leftovers(root, allowed);
      if (words.length > 0) found[selector] = words;
    }
    const page = await openSettings();
    for (const id of ["settings-appearance"]) {
      const words = leftovers(page.querySelector(`[data-testid="${id}"]`)!, [...allowed, "Aurora", "Byterygon", "English", "Tiếng", "Việt"]);
      if (words.length > 0) found[id] = words;
    }
    expect(found).toEqual({});
  });
});

describe("the app's instance", () => {
  test("is back in English after each test", () => {
    expect(i18n.language).toBe("en");
  });
});
