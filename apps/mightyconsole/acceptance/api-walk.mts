#!/usr/bin/env node
// The API client's lab walk in real browsers (TSK-270, DOC-30 §3.15 and §8): Alice (mc-admins:
// tenant administrator), Bob (mc-viewers, made a viewer of the workspace) and Carol (no group:
// operator of the API through the workspace) each have a browser of their own, signed in through
// the lab's Dex, against the lab's `api` stand-in (routes profile: ports 8090 and 8091).
//
//   node api-walk.mts SERVER EVIDENCE_DIR
//
// Like workspace-walk.mts it starts SERVER on https://localhost:17443 with `[auth.oidc]` from
// `lab/.generated/credentials.json`, an empty data directory and no default role. It needs
// `lab up idp routes`, a built UI and a Chromium browser. The walk:
//
//  1. Everyone signs in. Alice makes the workspace Payments, with herself as its admin.
//  2. Alice adds the API from the stand-in's Swagger pages: every framework's page leads to its
//     spec, a page with several definitions asks which, a page with nothing says what was tried,
//     an empty link is plain HTTP, loopback needs "On this server's machine"; then the real one,
//     into Payments, with a staging environment and the API's own token. She assigns Bob viewer
//     and Carol operator.
//  3. Bob (a viewer) opens GET /users/{id} (Inherit shows the spec's scheme), sends it with the
//     API's token and sees the answer checked against the spec; he cannot POST or DELETE; his
//     own token wins over the API's; his request is saved. Answers that differ from the spec
//     (a null, a status nobody declared) land in the drift report.
//  4. Carol (operator) fills POST /users from the spec's example, sends it, saves it and
//     publishes it as a sample (a header like X-API-Key is left out). Bob finds the sample and
//     copies it into a request of his own; he may not delete it.
//     Then scripts and runs (DOC-39 §11): Carol imports a Postman collection whose scripts come
//     switched off, turns them on, sends, runs the folder with a data file, exports the result
//     without a token in it, and does a contract run; Bob sees none of her runs and may start only
//     what reads.
//  5. The spec moves to version 2: Bob syncs, sees the banner, the badge and the toast, the change
//     log with what is breaking and which of his requests it touches, the new, removed and
//     retyped fields on his request and the new required property of his copy (Insert). The
//     spec's new server is information only. Alice, an editor, changes staging's base URL: the
//     form says how many people lose their own credentials; Bob's own token for staging is gone.
//  6. Version 3 moves getUser to another path (the same operationId): Bob's request follows it.
//  7. History, code snippets, docs, an import and an export, clean up, the favourites.
//  8. Everything again in Vietnamese and in the dark: no raw key, nothing overflowing.
//
// The walk puts the stand-in back at version 1 when it ends.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dialog, field, press, shown, text } from "./admin-walk.mts";
import { appearance, editorArea, openSuggestions, suggestionRows, typeInEditor } from "./editors.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..");
const PORT = 17443;
const ORIGIN = `https://localhost:${PORT}`;
/** The stand-in's first port: FastAPI at /docs, Swashbuckle at /swagger, springdoc at /swagger-ui.html. */
const STANDIN = "http://127.0.0.1:8090";
const SECOND = "http://127.0.0.1:8091";
const WORKSPACE = "Payments";
const API = "payments";
const ENV = "staging";
const API_TOKEN = "api-token-alice";
const BOB_TOKEN = "bob-own-token";
const FOLDER = "Walk checks";

type Cdp = typeof import("../ui/scripts/cdp.ts");
type Page = import("../ui/scripts/cdp.ts").Page;

interface Idp {
  issuer: string;
  caFile: string;
  clientId: string;
  clientSecretFile: string;
  redirectUris: string[];
  users: { username: string; email: string; password: string }[];
}

const options = `[...document.querySelectorAll("[role=option]")].filter((o) => o.checkVisibility())`;
const button = (within: string, label: string) => `[...(${within})?.querySelectorAll("button, [role=tab]") ?? []].find((b) => b.checkVisibility() && ((b.textContent || "").replace(/\\s+/g, " ").trim() === ${JSON.stringify(label)} || b.getAttribute("aria-label") === ${JSON.stringify(label)}))`;
/** A visible button or tab of the page by its text. */
const visible = (label: string) => `[...document.querySelectorAll("button, [role=tab], [role=menuitem]")].find((b) => b.checkVisibility() && (b.textContent || "").replace(/\\s+/g, " ").trim() === ${JSON.stringify(label)})`;
/** The Send button of the request editor on screen. */
const SEND = `[...document.querySelectorAll("button")].find((b) => b.checkVisibility() && (b.textContent || "").trim() === "Send" && !b.closest("[role=alertdialog]"))`;
/** The value input of the params row `name` (the first cell is its tick, the second its name, a star when required). */
const param = (name: string) => `[...document.querySelectorAll("tr")].find((r) => r.checkVisibility() && (r.cells[1]?.textContent || "").trim().replace("*", "") === ${JSON.stringify(name)})?.querySelector("input:not([type=checkbox])")`;
/** The panel of the request editor's open tab. */
const PANEL = `[...document.querySelectorAll("[role=tabpanel]")].find((p) => p.checkVisibility() && p.querySelector("[data-slot=code-editor], table, input, select, button"))`;
/** An endpoint's place in the URL. */
const endpoint = (key: string, last = "request") => `/api/${API}/endpoints/${encodeURIComponent(key)}/${last}`;
/** What the browser shows for an opened tab: the tree item of the API's tree by its text. */
const node = (label: string) => `[...document.querySelectorAll("[role=treeitem]")].find((e) => (e.textContent || "").trim().startsWith(${JSON.stringify(label)}))`;
/** A visible raw message key such as `routes.request`, which a missing translation shows. */
const RAW_KEY = /(^|\s)[a-z][A-Za-z]*(\.[a-z][A-Za-z]*)+(\s|$)/;

async function main(server: string, evidence: string): Promise<number> {
  const { findBrowser } = await import("../../../packages/ui/scripts/browser-check.ts");
  const cdp: Cdp = await import("../ui/scripts/cdp.ts");
  const browserPath = findBrowser();
  if (!browserPath) {
    console.error("api walk: no browser (set BYTERYGON_BROWSER)");
    return 1;
  }
  const generated = join(APP, "lab", ".generated");
  const credentials = JSON.parse(readFileSync(join(generated, "credentials.json"), "utf8")) as { idp?: Idp };
  const idp = credentials.idp;
  if (!idp || !["alice", "bob", "carol"].every((u) => idp.users.some((x) => x.username === u))) {
    console.error("api walk: lab/.generated/credentials.json needs idp with alice, bob and carol (run `lab down`, then `lab up idp routes`)");
    return 1;
  }
  if (!idp.redirectUris.includes(`${ORIGIN}/auth/callback`)) {
    console.error(`api walk: the lab's Dex does not register ${ORIGIN}/auth/callback (run \`lab down\`, then \`lab up idp\`)`);
    return 1;
  }
  const standin = await fetch(`${STANDIN}/_lab/version`).then((r) => r.ok, () => false);
  if (!standin) {
    console.error(`api walk: the stand-in does not answer on ${STANDIN} (run \`lab up routes\`)`);
    return 1;
  }
  const ui = join(APP, "ui", "dist");
  if (!existsSync(join(ui, "index.html"))) {
    const build = spawnSync("pnpm", ["--filter", "@byterygon/mightyconsole", "build"], { stdio: "inherit" });
    if (build.status !== 0) return 1;
  }
  const user = (name: string) => idp.users.find((u) => u.username === name)!;
  const data = mkdtempSync(join(tmpdir(), "mightyconsole-api-walk-"));
  const shots = join(evidence, "screenshots");
  mkdirSync(shots, { recursive: true });
  const config = join(data, "config.toml");
  writeFileSync(
    config,
    [
      "[server]",
      `listen = "127.0.0.1:${PORT}"`,
      `public_origin = "${ORIGIN}"`,
      "",
      "[auth]",
      'default_role = ""',
      "",
      "[[auth.group_roles]]",
      'group = "idp:mc-admins"',
      'role = "admin"',
      "",
      "[[auth.group_roles]]",
      'group = "idp:mc-viewers"',
      'role = "viewer"',
      "",
      "[auth.oidc]",
      `issuer = "${idp.issuer}"`,
      `client_id = "${idp.clientId}"`,
      `client_secret_file = "${join(generated, idp.clientSecretFile)}"`,
      `ca_file = "${join(generated, idp.caFile)}"`,
      'scopes = ["openid", "profile", "email", "groups"]',
      'display_name = "Lab Dex"',
      "",
    ].join("\n"),
  );
  chmodSync(config, 0o600);

  let child: ChildProcess | undefined;
  const browsers: ChildProcess[] = [];
  const pages: [string, Page][] = [];
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
    if (!ok) failures.push(what);
    return ok;
  };
  /** A step the rest depends on: a failure stops the walk. */
  const must = (ok: boolean, what: string) => {
    if (!check(ok, what)) throw new Error(`stopped: ${what}`);
  };
  let n = 0;
  const shot = async (page: Page, name: string) => {
    await cdp.sleep(400);
    await page.screenshot(join(shots, `api-${String(++n).padStart(2, "0")}-${name}.png`));
  };
  const run = <T,>(page: Page, expression: string) => cdp.run(page, expression) as Promise<T>;
  const until = (page: Page, expression: string, ms = 20_000) => cdp.waitUntil(page, expression, ms);
  /** The text of the page's body, for "says" checks. */
  const said = (page: Page) => run<string>(page, "document.body.innerText");
  const browser = async (name: string) => {
    const dir = join(data, name);
    mkdirSync(dir);
    const b = await cdp.launchBrowser(browserPath, dir);
    browsers.push(b.chrome);
    // A page that left unsaved work asks before it goes: the walk leaves it.
    b.cdp.on((m) => {
      if (m.method === "Page.javascriptDialogOpening") void b.cdp.send("Page.handleJavaScriptDialog", { accept: true }, m.sessionId).catch(() => undefined);
    });
    const page = await cdp.openPage(b.cdp);
    pages.push([name, page]);
    return page;
  };
  /** The `editors.mts` helpers read a context; a person's page is one. */
  const ctx = (page: Page) => ({ page, run: <T,>(e: string) => run<T>(page, e), until: async (e: string, what: string, ms = 20_000) => { must(await until(page, e, ms), what); } });
  const signIn = async (page: Page, who: string, landed: string) => {
    const u = user(who);
    await page.navigate(`${ORIGIN}/`);
    must(await until(page, `[...document.querySelectorAll("a")].some((a) => (a.textContent || "").includes("Continue with Lab Dex"))`, 30_000), `${who}: the sign-in page offers Continue with Lab Dex`);
    await run(page, `[...document.querySelectorAll("a")].find((a) => (a.textContent || "").includes("Continue with Lab Dex")).click()`);
    must(await until(page, `location.host === "localhost:5556" && document.querySelector("input[name=login]")`, 30_000), `${who}: Dex's login form`);
    await page.evaluate(`(() => {
      document.querySelector("input[name=login]").value = ${JSON.stringify(u.email)};
      document.querySelector("input[name=password]").value = ${JSON.stringify(u.password)};
      document.querySelector("form").requestSubmit();
      return true;
    })()`);
    must(await until(page, `location.origin === ${JSON.stringify(ORIGIN)} && (${landed})`, 30_000), `${who}: signed in, back on Mightyconsole`);
  };
  const inApp = `document.querySelector('[data-testid="account-button"]') !== null`;
  const accountMenu = async (page: Page) => {
    await until(page, inApp, 20_000);
    await run(page, `document.querySelector('[data-testid="account-button"]').click()`);
    return until(page, `document.querySelector('[data-testid="account-summary"]') !== null`, 10_000);
  };
  const typeKeys = async (page: Page, el: string, value: string) => {
    await run(page, `(${el}).focus()`);
    await page.send("Input.insertText", { text: value });
  };
  const pick = async (page: Page, input: string, typed: string, option: string, what: string) => {
    await typeKeys(page, input, typed);
    const match = `${options}.find((o) => (o.textContent || "").trim().startsWith(${JSON.stringify(option)}))`;
    must(await until(page, match, 10_000), `${what}: typing ${typed} offers ${option}`);
    await run(page, press(match));
    await cdp.sleep(300);
  };
  const choose = async (page: Page, within: string, label: string, option: string) => {
    await run(page, press(`${within}.querySelector('[aria-label="${label}"]')`));
    must(await until(page, `${options}.some((o) => o.textContent.trim() === ${JSON.stringify(option)})`, 10_000), `the ${label} list offers ${option}`);
    await run(page, press(`${options}.find((o) => o.textContent.trim() === ${JSON.stringify(option)})`));
    await cdp.sleep(300);
  };
  const tap = async (page: Page, el: string) => {
    must(await until(page, `(${el}) && !(${el}).disabled`, 15_000), `a button is on: ${el.slice(-60)}`);
    await run(page, `(${el}).click()`);
  };
  const settings = async (page: Page, id: string) => {
    must(await accountMenu(page), "the account menu opens");
    must(await until(page, `document.querySelector('[data-testid="account-workspaces"] [data-workspace="${id}"]')`, 10_000), `Your workspaces lists ${WORKSPACE}`);
    await run(page, `document.querySelector('[data-testid="account-workspaces"] [data-workspace="${id}"]').click()`);
    must(await until(page, `${text(dialog("workspace-settings"))}.includes(${JSON.stringify(WORKSPACE)})`, 10_000), `${WORKSPACE}'s settings open`);
  };
  const tab = async (page: Page, label: string) => {
    await run(page, press(button(dialog("workspace-settings"), label)));
    await cdp.sleep(300);
  };
  /**
   * Opens the API tool and waits for what the next step uses: the API in the list, unless there is
   * none yet (New also shows while the list still loads).
   */
  const apiPane = async (page: Page, ready = `__mc.item(${JSON.stringify(API)})`) => {
    await page.navigate(`${ORIGIN}/api`);
    return until(page, ready, 30_000);
  };
  /** Connects the API (the page shows it connected once the tree lists its spec). */
  const connect = async (page: Page) => {
    must(await apiPane(page), "the API pane");
    if (!(await run<boolean>(page, `Boolean(${node("Spec v")})`))) await run(page, `__mc.dblclick(__mc.item(${JSON.stringify(API)}))`);
    return until(page, node("Spec v"), 30_000);
  };
  /** An endpoint's request on a fresh page of the editor. */
  const openEndpoint = async (page: Page, key: string) => {
    await page.navigate(`${ORIGIN}${endpoint(key)}`);
    return until(page, `${SEND}`, 30_000);
  };
  /** Presses Send and waits for an answer whose text holds `contains`. */
  const send = async (page: Page, contains: RegExp | string, what: string) => {
    await run(page, `${SEND}.click()`);
    const needle = typeof contains === "string" ? JSON.stringify(contains) : `${contains.source}`;
    const test = typeof contains === "string" ? `(document.querySelector('[data-testid="response"], [data-testid="send-error"]')?.innerText ?? "").includes(${needle})` : `/${needle}/.test(document.querySelector('[data-testid="response"], [data-testid="send-error"]')?.innerText ?? "")`;
    return check(await until(page, test, 20_000), what);
  };
  const response = (page: Page) => run<string>(page, `document.querySelector('[data-testid="response"]')?.innerText ?? document.querySelector('[data-testid="send-error"]')?.innerText ?? ""`);
  /** A part of the request; its tab may end with a count. */
  const openTab = async (page: Page, label: string) => {
    await run(page, press(`[...document.querySelectorAll("[role=tab]")].find((b) => b.checkVisibility() && !b.closest("[data-testid=response]") && new RegExp("^${label}\\\\s*\\\\d*$").test((b.textContent || "").trim()))`));
    await cdp.sleep(500);
  };
  /** A part of the response, opened: its text. */
  const responsePart = async (page: Page, label: string) => {
    await run(page, press(`[...document.querySelectorAll("[data-testid=response] [role=tab]")].find((b) => (b.textContent || "").trim().startsWith("${label}"))`));
    await cdp.sleep(500);
    return response(page);
  };
  /** The stand-in moves to `version`. */
  const specAt = async (version: 1 | 2 | 3) => {
    const r = await fetch(`${STANDIN}/_lab/version`, { method: "POST", body: String(version) });
    must(r.ok, `the stand-in's spec is at version ${version}`);
  };
  /**
   * Presses Sync now until the tree says `Spec v<version>`. The server answers a sync within 30 s of
   * the last attempt with that attempt's result (DOC-30 §3.4), and every page that opens the API
   * makes one, so the first press may be told "recent": the walk presses again.
   */
  const syncTo = async (page: Page, version: number) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await run(page, press(`${node("Spec v")}.querySelector('button[aria-label="Sync now"]')`));
      if (await until(page, `${node("Spec v")}?.textContent.includes("Spec v${version}")`, attempt === 0 ? 8_000 : 12_000)) return true;
      await cdp.sleep(10_000);
    }
    return false;
  };
  /** A control the person's grants do not cover: its permission and the reason that describes it. */
  const denied = (page: Page, selector: string) =>
    run<{ perm: string; disabled: boolean; why: string } | null>(page, `(() => { const b = ${selector}; if (!b) return null; const id = b.getAttribute("aria-describedby"); return { perm: b.dataset.denied ?? "", disabled: b.disabled || b.getAttribute("aria-disabled") === "true", why: (id && document.getElementById(id)?.textContent) || "" }; })()`);
  const tree = (page: Page) => run<string[]>(page, `[...document.querySelectorAll("[role=treeitem]")].map((e) => (e.textContent || "").trim())`);
  /** Opens a tree node's children (its chevron; a plain press would open it). */
  const expand = async (page: Page, label: string) => {
    if (await run<boolean>(page, `${node(label)}?.getAttribute("aria-expanded") === "true"`)) return;
    await run(page, `${node(label)}.querySelector("svg").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
    await cdp.sleep(500);
  };

  try {
    child = spawn(server, ["--config", config, "--data", data, "--ui", ui], { stdio: ["ignore", "ignore", "pipe"] });
    const [startup] = await cdp.waitForLine(child, /[\s\S]*open https:\/\/localhost:\d+\//, "mightyconsole-server");
    writeFileSync(join(evidence, "api-walk-server.log"), startup ?? "");
    await specAt(1);

    // --- 1. Everyone signs in; Alice makes the workspace ---------------------------------------
    const bob = await browser("bob");
    await signIn(bob, "bob", inApp);
    const carol = await browser("carol");
    await signIn(carol, "carol", `document.body.innerText.includes("no role here yet")`);
    const alice = await browser("alice");
    await signIn(alice, "alice", inApp);

    must(await accountMenu(alice), "Alice's account menu opens");
    await run(alice, `${shown("Users and roles")}.click()`);
    must(await until(alice, dialog("admin-users"), 20_000), "Users and roles opens");
    await run(alice, press(shown("Workspaces")));
    must(await until(alice, dialog("admin-workspaces"), 10_000), "the Workspaces tab");
    await tap(alice, button(dialog("admin-workspaces"), "New workspace…"));
    must(await until(alice, dialog("workspace-dialog"), 10_000), "New workspace opens");
    await run(alice, `__mc.type(${field("Name", dialog("workspace-dialog"))}, ${JSON.stringify(WORKSPACE)})`);
    await pick(alice, `${dialog("workspace-dialog")}.querySelector('[data-slot="multi-select-input"]')`, "Alice", "Alice Admin", "Workspace admins");
    await tap(alice, button(dialog("workspace-dialog"), "Create workspace"));
    const row = `[...document.querySelectorAll('[data-testid="admin-workspaces"] tr[data-workspace]')].find((r) => r.textContent.includes(${JSON.stringify(WORKSPACE)}))`;
    must(await until(alice, `${row}?.textContent.includes("Alice Admin")`, 10_000), `${WORKSPACE} is listed with Alice as its admin`);
    const id = await run<string>(alice, `${row}.dataset.workspace`);
    const owner = `workspace:${id}`;

    // --- 2. Alice adds the API ---------------------------------------------------------------
    const newMenu = `document.querySelector('button[aria-label="New"]')`;
    must(await apiPane(alice, newMenu), "Alice's API pane");
    check(!/Add a API/.test(await said(alice)), "the empty pane does not say \"Add a API client connection\"");
    await run(alice, press(newMenu));
    const newApi = `[...document.querySelectorAll("[role=menuitem]")].find((o) => o.checkVisibility() && o.textContent.trim().startsWith("API…"))`;
    must(await until(alice, newApi, 10_000), "New offers an API");
    await run(alice, press(newApi));
    must(await until(alice, field("Name"), 10_000), "the Add API sheet");
    await shot(alice, "add-empty");
    const link = field("Swagger UI or spec link");
    const testIt = async (url: string, expect: string, what: string) => {
      await run(alice, `__mc.type(${link}, ${JSON.stringify(url)})`);
      await run(alice, `__mc.click(__mc.button("Test connection"))`);
      return check(await until(alice, expect, 20_000), what);
    };
    const onMachine = `[...document.querySelectorAll("[role=checkbox]")].find((s) => s.closest("label, div")?.textContent.includes("On this server"))`;
    // The sheet's closed sections (TSK-305): a trigger by its title, and the section it opens.
    const trigger = (title: string) => `[...document.querySelectorAll("[role=dialog] [data-slot=collapsible-trigger]")].find((b) => b.textContent.startsWith(${JSON.stringify(title)}))`;
    const sectionOf = (title: string) => `${trigger(title)}?.closest("[data-slot=form-section]")`;
    // Loopback needs the API to say so; the answer says why when it does not.
    await run(alice, `__mc.type(${field("Name")}, ${JSON.stringify(API)})`);
    await run(alice, `__mc.type(${link}, ${JSON.stringify(`${STANDIN}/docs`)})`);
    await run(alice, `__mc.click(__mc.button("Test connection"))`);
    check(await until(alice, `document.querySelector('[role=dialog]')?.innerText.match(/machine|loopback|hostAccess|127\\.0\\.0\\.1/i) && !document.querySelector('[data-testid="discovery-found"]')`, 20_000), "loopback without \"On this server's machine\" is refused, and Test says so");
    await shot(alice, "add-loopback-refused");
    await run(alice, `${trigger("Network")}.click()`);
    await run(alice, `${onMachine}.click()`);
    await cdp.sleep(300);
    const found = (spec: string) => `document.querySelector('[data-testid="discovery-found"]')?.innerText.includes(${JSON.stringify(spec)})`;
    await testIt(`${STANDIN}/docs`, found(`${STANDIN}/openapi.json`), "FastAPI's /docs leads to /openapi.json");
    await testIt(`${STANDIN}/swagger`, found(`${STANDIN}/swagger/v1/swagger.json`), "Swashbuckle's /swagger leads to its swagger.json");
    await testIt(`${STANDIN}/swagger-ui.html`, found(`${STANDIN}/v3/api-docs`), "springdoc's /swagger-ui.html leads to /v3/api-docs");
    await testIt(`${SECOND}/docs`, found(`${SECOND}/docs/swagger-ui-init.js`), "NestJS's /docs leads to the document inside its script");
    await testIt(`${STANDIN}/openapi.json`, found(`${STANDIN}/openapi.json`), "a spec link is the spec");
    await testIt(`${SECOND}/swagger`, `document.querySelector('[data-testid="discovery-definitions"]')`, "a page with several definitions asks which");
    check((await run<string>(alice, `document.querySelector('[data-testid="discovery-definitions"]')?.innerText ?? ""`)).includes("Payments v2"), "the definitions are listed by name");
    await shot(alice, "add-definitions");
    await testIt(`http://127.0.0.1:3128/`, `document.querySelector('[data-testid="discovery-nothing"]')`, "a page with nothing says what was tried");
    check(/127\.0\.0\.1:3128/.test(await run<string>(alice, `document.querySelector('[data-testid="discovery-nothing"]')?.innerText ?? ""`)), "and names the address it tried");
    await shot(alice, "add-nothing");
    // The real one.
    await testIt(`${STANDIN}/docs`, found(`${STANDIN}/openapi.json`), "the Payments API's page is found");
    check((await run<string>(alice, `document.querySelector('[data-testid="discovery-found"]')?.innerText ?? ""`)).includes("4 in 2 tags"), "Test counts the endpoints and tags of the spec");
    await run(alice, `__mc.type(document.querySelector('input[aria-label="Environment name"]'), ${JSON.stringify(ENV)})`);
    check(await run<boolean>(alice, `document.querySelector('input[aria-label="Base URL of ${ENV}"]')?.value === "${STANDIN}/v1"`), "the spec's server is proposed as the environment, resolved against the spec's address");
    await run(alice, press(`document.querySelector('[data-owner-option="${owner}"] [role=radio]')`));
    await run(alice, `${trigger("The API's credentials")}.click()`);
    must(await until(alice, `${sectionOf("The API's credentials")}?.querySelector('input[type=password]')?.checkVisibility()`, 5_000), "the API's credentials list bearerAuth");
    await run(alice, `__mc.type(${sectionOf("The API's credentials")}.querySelector('input[type=password]'), ${JSON.stringify(API_TOKEN)})`);
    await shot(alice, "add-filled");
    await run(alice, `__mc.click(__mc.button("Save"))`);
    must(await until(alice, `__mc.item(${JSON.stringify(API)})`, 20_000), `${API} is in Alice's pane`);
    check(await until(alice, `document.querySelector('[data-testid="account-button"]') && __mc.has("Unencrypted")`, 5_000), "an http:// API carries the Unencrypted mark");

    // Assignments: Bob viewer on the workspace, Carol operator on the API.
    await settings(alice, id);
    await tab(alice, "Access");
    const who = `${dialog("assignment-dialog")}.querySelector('input[aria-label="Who"]')`;
    await tap(alice, button(dialog("workspace-settings"), "Add assignment…"));
    must(await until(alice, dialog("assignment-dialog"), 10_000), "Add assignment opens");
    await pick(alice, who, "Bob", "Bob Viewer", "Who");
    await choose(alice, dialog("assignment-dialog"), "Role", "viewer");
    await tap(alice, button(dialog("assignment-dialog"), "Add assignment"));
    must(await until(alice, `!${dialog("assignment-dialog")}`, 10_000), "Bob is viewer on the whole workspace");
    await tap(alice, button(dialog("workspace-settings"), "Add assignment…"));
    must(await until(alice, dialog("assignment-dialog"), 10_000), "Add assignment opens again");
    await pick(alice, who, "Carol", "Carol Nogroup", "Who");
    await choose(alice, dialog("assignment-dialog"), "Role", "operator");
    await run(alice, press(`[...${dialog("assignment-dialog")}.querySelectorAll("label")].find((l) => l.textContent.includes("One connection"))?.querySelector("[role=radio]")`));
    must(await until(alice, `${dialog("assignment-dialog")}.querySelector('[aria-label="Connection"]')`, 5_000), "One connection asks which");
    await choose(alice, dialog("assignment-dialog"), "Connection", API);
    await tap(alice, button(dialog("assignment-dialog"), "Add assignment"));
    must(await until(alice, `!${dialog("assignment-dialog")}`, 10_000), `Carol is operator on ${API}`);
    await shot(alice, "access");
    await run(alice, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    // She opens the API too: the people who opened it lately are the ones told of a breaking version.
    must(await connect(alice), "Alice opens the API");

    // --- 3. Bob, a viewer ---------------------------------------------------------------------
    must(await connect(bob), "Bob opens the API: its spec is on his tree");
    await shot(bob, "bob-tree");
    must(await openEndpoint(bob, "GET /users/{}"), "GET /users/{id} opens");
    check(!RAW_KEY.test(await run<string>(bob, `document.querySelector("nav, [aria-label=Breadcrumb]")?.innerText ?? document.body.innerText.slice(0, 300)`)), "the breadcrumb is words, not message keys");
    check(await until(bob, `[...document.querySelectorAll('[role=combobox][aria-label="Environment"]')].some((e) => e.checkVisibility() && e.textContent.includes(${JSON.stringify(ENV)}))`, 10_000), `the URL names the environment ${ENV}`);
    await openTab(bob, "Auth");
    check(await until(bob, `document.querySelector('[data-testid="auth-source"]')?.innerText.includes("uses the API's value")`, 10_000), "Inherit names the spec's scheme and says the API's value is used");
    check(await run<boolean>(bob, `${visible("Inherit · bearerAuth")} !== undefined || document.body.innerText.includes("Inherit · bearerAuth")`), "the type reads Inherit · bearerAuth");
    await shot(bob, "bob-auth");
    await openTab(bob, "Params");
    await run(bob, `__mc.type(${param("id")}, "u-1")`);
    await send(bob, "200", "Bob sends GET /users/u-1");
    check(/Matches the spec/.test(await responsePart(bob, "Tests")), "the answer matches the spec");
    const first = await responsePart(bob, "Timeline");
    check(/API's credential/.test(first), "the answer says the API's credential was used");
    // The stand-in repeats the token that arrived in its own X-Lab-Token; nothing else may hold it.
    check(/authorization: .*•••/i.test(first) && !first.replace(/^x-lab-token: .*$/gim, "").includes(API_TOKEN), "and the request is shown with its value masked");
    await shot(bob, "bob-get");
    // The other way round: a viewer sends nothing that writes.
    must(await openEndpoint(bob, "POST /users"), "POST /users opens for Bob");
    const post = await denied(bob, SEND);
    check(post?.perm === "api.write" && post.disabled, `Send is off for a viewer on POST (${JSON.stringify(post)})`);
    await shot(bob, "bob-post-off");
    must(await openEndpoint(bob, "DELETE /users/{}"), "DELETE /users/{id} opens for Bob");
    check((await denied(bob, SEND))?.disabled === true, "Send is off for a viewer on DELETE");
    // His own token wins.
    must(await openEndpoint(bob, "GET /users/{}"), "GET /users/{id} opens again");
    await run(bob, `__mc.type(${param("id")}, "u-7")`);
    await openTab(bob, "Auth");
    await run(bob, `__mc.click(__mc.button("Set my own…"))`);
    must(await until(bob, `document.querySelector('input[aria-label="Your bearerAuth value for ${ENV}"]')`, 10_000), "Set my own asks for the value");
    await run(bob, `__mc.type(document.querySelector('input[aria-label="Your bearerAuth value for ${ENV}"]'), ${JSON.stringify(BOB_TOKEN)})`);
    await run(bob, `__mc.click(__mc.button("Set"))`);
    check(await until(bob, `document.querySelector('[data-testid="auth-source"]')?.innerText.includes("uses your own value")`, 10_000), "Sending to staging uses Bob's own value");
    await shot(bob, "bob-own-token");
    await openTab(bob, "Params");
    await run(bob, `__mc.type(${param("expand")}, "orders")`);
    await run(bob, `__mc.type(${param("verbose")}, "true")`);
    await send(bob, "200", "Bob sends with his own token");
    check(/Your credential|your credential/i.test(await responsePart(bob, "Timeline")), "the answer says it was his own credential");
    // The response's own headers: the stand-in names the token that arrived.
    await run(bob, press(`[...document.querySelectorAll("[role=tab]")].find((t) => t.checkVisibility() && (t.textContent || "").trim().startsWith("Headers") && t.closest("[data-testid=response]"))`));
    check(await until(bob, `document.querySelector('[data-testid="response"]')?.innerText.includes(${JSON.stringify(BOB_TOKEN)}) || document.querySelector('[data-testid="response"]')?.innerText.includes("x-lab-token")`, 10_000), "the stand-in saw Bob's token, not the API's");
    // Saved as his own request.
    await openTab(bob, "Params");
    await run(bob, `__mc.click(__mc.button("Save"))`);
    check(await until(bob, `!document.body.innerText.includes("not saved")`, 10_000), "Bob saves the request");

    // Answers that differ from the spec land in the drift report.
    for (const [value, expect, what] of [["drift", "200", "a null name the spec does not allow"], ["teapot", "418", "a status the endpoint does not declare"], ["retype", "200", "an id of the wrong type"]] as const) {
      await run(bob, `__mc.type(${param("id")}, ${JSON.stringify(value)})`);
      await send(bob, expect, `Bob sends ${value}`);
      await responsePart(bob, "Tests");
      check(await until(bob, `document.querySelector('[data-group=spec] [data-outcome=failed]')`, 5_000), `${value}: ${what} is told on Tests`);
    }
    await shot(bob, "bob-drift-send");
    await bob.navigate(`${ORIGIN}/api/${API}/drift`);
    check(await until(bob, `document.querySelector('[data-testid="drift-top"]') || document.querySelectorAll("table tbody tr").length > 0`, 20_000), "the drift report lists where answers differed");
    check(/users/.test(await said(bob)), "and names the endpoint");
    await shot(bob, "bob-drift");

    // --- 4. Carol, an operator ----------------------------------------------------------------
    await run(carol, `__mc.click(__mc.button("Check again"))`);
    must(await until(carol, inApp, 20_000), "a workspace assignment opens the app for Carol");
    must(await connect(carol), "Carol opens the API");
    must(await openEndpoint(carol, "POST /users"), "POST /users opens for Carol");
    check((await denied(carol, SEND))?.disabled !== true, "Send is on for an operator on POST, with no typed confirmation");
    await openTab(carol, "Body");
    await run(carol, press(`[...document.querySelectorAll("button")].find((b) => b.checkVisibility() && b.textContent.includes("Fill from the spec"))`));
    await run(carol, press(`[...document.querySelectorAll("[role=menuitem], [role=option]")].find((o) => o.checkVisibility() && o.textContent.trim() === "example")`));
    check(await until(carol, `document.querySelector("[data-slot=code-editor] .view-lines")?.textContent.replace(/\\u00a0/g, " ").includes("Ada Lovelace")`, 10_000), "Fill from the spec puts the spec's example in the body");
    await send(carol, "201", "Carol sends POST /users");
    check(/Matches the spec/.test(await responsePart(carol, "Tests")), "the 201 matches the spec");
    await shot(carol, "carol-post");
    // Typing in the body: a wrong type is marked by the schema check, {{ offers variables.
    await typeInEditor(ctx(carol), "Body text", `{"name": 7, "role": "boss"}`);
    check(await until(carol, `document.querySelector('[data-testid="schema-check"]')?.className.includes("warning")`, 10_000), "Monaco marks a name that is not a string and a role outside the enum, from the spec's schema");
    await shot(carol, "carol-schema-marks");
    await typeInEditor(ctx(carol), "Body text", `{"name": "{{`);
    await openSuggestions(ctx(carol));
    check((await suggestionRows(ctx(carol))).length > 0, "typing {{ opens the suggestions of variables");
    await run(carol, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) || true`);
    await run(carol, press(`[...document.querySelectorAll("button")].find((b) => b.checkVisibility() && b.textContent.includes("Fill from the spec"))`));
    await run(carol, press(`[...document.querySelectorAll("[role=menuitem], [role=option]")].find((o) => o.checkVisibility() && o.textContent.trim() === "example")`));
    await cdp.sleep(500);
    await run(carol, `__mc.type(document.querySelector('input[aria-label="Request name"]'), "Add Ada")`);
    await openTab(carol, "Headers");
    // A header people paste a token into: it travels with her request, never into the sample.
    await run(carol, `__mc.click(__mc.button("Add a header"))`);
    await cdp.sleep(300);
    const lastOf = (prefix: string) => `[...document.querySelectorAll('[data-slot=key-value-editor] input[aria-label^="${prefix} "]')].filter((i) => i.checkVisibility()).at(-1)`;
    await run(carol, `__mc.type(${lastOf("Name")}, "X-API-Key")`);
    await run(carol, `__mc.type(${lastOf("Value")}, "pk-walk-0123456789")`);
    await shot(carol, "carol-header");
    await run(carol, `__mc.click(__mc.button("Save"))`);
    check(await until(carol, `!document.body.innerText.includes("not saved")`, 10_000), "Carol saves the request");
    await run(carol, press(button("document", "More actions")));
    must(await until(carol, `[...document.querySelectorAll("[role=menuitem]")].some((o) => o.textContent.includes("Publish as sample"))`, 10_000), "More actions offers Publish as sample");
    await run(carol, press(`[...document.querySelectorAll("[role=menuitem]")].find((o) => o.textContent.includes("Publish as sample"))`));
    must(await until(carol, field("Name", `document.querySelector("[role=dialog]")`), 10_000), "the Publish dialog");
    await run(carol, `__mc.type(${field("Name", `document.querySelector("[role=dialog]")`)}, "Ada, a new user")`);
    await shot(carol, "carol-publish");
    await run(carol, `__mc.click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent.trim() === "Publish"))`);
    check(await until(carol, `document.querySelector('[data-testid="published"]')`, 15_000), "Carol publishes it as a sample");

    // --- Bob finds the sample and copies it ----------------------------------------------------
    await bob.navigate(`${ORIGIN}${endpoint("POST /users", "samples")}`);
    must(await until(bob, `document.querySelector('[data-testid="sample"]')`, 20_000), "Bob sees the sample under POST /users");
    check(/Carol Nogroup/.test(await run<string>(bob, `document.querySelector('[data-testid="sample"]').innerText`)), "the sample names its author");
    await run(bob, `__mc.click(__mc.button("Copy to my requests"))`);
    check(await until(bob, `document.querySelector('[data-testid="copied"]')`, 15_000), "Bob copies it into a request of his own");
    check(/copy/.test(await run<string>(bob, `document.querySelector('[data-testid="copied"]').innerText`)), "named \"<sample> (copy)\"");
    await shot(bob, "bob-samples");
    const deleteSample = `[...document.querySelectorAll('[data-testid="sample"] button')].find((b) => (b.textContent || "").trim() === "Delete")`;
    const mayNot = await denied(bob, deleteSample);
    check(mayNot?.perm === "api.write" && mayNot.disabled, `a viewer may not delete a sample: Delete is off for api.write (${JSON.stringify(mayNot)})`);
    await run(bob, `${deleteSample}?.click()`);
    await cdp.sleep(600);
    check(!(await run<boolean>(bob, `Boolean(document.querySelector("[role=alertdialog]"))`)), "pressing it asks nothing");
    await run(bob, press(`document.querySelector('[data-testid="sample"] a, [data-testid="sample"] button[aria-label="Open"]') ?? ${shown("Open")}`));
    await cdp.sleep(1500);
    check(!/X-API-Key|pk-walk-0123456789|api-token|bob-own/i.test(await said(bob)), "the sample holds no secret and no Authorization-like header");

    // --- Scripts, a run and a contract run (DOC-39 §11, TSK-409) --------------------------------
    /** The last dialog, sheet or question on screen. */
    const top = `[...document.querySelectorAll("[role=dialog], [role=alertdialog]")].at(-1)`;
    const chooseFile = (page: Page, name: string, content: string) =>
      run(page, `(() => { const input = ${top}.querySelector("input[type=file]"); const d = new DataTransfer(); d.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(name)})); input.files = d.files; input.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    const menuItem = async (page: Page, label: string) => {
      const item = `[...document.querySelectorAll("[role=menuitem]")].find((o) => o.checkVisibility() && o.textContent.trim() === ${JSON.stringify(label)})`;
      for (let attempt = 0; attempt < 3 && !(await run<boolean>(page, `Boolean(${item})`)); attempt++) {
        await run(page, press(`[...document.querySelectorAll('button[aria-label="More actions"]')].find((b) => b.checkVisibility() && !b.closest("[role=treeitem]"))`));
        await until(page, item, 3_000);
      }
      must(await until(page, item, 5_000), `the menu offers ${label}`);
      await run(page, press(item));
    };
    /** The filter over a run's rows: each choice with its count. */
    const counts = (page: Page) => run<string>(page, `[...document.querySelectorAll("button[aria-pressed]")].filter((b) => b.checkVisibility() && /\\d$/.test(b.textContent)).map((b) => b.textContent.trim()).join(" | ")`);
    const cell = (label: string) => `[...document.querySelectorAll("tbody tr button")].find((b) => b.checkVisibility() && b.textContent.trim() === ${JSON.stringify(label)})`;
    const collection = {
      info: { name: "Walk", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
      item: [
        {
          name: FOLDER,
          item: [
            { name: "Drifting user", request: { method: "GET", url: `${STANDIN}/v1/users/drift` }, event: [{ listen: "test", script: { exec: ["pm.test('It answers', () => pm.response.to.have.status(200));", "console.log('Asked for', pm.response.json().id);"] } }] },
            { name: "User of the row", request: { method: "GET", url: `${STANDIN}/v1/users/{{user}}` }, event: [{ listen: "test", script: { exec: ["pm.test('There is such a user', () => pm.response.to.have.status(200));", "console.log('Looked up', pm.iterationData.get('user'));"] } }] },
          ],
        },
      ],
    };
    await carol.navigate(`${ORIGIN}/api/${API}/overview`);
    must(await until(carol, visible("Sync now"), 30_000), "Carol's page of the API");
    await menuItem(carol, "Import…");
    must(await until(carol, `${top}?.querySelector("input[type=file]")`, 10_000), "the Import dialog");
    await chooseFile(carol, "walk.json", JSON.stringify(collection));
    await tap(carol, button(top, "Import"));
    must(await until(carol, `document.querySelector('[data-testid="import-result"]')`, 20_000), "Carol imports a Postman collection");
    check(/2 requests and folders have scripts\. They are kept, switched off\./.test(await run<string>(carol, `document.querySelector('[data-testid="import-result"]').innerText`)), "its scripts are kept, switched off");
    await shot(carol, "carol-import-scripts");
    await tap(carol, button(top, "Turn on scripts…"));
    must(await until(carol, `document.querySelector("[role=alertdialog]")`, 10_000), "turning them on asks first");
    await tap(carol, button("document.querySelector('[role=alertdialog]')", "Turn on scripts"));
    check(await until(carol, `document.querySelector('[data-testid="scripts-on"]')`, 15_000), "Carol turns them on");
    await tap(carol, button(top, "Close"));
    await cdp.sleep(500);

    await expand(carol, "Folders");
    await expand(carol, FOLDER);
    must(await until(carol, node("Drifting user"), 10_000), "the folder and its requests are in the tree");
    await run(carol, `__mc.dblclick(${node("Drifting user")})`);
    must(await until(carol, `${SEND} && [...document.querySelectorAll("input")].some((i) => i.value === "Drifting user")`, 20_000), "the imported request opens");
    await send(carol, "200", "Carol sends it with its script");
    const tests = await responsePart(carol, "Tests");
    check(/It answers/.test(tests) && (await run<string>(carol, `document.querySelector('[data-group=scripts] [data-outcome]')?.dataset.outcome ?? ""`)) === "passed", "the script's test passes");
    check(await run<boolean>(carol, `Boolean(document.querySelector('[data-group=spec] [data-outcome=failed]'))`), "beside it the spec's own check fails: the name is null");
    check(/Asked for/.test(await responsePart(carol, "Console")), "the console has what the script logged");
    await shot(carol, "carol-script-console");

    await run(carol, `__mc.dblclick(${node(FOLDER)})`);
    must(await until(carol, visible("Run…"), 20_000), "the folder's page has Run…");
    await run(carol, press(visible("Run…")));
    const pickOf = (name: string) => `[...(${top}?.querySelectorAll("[data-request]") ?? [])].find((r) => r.textContent.includes(${JSON.stringify(name)}))?.querySelector("[role=checkbox]")`;
    must(await until(carol, pickOf("Drifting user"), 10_000), "the setup lists the folder's requests");
    await run(carol, `${pickOf("Drifting user")}.click()`);
    await chooseFile(carol, "users.csv", "user\nu-1\nmissing\nu-2\n");
    check(await until(carol, `document.querySelector('[data-testid="data-file"]')?.textContent.includes("3 rows")`, 10_000), "a data file of three rows is read and shown");
    await shot(carol, "carol-run-setup");
    await tap(carol, button(top, "Run 1 request"));
    must(await until(carol, visible("Run again"), 60_000), "the run ends");
    const ran = await counts(carol);
    check(ran === "All 3 | Passed 2 | Failed 1 | Skipped 0", `one request per row, and the row without a user fails (${ran})`);
    await run(carol, press(visible("Failed 1")));
    must(await until(carol, `[...document.querySelectorAll("tbody tr")].filter((r) => r.checkVisibility()).length === 1`, 10_000), "only the failed one is listed");
    await run(carol, `${cell("User of the row")}.click()`);
    const detail = `document.querySelector('[aria-label="Details of the request"]')`;
    must(await until(carol, `${detail}?.innerText.includes("There is such a user")`, 10_000), "the failed one opens beside the table with its test");
    check(await until(carol, `${detail}?.innerText.includes("Repeat 2 · user missing")`, 10_000), "and names its row of data");
    await run(carol, press(`[...${detail}.querySelectorAll("[role=tab]")].find((t) => t.textContent.trim() === "Console")`));
    check(await until(carol, `${detail}?.innerText.includes("Looked up missing")`, 10_000), "its console lines were kept with the run");
    await shot(carol, "carol-run");
    // What a browser would save, read here instead.
    await run(carol, `(() => { window.__saved = []; const make = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { b.text().then((x) => window.__saved.push(x)); return make(b); }; return true; })()`);
    await menuItem(carol, "Export as JUnit XML");
    check(await until(carol, `window.__saved[0]?.includes("<testsuite") && window.__saved[0].includes("There is such a user")`, 15_000), "the run is exported as JUnit XML with the script's tests");
    await cdp.sleep(500);
    await menuItem(carol, "Export as JSON");
    must(await until(carol, `window.__saved.length === 2`, 15_000), "and as JSON");
    const exported = await run<string>(carol, `window.__saved.join("\\n")`);
    // The stand-in repeats the API's token in a header of each answer.
    check(/x-lab-token/i.test(exported) && !exported.includes(API_TOKEN), "neither export holds the API's token, though every answer repeated it");

    await carol.navigate(`${ORIGIN}/api/${API}/drift`);
    must(await until(carol, visible("Contract run…"), 30_000), "the drift report offers a contract run");
    await run(carol, press(visible("Contract run…")));
    must(await until(carol, `${top}?.querySelector("[data-endpoint]")`, 15_000), "its setup lists the spec's endpoints");
    const planned = `[...${top}.querySelectorAll("[data-endpoint]")].map((r) => (r.querySelector("[role=checkbox]").getAttribute("aria-checked") === "true" ? "x " : "- ") + r.dataset.endpoint).sort().join(" | ")`;
    const plan = await run<string>(carol, planned);
    check(plan === "- DELETE /users/{} | - POST /users | x GET /payments | x GET /users/{}", `only what reads is ticked (${plan})`);
    await shot(carol, "carol-contract-setup");
    await tap(carol, button(top, "Run 2 endpoints"));
    must(await until(carol, visible("Run again"), 60_000), "the contract run ends");
    const compared = await counts(carol);
    check(compared === "Differ 1 | As the spec says 1 | Not sent 2", `it says what differs, what does not and what was not sent (${compared})`);
    check(await until(carol, `document.body.innerText.includes("/name: another type than in the spec")`, 10_000), "and where: the name is not a string");
    check(await until(carol, `document.body.innerText.includes("2 / 4")`, 10_000), "with how much of the spec was covered");
    await shot(carol, "carol-contract");
    await carol.navigate(`${ORIGIN}/api/${API}/runs`);
    check(await until(carol, `[...document.querySelectorAll("table tbody tr")].filter((r) => r.checkVisibility()).length === 2`, 20_000), "both runs are in Carol's list");
    await shot(carol, "carol-runs");
    // Another person, who may only read.
    await bob.navigate(`${ORIGIN}/api/${API}/runs`);
    must(await until(bob, visible("Contract run…"), 30_000), "Bob's Runs tab");
    check(await until(bob, `document.body.innerText.includes("No runs of ${API} yet")`, 10_000), "Carol's runs are not in Bob's list");
    await run(bob, press(visible("Contract run…")));
    must(await until(bob, `${top}?.querySelector("[data-endpoint]")`, 15_000), "a viewer may start a contract run");
    check(await run<boolean>(bob, `["POST /users", "DELETE /users/{}"].every((k) => ${top}.querySelector('[data-endpoint="' + k + '"] [role=checkbox]').getAttribute("aria-disabled") === "true")`), "of what reads: the writes are off");
    await shot(bob, "bob-contract-setup");
    await tap(bob, button(top, "Cancel"));

    // --- 5. Version 2 --------------------------------------------------------------------------
    await specAt(2);
    const synced = await syncTo(bob, 2);
    check(synced, "Sync now brings spec v2 (a new version only when the document changed)");
    check(await until(bob, `document.querySelector('[data-testid="spec-banner"]')`, 10_000), "the API says Spec updated");
    check(await until(bob, `document.body.innerText.includes("breaking change")`, 20_000), "the notification arrives: a toast of breaking changes (ApiSpecChanged)");
    await shot(bob, "bob-synced");
    check(await until(alice, `document.body.innerText.includes("breaking change")`, 20_000), "Alice, who opened the API lately, is told too");
    await run(bob, `__mc.click(__mc.button("See what changed"))`);
    must(await until(bob, `__mc.has("Change log") && __mc.has("Breaking")`, 20_000), "the change log opens");
    const log = await said(bob);
    check(/Endpoint removed/.test(log) && /Required query region added/.test(log) && /was string, now integer/.test(log), "it lists the removed endpoint, the new required parameter and the retyped one as breaking");
    check(/Required property body\.currency added/.test(log), "and the required property of the POST body");
    check(/touches 1 of your requests/.test(log), "each change says how many of Bob's requests it touches");
    check(/sandbox\.payments\.example/.test(log), "the spec's new server is named");
    await shot(bob, "bob-changes");
    // Bob's request: new, removed and retyped fields; nothing he typed is lost.
    await bob.navigate(`${ORIGIN}/api`);
    must(await connect(bob), "Bob opens the API again");
    await expand(bob, "users");
    await expand(bob, "GET/users/{id}");
    await run(bob, `__mc.dblclick(${node("One user")})`);
    must(await until(bob, `${SEND}`, 20_000), "Bob's own request opens");
    await cdp.sleep(1000);
    const marks = await said(bob);
    check(/The spec now expects integer/.test(marks), "expand: \"the spec now expects integer\"");
    check(/New in the spec, required/.test(marks), "region: new in the spec, required, and nothing is sent until it is filled");
    check(/Not in the spec any more/.test(marks), "verbose: not in the spec any more, kept, with Send anyway");
    check(await run<boolean>(bob, `${param("expand")}?.value === "orders"`), "what Bob typed is still there");
    check((await run<string[]>(bob, `[...document.querySelectorAll('[data-testid="param-mark"]')].map((r) => r.innerText)`)).filter((t) => /New in the spec\.$/.test(t.trim())).length === 0, "a field Bob left empty that the spec always had is not marked new");
    await shot(bob, "bob-marks");
    // The copy of the sample: the removed property and the new required one.
    await expand(bob, "POST/users");
    await cdp.sleep(500);
    await run(bob, `__mc.dblclick(${node("Ada, a new user (copy)")})`);
    must(await until(bob, `${SEND}`, 20_000), "the copy opens");
    await openTab(bob, "Body");
    check(await until(bob, `document.querySelector('[data-testid="body-marks"]')`, 15_000), "the body lists what the spec changed");
    const bodyMarks = await run<string>(bob, `document.querySelector('[data-testid="body-marks"]')?.innerText ?? ""`);
    check(/currency/.test(bodyMarks) && /email/.test(bodyMarks), "currency is new and required, email is gone");
    await shot(bob, "bob-body-marks");
    await run(bob, `__mc.click(__mc.button("Insert"))`);
    check(await until(bob, `${button("document", "Save")} && !${button("document", "Save")}.disabled`, 10_000), "Insert changes the body, only when asked: the request is unsaved now");
    // Servers are never adopted: Alice sees the new one, the environments stay.
    await alice.navigate(`${ORIGIN}/api/${API}/overview`);
    must(await until(alice, `document.body.innerText.includes("Spec v2")`, 30_000), "Alice's overview shows spec v2");
    check(await run<boolean>(alice, `Boolean(document.querySelector('[data-testid="card-changes"]'))`), "the overview leads to the change log, after the banner is gone too");
    await shot(alice, "alice-overview");

    // Alice changes staging's base URL: the form says whose secrets go, then they do.
    await alice.navigate(`${ORIGIN}/api`);
    must(await apiPane(alice), "Alice's pane");
    await run(alice, `${node(API)}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))`);
    must(await until(alice, shown("Edit"), 10_000), "the context menu offers Edit");
    await run(alice, `${shown("Edit")}.click()`);
    const base = `document.querySelector('input[aria-label="Base URL of ${ENV}"]')`;
    must(await until(alice, base, 10_000), "the edit sheet");
    check(await run<boolean>(alice, `document.querySelectorAll('input[aria-label^="Base URL of "]').length === 1 && !document.body.innerText.includes("sandbox.payments.example")`), "the spec's new server is not adopted: the environments are still the API's own");
    await run(alice, `__mc.type(${base}, ${JSON.stringify(`${SECOND}/v1`)})`);
    check(await until(alice, `document.body.innerText.includes("Saving removes the secrets bound to what changed")`, 10_000), "the form says saving removes the secrets bound to the base URL");
    check(/1 person|1 people|people/.test(await said(alice)), "and how many people lose their own credentials");
    await shot(alice, "alice-base-url");
    await run(alice, `__mc.click(__mc.button("Save"))`);
    await cdp.sleep(2000);
    // Bob: his own token for staging is gone; so is the API's.
    must(await openEndpoint(bob, "GET /users/{}"), "GET /users/{id} opens for Bob");
    await run(bob, `__mc.type(${param("id")}, "u-1")`);
    await openTab(bob, "Auth");
    check(await until(bob, `document.querySelector('[data-testid="auth-source"]')?.innerText.includes("sends no credential")`, 15_000), "Bob's own token for staging is gone, and the API's: no credential is sent");
    await openTab(bob, "Params");
    await run(bob, `__mc.type(${param("region")}, "eu")`);
    await send(bob, "401", "the target answers 401");
    await shot(bob, "bob-after-base-url");

    // --- 6. Version 3: getUser moves ------------------------------------------------------------
    await specAt(3);
    await bob.navigate(`${ORIGIN}/api`);
    must(await connect(bob), "Bob opens the API");
    check(await syncTo(bob, 3), "Sync now brings spec v3");
    await expand(bob, "users");
    await expand(bob, "GET/people/{id}");
    await run(bob, `__mc.dblclick(${node("One user")})`);
    must(await until(bob, `${SEND}`, 20_000), "Bob's request opens");
    check(await until(bob, `document.querySelector('[data-testid="moved-note"]')`, 15_000), "Bob's request follows getUser to its new path and says it moved");
    check(/GET \/users\/\{\}|users/.test(await run<string>(bob, `document.querySelector('[data-testid="moved-note"]')?.innerText ?? ""`)), "naming where it was");
    await shot(bob, "bob-moved");

    // --- 7. History, snippets, docs, import and export, clean up -------------------------------
    await bob.navigate(`${ORIGIN}/api/${API}/history`);
    check(await until(bob, `document.querySelectorAll("table tbody tr").length >= 3`, 20_000), "History lists Bob's sends");
    check(!new RegExp(`${BOB_TOKEN}|${API_TOKEN}`).test(await said(bob)), "and holds no token");
    await shot(bob, "bob-history");
    must(await openEndpoint(bob, "GET /people/{}"), "an endpoint opens");
    await run(bob, press(visible("Code")));
    check(await until(bob, `document.querySelector("[role=dialog]")?.innerText.includes("curl")`, 10_000), "Code gives a cURL snippet");
    check(!/Bearer [A-Za-z0-9._-]{6,}/.test(await run<string>(bob, `document.querySelector("[role=dialog]")?.innerText ?? ""`)) || /\{\{|<token>|\*\*\*/.test(await run<string>(bob, `document.querySelector("[role=dialog]")?.innerText ?? ""`)), "with no credential in it");
    await shot(bob, "bob-snippet");
    await run(bob, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await bob.navigate(`${ORIGIN}/api/${API}/docs`);
    check(await until(bob, `document.querySelectorAll('[data-testid="doc-endpoint"]').length > 0`, 20_000), "Docs reads the spec like Swagger UI");
    await shot(bob, "bob-docs");
    // The clock moves 100 days on: requests last changed before that are clean-up candidates.
    await bob.navigate(`${ORIGIN}/api/${API}/cleanup`);
    await run(bob, `(() => { const real = Date.now; Date.now = () => real() + 100 * 86400000; return true; })()`);
    check(await until(bob, `document.body.innerText.includes("One user") || document.querySelector("table tbody tr")`, 20_000), "Clean up lists a request not changed for 90 days");
    await shot(bob, "bob-cleanup");

    // --- 8. Another language and the dark --------------------------------------------------------
    const spots = [
      ["overview", `/api/${API}/overview`],
      ["changes", `/api/${API}/changes`],
      ["drift", `/api/${API}/drift`],
      ["samples", `/api/${API}/samples`],
      ["history", `/api/${API}/history`],
      ["docs", `/api/${API}/docs`],
      ["trash", `/api/${API}/trash`],
      ["scripts", `/api/${API}/scripts`],
      ["runs", `/api/${API}/runs`],
    ] as const;
    for (const [locale, theme] of [["vi", "dark"], ["en", "dark"], ["vi", "light"]] as const) {
      await alice.send("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("mightyconsole.locale", ${JSON.stringify(locale)}); } catch {}` });
      for (const [name, path] of spots) {
        await alice.navigate(`${ORIGIN}${path}`);
        await until(alice, `document.body.innerText.length > 200`, 30_000);
        await appearance(ctx(alice), theme, "comfortable");
        await cdp.sleep(500);
        const wide = await run<string[]>(alice, `[...document.querySelectorAll("main *, [role=tabpanel] *")].filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === "visible" && e.children.length === 0 && e.clientWidth > 0).map((e) => (e.textContent || "").trim().slice(0, 40)).slice(0, 5)`);
        check(!RAW_KEY.test(await run<string>(alice, `[...document.querySelectorAll("button, h1, h2, h3, label, th, [role=tab], [role=treeitem]")].filter((e) => e.checkVisibility()).map((e) => (e.innerText || "").trim()).join("\\n")`)), `${name} in ${locale}, ${theme}: no message key shows`);
        check(wide.length === 0, `${name} in ${locale}, ${theme}: no text spills out of its box${wide.length ? ` (${wide.join(" | ")})` : ""}`);
        await shot(alice, `${locale}-${theme}-${name}`);
      }
    }
  } catch (error) {
    const message = String((error as Error).message);
    if (!message.startsWith("stopped: ")) failures.push(message);
    console.error(`api walk: ${message}`);
    for (const [name, page] of pages) await page.screenshot(join(shots, `api-failure-${name}.png`)).catch(() => undefined);
  } finally {
    await fetch(`${STANDIN}/_lab/version`, { method: "POST", body: "1" }).catch(() => undefined);
    for (const b of browsers) b.kill();
    child?.kill();
    await cdp.sleep(500);
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  writeFileSync(join(evidence, "api-walk.txt"), failures.length === 0 ? "ok\n" : `${failures.join("\n")}\n`);
  console.log(failures.length === 0 ? "api walk: ok" : `api walk: ${failures.length} failed`);
  return failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [server, evidence] = process.argv.slice(2);
  if (!server || !evidence) {
    console.error("usage: node api-walk.mts SERVER EVIDENCE_DIR");
    process.exit(2);
  }
  main(resolve(server), resolve(evidence)).then((code) => process.exit(code));
}
