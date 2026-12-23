// The shape of an acceptance checklist (TSK-87): one file per build task in `checklists/`, each item
// of the spec's section 18 list with the checks that prove it. A tool task wires its own file; the
// harness (`acceptance.mts`) runs them and saves the evidence.
import type { Page } from "../ui/scripts/cdp.ts";

/** What a browser check gets: a fresh page on the running server, and a way to save evidence. */
export interface BrowserContext {
  page: Page;
  /** `https://localhost:<port>`, the server's public origin. */
  origin: string;
  /** `http://127.0.0.1:<port>`, the server's plain loopback codec listener (`--codec-listen`, TSK-103). */
  codecOrigin: string;
  /** Waits until `expression` holds in the page (with the `__mc` helpers of cdp.ts); throws after the timeout. */
  until: (expression: string, what: string, timeoutMs?: number) => Promise<void>;
  /** Evaluates `expression` with the helpers. */
  run: <T = unknown>(expression: string) => Promise<T>;
  /** Saves a screenshot of the page as evidence (`screenshots/<item>-<name>.png`). */
  shot: (name: string) => Promise<void>;
  /** Another page in a browser context of its own: no session, so it shows the sign-in page. */
  signedOutPage: (locale?: "en" | "vi") => Promise<{ page: Page; until: BrowserContext["until"]; shot: BrowserContext["shot"] }>;
  /** Credentials and addresses of the lab (`lab/.generated/credentials.json`), when it is up. */
  lab: Record<string, unknown> | null;
}

export type Check =
  /** `cargo test -p mightyconsole-server --tests -- <filter>`: passes when at least one test ran and none failed. */
  | { kind: "cargo"; filter: string; features?: string[]; env?: Record<string, string>; label?: string }
  /** One UI test file, or the tests in it whose name contains `name`. */
  | { kind: "vitest"; file: string; name?: string; label?: string }
  /** Any program, from the repository root unless `cwd`; `{evidence}`, `{repo}`, `{server}` and `{ui}`
   * are replaced. Skipped (not failed) when one of `requires` is not on PATH. */
  /** `notes`: the output's `acceptance note: …` lines are added to the verdict's detail. */
  | { kind: "command"; argv: string[]; label: string; cwd?: string; env?: Record<string, string>; requires?: string[]; again?: boolean; notes?: boolean }
  /** Starts the server with `args` (and a fresh `--data`), waits for its startup lines, matches them. */
  | { kind: "server"; args: string[]; expect: RegExp[]; label: string }
  /** Drives the UI on the running server in a headless browser. */
  | {
      kind: "browser";
      label: string;
      run: (ctx: BrowserContext) => Promise<void>;
      /** The page's language: English by default, as every walk (DOC-26 §3.12); the vi walk asks for "vi". */
      locale?: "en" | "vi";
    }
  /** Something a person checks and links in the PR (a CI run, a manual flow). */
  | { kind: "manual"; label: string };

export interface Item {
  /** Short, unique in its checklist: `<checklist>/<id>` names it on the command line. */
  id: string;
  /** The spec's words. */
  text: string;
  /** Needs the test lab (the checklist's `lab` profiles) to be up. */
  lab?: boolean;
  /** Empty: not wired yet (the tool task wires it). */
  checks: Check[];
}

export interface Checklist {
  id: string;
  task: string;
  title: string;
  /** Repository path that exists once the task's code is in; until then the checklist is skipped. */
  builtWhen: string;
  /** Lab compose profiles its lab items need. */
  lab: string[];
  items: Item[];
}

export const cargo = (filter: string, options: { features?: string[]; env?: Record<string, string>; label?: string } = {}): Check => ({ kind: "cargo", filter, ...options });
export const vitest = (file: string, name?: string): Check => ({ kind: "vitest", file, ...(name ? { name } : {}) });
export const command = (label: string, argv: string[], options: { cwd?: string; env?: Record<string, string>; requires?: string[]; again?: boolean } = {}): Check => ({ kind: "command", label, argv, ...options });
export const server = (label: string, args: string[], expect: RegExp[]): Check => ({ kind: "server", label, args, expect });
export const browser = (label: string, run: (ctx: BrowserContext) => Promise<void>, options: { locale?: "en" | "vi" } = {}): Check => ({ kind: "browser", label, run, ...options });
export const manual = (label: string): Check => ({ kind: "manual", label });

/**
 * A list table sorted and resized as a person does (TSK-218): the column's head until it says
 * ascending, then Alt+Shift+Right on it, which pins the columns and keeps their widths in this
 * browser. Returns what puts the table back, for the walks that share the browser.
 */
export async function sortAndResize(ctx: Pick<BrowserContext, "run" | "until">, table: string, column: string): Promise<() => Promise<void>> {
  const element = `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) table[aria-label='${table}']")].find((t) => t.offsetParent !== null)`;
  const head = `[...(${element})?.querySelectorAll("thead th") ?? []].find((th) => th.textContent.trim() === ${JSON.stringify(column)})`;
  const press = `__mc.click(${head}.querySelector("button"))`;
  await ctx.until(`${head}?.querySelector("button")`, `the ${column} head of ${table}`);
  await ctx.run(press);
  await ctx.until(`${head}.getAttribute("aria-sort") === "ascending"`, `${table} sorted by ${column}`);
  // Before any resize no sort button's label is cut (jsdom has no layout to show it).
  const cut = await ctx.run<string>(`[...(${element}).querySelectorAll("thead [data-slot=table-sort] > span:first-child")].filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent).join(", ")`);
  if (cut) throw new Error(`${table}: head labels are cut: ${cut}`);
  const width = await ctx.run<number>(`${head}.getBoundingClientRect().width`);
  for (let i = 0; i < 4; i++) {
    await ctx.run(`${head}.querySelector("button").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, shiftKey: true, bubbles: true, cancelable: true })) || true`);
  }
  await ctx.until(`${head}.getBoundingClientRect().width > ${String(width + 40)} && Object.keys(localStorage).some((k) => /^mightyconsole:@[^:]+:columns\\./.test(k))`, `${column} of ${table} widened and kept`);
  return async () => {
    await ctx.run(press);
    await ctx.until(`${head}.getAttribute("aria-sort") === "descending"`, `${table} sorted the other way`);
    await ctx.run(press);
    await ctx.until(`!${head}.hasAttribute("aria-sort")`, `${table} in its own order`);
    await ctx.run(`Object.keys(localStorage).filter((k) => /^mightyconsole:@[^:]+:columns\\./.test(k)).forEach((k) => localStorage.removeItem(k)) || true`);
  };
}

/**
 * Answers the server's destroy confirmation (DOC-25 §3.3.6) as a person does: waits for its
 * dialog after a destroy was asked for, types the phrase it shows, confirms, and waits for it to
 * close. Every Destructive call needs it, the caller's own connections included.
 */
export async function confirmDestroy(ctx: Pick<BrowserContext, "run" | "until">, what: string): Promise<void> {
  const dialog = `document.querySelector("[data-confirmation-phrase]:not([data-confirmation-phrase=''])")`;
  await ctx.until(dialog, `the server's confirmation of ${what}`);
  await ctx.run(`__mc.type(${dialog}.querySelector("input"), ${dialog}.getAttribute("data-confirmation-phrase"))`);
  await ctx.until(`!${dialog}.querySelector("button[type=submit]").disabled`, `the confirmation of ${what}, typed`);
  await ctx.run(`__mc.click(${dialog}.querySelector("button[type=submit]"))`);
  await ctx.until(`!document.querySelector("[data-confirmation-phrase]")`, `${what} confirmed`);
}
