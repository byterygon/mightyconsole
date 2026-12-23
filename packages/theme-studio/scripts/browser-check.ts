#!/usr/bin/env node
// The Theme Studio in a real browser (TSK-48). Builds dist/ with the package's Vite config, then
// drives Chromium over the DevTools protocol (Node's own WebSocket; no Playwright or Puppeteer):
//
//   - from a folder (file://) and from a loopback static server, the Studio renders with no
//     script error, and every request it makes is to its own files (file:, or the loopback server)
//     or a data:/blob: URL: nothing else, ever;
//   - a first visit shows a card for every built-in look, drawn by its own tokens, and keeps nothing;
//   - each look, chosen there, is the copy `by-tokens preset create` makes: every export, clicked
//     through Use this theme and saved by the browser's own download, is byte for byte what
//     `by-tokens export <format> --theme <name>.theme.json` prints for it;
//   - an edit by keyboard changes the samples at once, is undone and redone by keyboard, lands in the
//     address and in this browser with no Save, and survives a reload;
//   - a share link opens the same theme and view; a theme that is hard to read is fixed in one press;
//     a pasted shadcn globals.css opens;
//   - Monaco (the SQL editor screen) starts, with its worker, from file://.
//
// It reports the bundle size and the time until the Studio is interactive.
//
//   node scripts/browser-check.ts [--json] [--presets <a,b>] [--screenshot <dir>]
//
// The browser is $BYTERYGON_BROWSER, else Chrome, Chromium or Edge (the same search as
// @byterygon/ui's browser check). Without one the check is skipped (exit 0) unless
// BYTERYGON_REQUIRE_BROWSER=1 (CI). Exit codes: 0 ok or skipped, 1 a check failed, 2 bad command
// line. CI runs it in a network namespace with only loopback.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { EXPORT_FORMATS } from "@byterygon/design-tokens/build";
import { encodeState, presetLabel } from "@byterygon/design-tokens";
import { findBrowser } from "../../ui/scripts/browser-check.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const TOKENS = join(ROOT, "..", "design-tokens");

const failures: string[] = [];
const check = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
  return ok;
};

// ---------------------------------------------------------------------------------------------
// DevTools protocol

type Params = Record<string, unknown>;
interface Message {
  id?: number;
  method?: string;
  params?: Params;
  sessionId?: string;
  result?: Params;
  error?: { message: string };
}

class Cdp {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (v: Params) => void; reject: (e: Error) => void }>();
  private readonly listeners = new Set<(m: Message) => void>();
  private readonly socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) waiter?.reject(new Error(message.error.message));
        else waiter?.resolve(message.result ?? {});
      } else for (const listener of this.listeners) listener(message);
    });
    // A dead browser answers nothing: every call still waiting fails, not hangs.
    const lost = () => {
      for (const [id, waiter] of this.pending) {
        this.pending.delete(id);
        waiter.reject(new Error("CDP socket closed"));
      }
    };
    socket.addEventListener("close", lost);
    socket.addEventListener("error", lost);
  }
  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)), { once: true });
    });
  }
  /** Rejects with the method's name when the page does not answer in `timeoutMs`; no retry. */
  send(method: string, params: Params = {}, sessionId?: string, timeoutMs = 60_000): Promise<Params> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} did not answer in ${timeoutMs / 1000} s`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(listener: (m: Message) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  close(): void {
    this.socket.close();
  }
}

async function launch(binary: string, profile: string): Promise<{ child: ChildProcess; url: string }> {
  const args = [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-extensions",
    "--metrics-recording-only",
    "--password-store=basic",
    "--use-mock-keychain",
    "--window-size=1440,1000",
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const child = spawn(binary, args, { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise<string>((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`the browser did not start:\n${stderr}`)), 30_000);
    child.stderr!.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the browser exited (${code}):\n${stderr}`));
    });
  });
  return { child, url };
}

interface Page {
  evaluate: <T>(expression: string) => Promise<T>;
  navigate: (url: string) => Promise<void>;
  /** `modifiers`: 2 is Ctrl, 8 is Shift. */
  key: (key: string, code: string, keyCode: number, modifiers?: number) => Promise<void>;
  /** Types text into the field that has the keyboard. */
  type: (text: string) => Promise<void>;
  screenshot: (path: string) => Promise<void>;
  requests: string[];
  errors: string[];
}

async function openPage(cdp: Cdp): Promise<Page> {
  const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
  const send = (method: string, params: Params = {}) => cdp.send(method, params, sessionId);
  const requests: string[] = [];
  const errors: string[] = [];
  let loaded: (() => void) | undefined;
  cdp.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Network.requestWillBeSent") requests.push(String((m.params!["request"] as { url: string }).url));
    if (m.method === "Network.webSocketCreated") requests.push(String(m.params!["url"]));
    if (m.method === "Runtime.exceptionThrown") errors.push(JSON.stringify((m.params!["exceptionDetails"] as { exception?: { description?: string } }).exception?.description ?? m.params!["exceptionDetails"]));
    if (m.method === "Runtime.consoleAPICalled" && m.params!["type"] === "error") errors.push(`console.error: ${JSON.stringify((m.params!["args"] as { value?: unknown; description?: string }[]).map((a) => a.value ?? a.description))}`);
    if (m.method === "Log.entryAdded") {
      const entry = m.params!["entry"] as { level: string; text: string; url?: string };
      if (entry.level === "error") errors.push(`log: ${entry.text} ${entry.url ?? ""}`);
    }
    if (m.method === "Page.loadEventFired") loaded?.();
  });
  for (const method of ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable"]) await send(method);
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const evaluate = async <T>(expression: string): Promise<T> => {
    const result = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true })) as { result: { value: T }; exceptionDetails?: { exception?: { description?: string }; text: string } };
    if (result.exceptionDetails) throw new Error(`${expression.slice(0, 120)}: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    return result.result.value;
  };
  return {
    evaluate,
    async navigate(url) {
      // Through about:blank, so a URL that differs only in its hash is a fresh load too (a
      // same-document navigation fires no load event) and the Studio reads its state from scratch.
      for (const target of ["about:blank", url]) {
        const done = new Promise<void>((resolve) => (loaded = resolve));
        await send("Page.navigate", { url: target });
        await Promise.race([done, sleep(30_000).then(() => Promise.reject(new Error(`loading ${target.slice(0, 80)} timed out`)))]);
      }
    },
    async key(key, code, keyCode, modifiers = 0) {
      for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
    },
    async type(text) {
      await send("Input.insertText", { text });
    },
    async screenshot(path) {
      const { data } = (await send("Page.captureScreenshot", { format: "png" })) as { data: string };
      writeFileSync(path, Buffer.from(data, "base64"));
    },
    requests,
    errors,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(page: Page, expression: string, what: string, timeout = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await page.evaluate<T>(expression);
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

// In-page helpers: find a button by its name and click it (React and Base UI handle the event).
const CLICK = (name: string, within = "") =>
  `(() => { const el = [...document.querySelectorAll(${JSON.stringify(`${within} button, ${within} [role="tab"]`)})].find((e) => (e.getAttribute("aria-label") ?? e.textContent).trim() === ${JSON.stringify(name)}); if (!el || el.disabled) return false; el.click(); return true; })()`;
const FOCUS = (selector: string) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); el.select?.(); return true; })()`;
const READY = `document.querySelector("[data-theme-studio]") !== null && document.documentElement.dataset.theme !== undefined`;
const EDITING = `${READY} && document.querySelector('[data-studio-sample][data-studio-look="now"]') !== null`;
/** A variable of the theme under edit, where the samples read it. */
const VAR = (name: string, element = '[data-studio-look="now"]') => `getComputedStyle(document.querySelector(${JSON.stringify(element)})).getPropertyValue(${JSON.stringify(name)}).trim()`;
const NAME = `document.querySelector('input[aria-label="Theme name"]')?.value`;
const CHECK = `document.querySelector("[data-check]")?.dataset.check`;
const KEPT = `JSON.parse(localStorage.getItem("byterygon.theme-studio.library") ?? '{"themes":[]}').themes`;
const STORED = `localStorage.getItem("byterygon.theme-studio.state")`;

// ---------------------------------------------------------------------------------------------
// The CLI side of the comparison: by-tokens itself, in this process.

type Run = (argv: string[], io: { stdout: (t: string) => void; stderr: (t: string) => void; cwd: string }) => Promise<number>;
async function cli(run: Run, cwd: string, argv: string[]): Promise<string> {
  let out = "";
  let err = "";
  const code = await run(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), cwd });
  if (code !== 0) throw new Error(`by-tokens ${argv.join(" ")} failed: ${err}`);
  return out;
}

// ---------------------------------------------------------------------------------------------

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

function serve(dir: string): Promise<Server> {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
    const file = join(dir, path === "/" ? "index.html" : path);
    if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function build(): Promise<void> {
  const vite = await import("vite");
  await vite.build({ root: ROOT, configFile: join(ROOT, "vite.config.ts"), logLevel: "error" });
}

function bundle() {
  return readdirSync(DIST).map((name) => {
    const data = readFileSync(join(DIST, name));
    return { name, bytes: data.length, gzip: gzipSync(data, { level: 9 }).length };
  });
}

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  const print = (doc: Record<string, unknown>, text: string) => process.stdout.write(json ? `${JSON.stringify({ schemaVersion: 1, command: "browser-check", ...doc })}\n` : `${text}\n`);
  const presetsFlag = argv.indexOf("--presets");
  const screenshotFlag = argv.indexOf("--screenshot");
  const unknown = argv.filter((arg, i) => !["--json", "--presets", "--screenshot"].includes(arg) && i !== presetsFlag + 1 && i !== screenshotFlag + 1);
  if (unknown.length > 0) {
    print({ ok: false, exitCode: 2, error: { code: "usage", message: `unknown argument ${unknown[0]}` } }, `error: unknown argument ${unknown[0]}\nusage: node scripts/browser-check.ts [--json] [--presets a,b] [--screenshot <dir>]`);
    return 2;
  }
  const binary = findBrowser();
  if (!binary) {
    const message = "no Chromium-family browser found (set BYTERYGON_BROWSER to its executable)";
    if (process.env["BYTERYGON_REQUIRE_BROWSER"] === "1") {
      print({ ok: false, exitCode: 1, failures: [message] }, `error: ${message}`);
      return 1;
    }
    print({ ok: true, exitCode: 0, skipped: message }, `skipped: ${message}`);
    return 0;
  }

  const allPresets = readdirSync(join(TOKENS, "themes")).filter((f) => f.endsWith(".theme.json")).map((f) => f.slice(0, -".theme.json".length)).sort();
  const presets = presetsFlag === -1 ? allPresets : argv[presetsFlag + 1]!.split(",");
  const shots = screenshotFlag === -1 ? undefined : argv[screenshotFlag + 1]!;
  if (shots) mkdirSync(shots, { recursive: true });

  const work = mkdtempSync(join(tmpdir(), "theme-studio-browser-"));
  const downloads = join(work, "downloads");
  const themes = join(work, "themes");
  mkdirSync(downloads);
  mkdirSync(themes);
  const report: Record<string, unknown> = { presets, formats: EXPORT_FORMATS.map((f) => f.format) };
  let browser: { child: ChildProcess; url: string } | undefined;
  let server: Server | undefined;
  let cdp: Cdp | undefined;
  try {
    await build();
    report["bundle"] = bundle();
    const { run } = (await import(pathToFileURL(join(TOKENS, "dist", "cli", "main.js")).href)) as { run: Run };

    browser = await launch(binary, join(work, "profile"));
    cdp = await Cdp.connect(browser.url);
    report["browserVersion"] = ((await cdp.send("Browser.getVersion")) as { product: string }).product;
    const finished = new Map<string, string>();
    cdp.on((m) => {
      if (m.method === "Browser.downloadWillBegin") finished.set(String(m.params!["guid"]), "");
      if (m.method === "Browser.downloadProgress" && m.params!["state"] === "completed") finished.set(String(m.params!["guid"]), "done");
    });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: downloads, eventsEnabled: true });
    const page = await openPage(cdp);
    const studio = pathToFileURL(join(DIST, "index.html")).href;

    const press = async (name: string, within = "") => check(await page.evaluate<boolean>(CLICK(name, within)), `the ${name} button exists and can be pressed`);
    const shot = async (name: string) => {
      if (!shots) return;
      await sleep(600);
      await page.screenshot(join(shots, `${name}.png`));
    };
    const presetTheme = (name: string) => JSON.parse(readFileSync(join(TOKENS, "themes", `${name}.theme.json`), "utf8")) as { seeds?: { radius?: number } } & Record<string, unknown>;
    const radiusOf = (name: string) => `${presetTheme(name).seeds?.radius ?? 4}px`;
    /** The Studio as on a first visit. */
    const fresh = async () => {
      await page.navigate(studio);
      await page.evaluate(`localStorage.clear()`);
      await page.navigate(studio);
      await until(page, READY, "the Studio to render");
    };

    // 1. A first visit from file://: every look in its own theme, nothing kept.
    const start = Date.now();
    await page.navigate(studio);
    await until(page, READY, "the Studio to render");
    report["interactiveMs"] = Date.now() - start;
    await until(page, `document.querySelectorAll("[data-look-card] [data-studio-look]").length === ${allPresets.length}`, "a card for every look");
    for (const name of allPresets) {
      const own = await page.evaluate<string>(VAR("--by-radius-md", `[data-look-card="${name}"] [data-studio-look]`));
      check(own === radiusOf(name), `start: the ${name} card shows its own radius.md (${own})`);
    }
    await sleep(400);
    check(await page.evaluate<boolean>(`location.hash === "" && ${STORED} === null && ${KEPT}.length === 0`), "start: a first visit keeps nothing");
    await shot("start");

    // 2. A look, an edit by keyboard, undo and redo, the address, this browser, a reload.
    await press("Use this one: Byterygon");
    await until(page, EDITING, "the copy of Byterygon to open");
    check((await page.evaluate<string>(NAME)) === "Byterygon copy", "the copy is called Byterygon copy");
    check((await page.evaluate<string>(VAR("--by-radius-md"))) === "4px", "the samples have the look's corners");
    await until(page, `${STORED} !== null`, "the opened look to be stored");
    const before = await page.evaluate<string>(`location.hash`);
    check(await page.evaluate<boolean>(FOCUS('input[type="range"]')), "the Corners slider exists");
    for (let i = 0; i < 4; i += 1) await page.key("ArrowRight", "ArrowRight", 39);
    await until(page, `${VAR("--by-radius-md")} === "8px"`, "the corners edit to apply");
    await page.key("z", "KeyZ", 90, 2);
    await until(page, `${VAR("--by-radius-md")} === "4px"`, "Ctrl+Z to undo the whole move");
    await page.key("Z", "KeyZ", 90, 2 + 8);
    await until(page, `${VAR("--by-radius-md")} === "8px"`, "Shift+Ctrl+Z to redo it");
    // The Studio keeps the theme 150 ms after the last change: wait for the edited state in every place.
    await until(page, `location.hash.startsWith("#by=1&theme=") && location.hash !== ${JSON.stringify(before)} && ${STORED} === location.hash && ${KEPT}[0]?.theme.name === "byterygon-copy"`, "the edited theme to reach the address and this browser");
    await page.navigate(studio);
    await until(page, EDITING, "the Studio to open the last theme again");
    check((await page.evaluate<string>(VAR("--by-radius-md"))) === "8px", "a reload without the hash restores the edited theme from browser storage");
    await press("Dark");
    await until(page, `document.querySelector("[data-studio-sample]").dataset.theme === "dark"`, "the Dark switch");
    check((await page.evaluate<string>(`getComputedStyle(document.querySelector("[data-studio-sample]")).colorScheme`)) === "dark", "Dark sets color-scheme: dark on the sample");
    await shot("edit-dark");
    await press("SQL editor");
    await until(page, `document.querySelector('[data-studio-sample] .monaco-editor') !== null`, "Monaco to start from file://", 30_000);
    await shot("sql");

    // 2b. The share link, opened in a fresh load; and the field for a pasted rgb().
    await press("Themes");
    await press("Use this one: Terminal");
    await until(page, `${NAME} === "Terminal copy"`, "the copy of Terminal to open");
    check(await page.evaluate<boolean>(FOCUS('input[aria-labelledby="studio-main"]')), "the Main colour field exists");
    await page.type("rgb(14, 124, 134)");
    await page.key("Enter", "Enter", 13);
    await until(page, `document.querySelector('input[aria-labelledby="studio-main"]').value === "#0e7c86"`, "a pasted rgb() to be the main colour");
    await press("Use this theme…");
    await until(page, CLICK("Share a link", '[role="dialog"]'), "Share a link");
    const link = await until<string>(page, `document.querySelector("#studio-share-link")?.value`, "the share link");
    check(link.startsWith(`${studio}#by=1&theme=`), `share link: the Studio's address with the state hash (${link.slice(0, 80)})`);
    await page.navigate("about:blank");
    await page.navigate(link);
    await until(page, EDITING, "the Studio from the share link");
    check((await page.evaluate<string>(NAME)) === "Terminal copy" && (await page.evaluate<string>(VAR("--by-radius-md"))) === radiusOf("terminal"), "share link: opens the shared theme");
    check((await page.evaluate<string>(`document.querySelector("[data-studio-sample]").dataset.theme`)) === "dark", "share link: opens the shared view (Terminal is dark first)");

    // 2c. A theme whose secondary text is hard to read in light: one press fixes it with the engine's fix.
    const faded = { schemaVersion: 1, name: "faded", overrides: { "color.neutral.11": "oklch(0.7 0.012 275)" } };
    await page.navigate(`${studio}${await encodeState({ theme: faded, mode: "light" })}`);
    await until(page, EDITING, "the faded theme to render");
    check((await page.evaluate<string>(CHECK)) === "fail", "check: the faded theme is hard to read");
    await shot("hard-to-read");
    await press("Make readable");
    await until(page, `${CHECK} === "ok"`, "Make readable to clear every failure");
    await until(page, `${KEPT}.find((kept) => kept.theme.name === "faded")?.theme.overrides["color.neutral.11"] === "oklch(0.49 0.012 275)"`, "the fix to be kept in the theme");

    // 2d. A pasted stock shadcn globals.css, read and opened.
    await press("Themes");
    await press("Open a theme file or link…");
    await until(page, FOCUS('[role="dialog"] textarea'), "the Open dialog");
    await page.type(readFileSync(join(TOKENS, "test", "fixtures", "shadcn-v4.css"), "utf8"));
    await press("Open theme", '[role="dialog"]');
    await until(page, `document.querySelector('[data-studio-look="now"]') !== null && ${VAR("--by-radius-md")} === "10px"`, "the imported theme (radius 0.625rem) to apply");
    check(await page.evaluate<boolean>(`document.body.textContent.includes("Opened with changes")`), "import: says that something was changed");
    await shot("import");

    // 3. Every look chosen on the start screen, every export through the dialog, against by-tokens.
    await fresh();
    await page.evaluate(`localStorage.setItem("byterygon.theme-studio.advanced", "true")`);
    const DOWNLOAD = CLICK("Download", '[role="dialog"]');
    const exportsChecked: string[] = [];
    for (const preset of presets) {
      const label = presetLabel(preset);
      const copy = `${label} copy`.toLowerCase().replaceAll(" ", "-");
      const file = join(themes, `${copy}.theme.json`);
      await cli(run, themes, ["preset", "create", copy, "--from", preset, "--out", file]);
      await page.navigate(studio);
      await page.evaluate(`localStorage.removeItem("byterygon.theme-studio.state")`);
      await page.navigate(studio);
      await until(page, READY, "the start screen");
      await press(`Use this one: ${label}`);
      await until(page, EDITING, `${preset} to render`);
      check((await page.evaluate<string>(VAR("--by-radius-md"))) === radiusOf(preset), `${preset}: radius.md is ${radiusOf(preset)} in the samples`);
      await shot(preset);
      await press("Use this theme…");
      for (const info of EXPORT_FORMATS) {
        const download = info.download(copy);
        await until(page, `(() => { const b = document.querySelector('[role="dialog"] [data-format="${info.format}"]'); if (!b) return false; b.click(); return true; })()`, `${preset}: format ${info.format} in the dialog`);
        await until(page, `[...document.querySelectorAll('[role="dialog"] section span')].some((e) => e.textContent === ${JSON.stringify(download)})`, `${preset} ${info.format}: the file ${download}`);
        const known = new Set(finished.keys());
        await until(page, DOWNLOAD, `${preset} ${info.format}: the Download button`, 30_000);
        const deadline = Date.now() + 20_000;
        let guid: string | undefined;
        while (!(guid = [...finished].find(([id, state]) => !known.has(id) && state === "done")?.[0])) {
          if (Date.now() > deadline) throw new Error(`${preset} ${info.format}: the download did not finish`);
          await sleep(25);
        }
        const saved = readFileSync(join(downloads, guid), "utf8");
        const printed = await cli(run, themes, ["export", info.format, "--theme", file]);
        if (check(saved === printed, `${preset} ${info.format}: the Studio download (${saved.length} chars) differs from by-tokens export (${printed.length} chars)`)) exportsChecked.push(`${preset}/${info.format}`);
      }
    }
    report["exportsChecked"] = exportsChecked.length;

    // 4. Every request so far was the Studio's own file or a data:/blob: URL.
    const foreign = page.requests.filter((url) => !/^(file:|data:|blob:)/.test(url));
    check(foreign.length === 0, `file://: requests outside the Studio's files: ${foreign.slice(0, 5).join(", ")}`);
    report["requests"] = { file: page.requests.length };

    // 5. The same build from a loopback static server.
    server = await serve(DIST);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const served = await openPage(cdp);
    const paper = JSON.parse(readFileSync(join(TOKENS, "themes", "paper.theme.json"), "utf8")) as Record<string, unknown>;
    await served.navigate(`${origin}/${await encodeState({ theme: paper, mode: "dark" })}`);
    await until(served, EDITING, "the Studio from the static server");
    check((await served.evaluate<string>(`document.querySelector("[data-studio-sample]").dataset.theme`)) === "dark", "static server: the hash's mode applies");
    check((await served.evaluate<string>(VAR("--by-radius-md"))) === radiusOf("paper"), "static server: Paper's radius applies");
    check(await served.evaluate<boolean>(CLICK("SQL editor")), "static server: the SQL editor screen");
    await until(served, `document.querySelector('[data-studio-sample] .monaco-editor') !== null`, "Monaco from the static server", 30_000);
    const offOrigin = served.requests.filter((url) => !url.startsWith(`${origin}/`) && !/^(data:|blob:)/.test(url));
    check(offOrigin.length === 0, `static server: requests to other origins: ${offOrigin.slice(0, 5).join(", ")}`);
    report["requests"] = { file: page.requests.length, server: served.requests.length };

    check(page.errors.length === 0, `file://: errors in the page: ${page.errors.slice(0, 5).join(" | ")}`);
    check(served.errors.length === 0, `static server: errors in the page: ${served.errors.slice(0, 5).join(" | ")}`);
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  } finally {
    cdp?.close();
    if (browser) {
      const exited = new Promise((resolve) => browser!.child.once("exit", resolve));
      browser.child.kill();
      await Promise.race([exited, sleep(5000)]);
    }
    server?.close();
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  report["failures"] = failures;
  const ok = failures.length === 0;
  const sizes = (report["bundle"] as { name: string; bytes: number; gzip: number }[] | undefined) ?? [];
  const lines = [
    `browser: ${String(report["browserVersion"] ?? binary)}`,
    `bundle: ${sizes.map((s) => `${s.name} ${(s.bytes / 1024).toFixed(0)} kB (${(s.gzip / 1024).toFixed(0)} kB gzip)`).join(", ")}`,
    report["interactiveMs"] !== undefined ? `interactive from file:// in ${String(report["interactiveMs"])} ms (cold profile)` : "",
    report["exportsChecked"] !== undefined ? `exports: ${String(report["exportsChecked"])} downloads (${presets.length} presets x ${EXPORT_FORMATS.length} formats) equal to by-tokens export` : "",
    ok ? "browser check passed." : failures.map((f) => `error: ${f}`).join("\n"),
  ].filter(Boolean);
  print({ ok, exitCode: ok ? 0 : 1, ...report }, lines.join("\n"));
  return ok ? 0 : 1;
}

// Exit explicitly: Vite's build leaves handles open that would keep the process alive.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main(process.argv.slice(2)));
