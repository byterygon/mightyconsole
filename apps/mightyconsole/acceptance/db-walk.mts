#!/usr/bin/env node
// Databases' lab walk in real browsers (TSK-61, DOC-33 §3 to §7, DOC-18 §14 and §1) against the
// lab's PostgreSQL (`lab up db routes`): the administrator and a viewer each have a browser.
//
//   node db-walk.mts SERVER EVIDENCE_DIR
//
// It starts SERVER on https://localhost:17443 with an empty data directory and
// `auth.default_role = "viewer"`, so the built-in `admin` account writes and destroys and an
// account that signs up only reads. It needs a built UI and a Chromium browser. The walk:
//
//  1. Admin and viewer sign in. Admin adds the lab's SSH host (trusting its key) and three shared
//     connections: direct with TLS and the lab's CA (the system's CAs are refused first), behind
//     the SSH host, and without TLS through a TCP relay of the walk's own.
//     A map source: a tile server of the walk's own, its key a secret header (DOC-33 §8).
//  2. The tree; a table opens a query tab; Ctrl+Enter; a syntax and a database error with their
//     correlation id; a destructive statement needs the connection's name; cancel, by button and
//     by Shift+Escape, leaves nothing running; the same behind the SSH host.
//  3. The viewer reads; a SELECT that would write is refused by PostgreSQL (the session is READ
//     ONLY, not only the classifier); UPDATE and DELETE are refused for the missing right.
//  4. Export as CSV, TSV and JSON Lines; a statement that writes is not exported.
//  5. DOC-18 §1's web budget on the 1,000,000-row table: time to first rows, scrolling while it
//     streams, and how soon PostgreSQL gets the cancel request (the relay sees it arrive).
//     The numbers go to evidence/db-perf.json; only that they could be measured is checked, since
//     a shared runner's clock is no benchmark.
//  6. Column widths and tabs after a reload, the palette, Vietnamese and dark.
//  7. The audit log has DOC-33 §6's entries; no SQL, password or row is in it or in the server's
//     output, no password is in the data directory, and `audit verify` passes.
//
// Its tables are its own (public.mc_walk*), dropped at the end; the seeded ones are only read.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { type AddressInfo, connect, createServer } from "node:net";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { field, press, shown } from "./admin-walk.mts";
import { appearance, editorArea, pasteInEditor } from "./editors.mts";
import { layer } from "../ui/test/support/pmtiles.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..");
const PORT = 17443;
const ORIGIN = `https://localhost:${PORT}`;
const DIRECT = "lab-direct";
const TUNNEL = "lab-ssh";
const PLAIN = "lab-plain";
const HOST = "lab-jump";
const TILES = "walk-tiles";
const TILES_KEY = "walk-tiles-secret-7731";
/** A value the walk writes into its own table: it must reach no log. */
const ROW_VALUE = "row-value-8842";
/** The statement that runs long enough to be cancelled, and reads only. */
const LONG = "SELECT count(*) FROM analytics.events a, analytics.events b;";
/** DOC-18 §1's "1,000,000 x 10" rows. */
const WIDE = "SELECT id, at, kind, customer_id, value, id * 2 AS double_id, at + interval '1 day' AS next_day, kind || '-x' AS tagged, value * 2 AS double_value, md5(id::text) AS digest FROM analytics.events;";

type Cdp = typeof import("../ui/scripts/cdp.ts");
type Page = import("../ui/scripts/cdp.ts").Page;

interface Lab {
  db?: { database: string; caFile?: string; readWrite: { user: string; password: string } };
  routes?: { jumps: { jump1: string; user: string; keyFile: string } };
}

/** A visible query tab (another tab's panel may hold one too). */
const QUERY = `[...document.querySelectorAll("[data-testid=db-query]")].find((e) => e.checkVisibility())`;
const within = (selector: string) => `(${QUERY})?.querySelector(${JSON.stringify(selector)})`;
const textOf = (selector: string) => `(${within(selector)}?.innerText ?? "")`;
const CTRL = 2;
const META = 4;
const MOD = process.platform === "darwin" ? META : CTRL;

/** A relay to the lab's PostgreSQL that notes when a cancel request arrives (no TLS, so it can read it). */
async function relay(target: number) {
  const cancels: number[] = [];
  const server = createServer((from) => {
    const to = connect(target, "127.0.0.1");
    from.once("data", (first) => {
      // CancelRequest: length 16, code 80877102.
      if (first.length >= 8 && first.readUInt32BE(0) === 16 && first.readUInt32BE(4) === 80877102) cancels.push(Date.now());
    });
    from.pipe(to).pipe(from);
    for (const s of [from, to]) s.on("error", () => (from.destroy(), to.destroy()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as AddressInfo).port, cancels, close: () => server.close() };
}

const quantile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN;
/** The digest of the statement as the server gets it: without the semicolon that ends it. */
const sha256 = (text: string) => createHash("sha256").update(text.replace(/;$/, "")).digest("hex");

/** A raster basemap of the whole world at zooms 0 to 2: every tile the same blue picture. */
/** A 256 pixel tile of one colour. */
function tilePng(): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const named = Buffer.concat([Buffer.from(type), body]);
    const out = Buffer.alloc(named.length + 8);
    out.writeUInt32BE(body.length, 0);
    named.copy(out, 4);
    out.writeUInt32BE(crc32(named), named.length + 4);
    return out;
  };
  const header = Buffer.from([0, 0, 1, 0, 0, 0, 1, 0, 8, 2, 0, 0, 0]);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(256 * 3, Buffer.from([70, 130, 200]))]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array<Buffer>(256).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

/** A tile server with a style of its own, for those who send its key; the style also names a server nobody approved. */
async function tileServer() {
  const asked: string[] = [];
  const png = tilePng();
  const place = Buffer.from(layer("places", 1, [9, 4096, 4096]));
  const style = {
    version: 8,
    sources: { land: { type: "raster", tiles: ["/land/{z}/{x}/{y}.png"], tileSize: 256, attribution: "<b>Walk source</b>" }, places: { type: "vector", tiles: ["/places/{z}/{x}/{y}.pbf"] }, other: { type: "raster", tiles: ["http://127.0.0.1:9/{z}/{x}/{y}.png"], tileSize: 256 } },
    glyphs: "/fonts/{fontstack}/{range}.pbf",
    sprite: "/sprite",
    layers: [
      { id: "land", type: "raster", source: "land" },
      { id: "other", type: "raster", source: "other" },
      { id: "names", type: "symbol", source: "places", "source-layer": "places", layout: { "text-field": "Walk", "text-font": ["Walk Sans"], "icon-image": "pin" } },
    ],
  };
  const http = createHttpServer((req, res) => {
    const path = decodeURIComponent(req.url ?? "");
    asked.push(path);
    const send = (type: string, body: Buffer | string) => res.writeHead(200, { "content-type": type }).end(body);
    if (req.headers["x-tiles-key"] !== TILES_KEY) res.writeHead(401).end();
    else if (path === "/style.json") send("application/json", JSON.stringify(style));
    else if (/^\/sprite(@2x)?\.json$/.test(path)) send("application/json", JSON.stringify({ pin: { x: 0, y: 0, width: 16, height: 16, pixelRatio: 1 } }));
    else if (path.endsWith(".png")) send("image/png", png);
    else if (path.startsWith("/places/")) send("application/x-protobuf", place);
    else if (path.startsWith("/fonts/")) send("application/x-protobuf", "");
    else res.writeHead(404).end();
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/style.json`, asked, close: () => http.close() };
}

function worldMbtiles(path: string): void {
  const png = tilePng();
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE metadata (name text, value text); CREATE TABLE tiles (zoom_level int, tile_column int, tile_row int, tile_data blob); INSERT INTO metadata VALUES ('name', 'walk'), ('format', 'png'), ('attribution', '<b>Walk tiles</b>')");
  const insert = db.prepare("INSERT INTO tiles VALUES (?, ?, ?, ?)");
  for (let z = 0; z <= 2; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) insert.run(z, x, y, png);
  db.close();
}

/** Every file under `dir`, skipping the browsers' profiles. */
function files(dir: string, skip: readonly string[]): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (skip.includes(name)) return [];
    const path = join(dir, name);
    const stat = statSync(path);
    return stat.isDirectory() ? files(path, []) : stat.isFile() ? [path] : [];
  });
}

async function main(server: string, evidence: string): Promise<number> {
  const { findBrowser } = await import("../../../packages/ui/scripts/browser-check.ts");
  const cdp: Cdp = await import("../ui/scripts/cdp.ts");
  const browserPath = findBrowser();
  if (!browserPath) {
    console.error("db walk: no browser (set BYTERYGON_BROWSER)");
    return 1;
  }
  const generated = join(APP, "lab", ".generated");
  const lab = JSON.parse(readFileSync(join(generated, "credentials.json"), "utf8")) as Lab;
  const db = lab.db;
  const jumps = lab.routes?.jumps;
  if (!db?.caFile || !jumps) {
    console.error("db walk: lab/.generated/credentials.json needs db (with its CA) and routes (run `lab up db routes`)");
    return 1;
  }
  const ui = join(APP, "ui", "dist");
  if (!existsSync(join(ui, "index.html"))) {
    const build = spawnSync("pnpm", ["--filter", "@byterygon/mightyconsole", "build"], { stdio: "inherit" });
    if (build.status !== 0) return 1;
  }
  const ca = readFileSync(join(generated, db.caFile), "utf8");
  const sshKey = readFileSync(join(generated, jumps.keyFile), "utf8");
  const [jumpHost, jumpPort] = jumps.jump1.split(":") as [string, string];
  const { user, password } = db.readWrite;

  const data = mkdtempSync(join(tmpdir(), "mightyconsole-db-walk-"));
  const downloads = join(data, "downloads");
  mkdirSync(downloads);
  mkdirSync(join(data, "basemaps"));
  worldMbtiles(join(data, "basemaps", "walk-world.mbtiles"));
  const shots = join(evidence, "screenshots");
  mkdirSync(shots, { recursive: true });
  const config = join(data, "config.toml");
  writeFileSync(config, ["[server]", `listen = "127.0.0.1:${PORT}"`, `public_origin = "${ORIGIN}"`, "", "[auth]", 'default_role = "viewer"', ""].join("\n"));
  chmodSync(config, 0o600);

  let child: ChildProcess | undefined;
  let output = "";
  let proxy: Awaited<ReturnType<typeof relay>> | undefined;
  let tiles: Awaited<ReturnType<typeof tileServer>> | undefined;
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
    await page.screenshot(join(shots, `db-${String(++n).padStart(2, "0")}-${name}.png`));
  };
  const run = <T,>(page: Page, expression: string) => cdp.run(page, expression) as Promise<T>;
  const until = (page: Page, expression: string, ms = 20_000) => cdp.waitUntil(page, expression, ms);
  const need = async (page: Page, expression: string, what: string, ms?: number) => must(await until(page, expression, ms), what);
  const browser = async (name: string) => {
    const dir = join(data, `browser-${name}`);
    mkdirSync(dir);
    const b = await cdp.launchBrowser(browserPath, dir);
    browsers.push(b.chrome);
    await b.cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    b.cdp.on((m) => {
      if (m.method === "Page.javascriptDialogOpening") void b.cdp.send("Page.handleJavaScriptDialog", { accept: true }, m.sessionId).catch(() => undefined);
    });
    const page = await cdp.openPage(b.cdp);
    pages.push([name, page]);
    const version = (await b.cdp.send("Browser.getVersion")) as { product: string };
    return { page, product: version.product };
  };

  const key = async (page: Page, name: string, code: string, keyCode: number, modifiers = 0) => {
    for (const type of ["rawKeyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  };
  const type = (page: Page, el: string, value: string) => run(page, `__mc.type(${el}, ${JSON.stringify(value)})`);
  const click = async (page: Page, el: string, what = el.slice(-80)) => {
    await need(page, `(${el}) && !(${el}).disabled`, `on screen and on: ${what}`);
    await run(page, `(${el}).click()`);
  };
  const tap = async (page: Page, el: string) => {
    await need(page, el, `on screen: ${el.slice(-80)}`);
    await run(page, press(el));
    await cdp.sleep(250);
  };

  /** The editor helpers read a context. */
  const ctx = (page: Page) => ({ page, run: <T,>(e: string) => run<T>(page, e), until: async (e: string, what: string, ms = 20_000) => need(page, e, what, ms) });
  const write = async (page: Page, sql: string) => {
    await pasteInEditor(ctx(page), "SQL editor", sql);
    await cdp.sleep(400);
  };
  /** Notes that the tab started a run (Cancel replaced Run), however short it was. */
  const watch = (page: Page) =>
    run(page, `(() => { window.__ran = false; window.__seen?.disconnect(); window.__seen = new MutationObserver(() => { if (document.querySelector("[data-testid=db-cancel]")) window.__ran = true; }); window.__seen.observe(document.body, { subtree: true, childList: true }); return true; })()`);
  const ended = `window.__ran && !${within("[data-testid=db-cancel]")}`;
  /** Runs what the editor holds and waits until it ends (or the confirmation dialog opens). */
  const execute = async (page: Page, sql: string) => {
    await write(page, sql);
    await watch(page);
    await click(page, within("[data-testid=db-run]"), "Run");
    await need(page, `(${ended}) || document.querySelector("[data-testid=db-confirm]")`, `it ends: ${sql.slice(0, 60)}`, 60_000);
    await cdp.sleep(150);
  };
  const status = (page: Page) => run<string>(page, textOf("[data-testid=db-status]"));
  const resultText = (page: Page) => run<string>(page, textOf("[data-testid=db-result]"));
  const cells = (page: Page) => run<string[]>(page, `[...(${QUERY})?.querySelectorAll(".bdg-body [role=gridcell]") ?? []].map((c) => c.textContent)`);
  const confirmInput = `document.querySelector("[data-testid=db-confirm] input")`;
  const confirmButton = `document.querySelector("[data-testid=db-confirm] button[type=submit]")`;
  /** Runs a destructive statement, typing `name` in the dialog. */
  const destroy = async (page: Page, sql: string, name: string) => {
    await execute(page, sql);
    await need(page, confirmInput, `${sql.slice(0, 40)} asks for the connection's name`);
    await type(page, confirmInput, name);
    await watch(page);
    await click(page, confirmButton, "Confirm");
    await need(page, `!document.querySelector("[data-testid=db-confirm]") && ${ended}`, `${sql.slice(0, 40)} runs once confirmed`);
    await cdp.sleep(150);
  };

  const signedIn = `document.querySelector('[data-testid="account-button"]') !== null`;
  /** A tree row; `under` names the connection it belongs to (the tree is flat: its rows follow it, deeper). */
  const tree = (label: string, under?: string) =>
    under === undefined
      ? `__mc.item(${JSON.stringify(label)})`
      : `(() => { const all = [...document.querySelectorAll("[role=treeitem]")]; const at = all.indexOf(__mc.item(${JSON.stringify(under)})); if (at < 0) return undefined; const level = (el) => Number(el.getAttribute("aria-level")); const end = all.findIndex((el, i) => i > at && level(el) <= level(all[at])); return all.slice(at + 1, end < 0 ? undefined : end).find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)})); })()`;
  const expand = async (page: Page, label: string, under: string) => {
    await need(page, tree(label, under), `the tree shows ${label}`);
    if (await run<boolean>(page, `${tree(label, under)}.getAttribute("aria-expanded") === "true"`)) return;
    await run(page, `${tree(label, under)}.querySelector("svg").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
    await cdp.sleep(400);
  };
  const pane = async (page: Page) => {
    await page.navigate(`${ORIGIN}/db`);
    await need(page, `__mc.button("Add connection") || __mc.has("No Databases connections")`, "the Databases pane", 30_000);
    await cdp.sleep(500);
  };
  const connectTo = async (page: Page, name: string) => {
    await need(page, tree(name), `the list has ${name}`);
    if (!(await run<boolean>(page, `Boolean(${tree("analytics", name)}) && ${tree(name)}.getAttribute("aria-expanded") === "true"`))) await run(page, `__mc.dblclick(${tree(name)})`);
    await need(page, tree("analytics", name), `${name} connects and shows its schemas`, 30_000);
  };
  /** A query tab, opened from analytics.events in the tree. */
  const openEvents = async (page: Page, name: string) => {
    await pane(page);
    await connectTo(page, name);
    await expand(page, "analytics", name);
    await expand(page, "Tables", name);
    await need(page, tree("events", name), "analytics has events");
    await run(page, `__mc.dblclick(${tree("events", name)})`);
    await need(page, within("[data-testid=db-run]"), "the table opens a query tab", 30_000);
    await need(page, `(${QUERY}).innerText.includes(${JSON.stringify(name)})`, `the tab is ${name}'s`);
  };

  const section = (title: string) => `[...document.querySelectorAll("button")].find((b) => b.checkVisibility() && b.textContent.trim().startsWith(${JSON.stringify(title)}))`;
  const openSection = async (page: Page, title: string) => {
    await need(page, section(title), `the ${title} section`);
    if (!(await run<boolean>(page, `${section(title)}.getAttribute("aria-expanded") === "true"`))) await run(page, `${section(title)}.click()`);
    await cdp.sleep(300);
  };
  const testResult = `__mc.has("The connection works")`;
  /** Adds a shared connection through the sheet; `refusedFirst` tests it with the system's CAs before the lab's. */
  const addConnection = async (page: Page, o: { name: string; host: string; port: number; tls: boolean; from?: string; refusedFirst?: boolean }) => {
    await pane(page);
    await click(page, `__mc.button("Add connection")`, "Add connection");
    await need(page, field("Database"), "the connection sheet");
    await type(page, field("Name"), o.name);
    await type(page, field("Host"), o.host);
    await type(page, `document.querySelector('input[aria-label="Port"]')`, String(o.port));
    await type(page, field("Database"), db.database);
    await type(page, field("User"), user);
    await type(page, field("Password"), password);
    await openSection(page, "Security (TLS)");
    if (!o.tls) {
      await tap(page, `[...document.querySelectorAll("[role=checkbox]")].find((c) => c.checkVisibility())`);
      await need(page, `__mc.has("cross the network in clear text")`, `${o.name}: turning TLS off warns`);
    }
    await need(page, `document.querySelector('[data-testid="owner-choice"] [data-owner-option="shared"]')`, "the owner choice offers Shared");
    await run(page, `document.querySelector('[data-testid="owner-choice"] [data-owner-option="shared"]').click()`);
    // After the owner: a thing is reached only from hosts of its own owner.
    if (o.from) {
      await openSection(page, "Reached from");
      await tap(page, `document.querySelector('[aria-label="Reached from"]')`);
      await tap(page, `[...document.querySelectorAll("[role=option]")].find((x) => x.checkVisibility() && x.textContent.trim().startsWith(${JSON.stringify(o.from)}))`);
    }
    if (o.refusedFirst) {
      await click(page, `__mc.button("Test connection")`);
      // The form says "TLS" and "certificate" whatever happens: only the error's own words count.
      const refusal = `[...document.querySelectorAll("[data-slot=alert]")].find((a) => a.textContent.includes("invalid peer certificate: UnknownIssuer"))`;
      await need(page, refusal, "the server's certificate is refused with the system's CAs: invalid peer certificate, unknown issuer", 30_000);
      await run(page, `${refusal}.scrollIntoView({ block: "center" })`);
      check(!(await run<boolean>(page, testResult)), `${o.name}: the lab's own CA is not trusted until it is given (no accept-any-certificate)`);
      await shot(page, "tls-refused");
    }
    if (o.tls) await type(page, `document.querySelector('textarea[placeholder="-----BEGIN CERTIFICATE-----"]')`, ca);
    await click(page, `__mc.button("Test connection")`);
    check(await until(page, testResult, 30_000), `${o.name}: Test connection works (${o.tls ? "TLS with the CA given" : "no TLS"}${o.from ? `, reached from ${o.from}` : ""})`);
    await click(page, `__mc.button("Save")`);
    await need(page, tree(o.name), `${o.name} is saved`);
  };

  const download = async (file: string) => {
    const path = join(downloads, file);
    for (let i = 0; i < 100 && !(existsSync(path) && statSync(path).size > 0); i++) await cdp.sleep(100);
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  };

  const sent: { insert?: string; delete?: string; export?: string } = {};
  const perf: Record<string, unknown> = {};

  let directId = "";

  try {
    proxy = await relay(15432);
    tiles = await tileServer();
    child = spawn(server, ["--config", config, "--data", data, "--ui", ui], { stdio: ["ignore", "ignore", "pipe"] });
    child.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString()));
    await cdp.waitForLine(child, /open https:\/\/localhost:\d+\//, "mightyconsole-server");

    // 1. Admin (the default administrator's first sign-in) and a viewer.
    const a = await browser("admin");
    const admin = a.page;
    const first = readFileSync(join(data, "admin-password"), "utf8").trim();
    const adminPassword = `walk ${randomBytes(12).toString("hex")}`;
    await admin.navigate(`${ORIGIN}/`);
    await need(admin, `document.querySelector("input[name=username]")`, "the sign-in page", 30_000);
    await type(admin, `document.querySelector("input[name=username]")`, "admin");
    await type(admin, `document.querySelector("input[name=password]")`, first);
    await click(admin, `document.querySelector("input[name=password]").form.querySelector("button[type=submit]")`, "Sign in");
    await need(admin, `document.querySelector("input[name=current]")`, "the first sign-in asks for a new password", 30_000);
    await type(admin, `document.querySelector("input[name=current]")`, first);
    await type(admin, `document.querySelector("input[name=new]")`, adminPassword);
    await type(admin, `document.querySelector("input[name=again]")`, adminPassword);
    await click(admin, `document.querySelector("input[name=again]").form.querySelector("button[type=submit]")`, "Change password");
    await need(admin, signedIn, "admin is in", 30_000);

    // The SSH host, its key trusted.
    await admin.navigate(`${ORIGIN}/settings/network`);
    await click(admin, `__mc.button("SSH host")`, "the map's Add SSH host");
    await need(admin, field("Username"), "the SSH host sheet");
    await type(admin, field("Name"), HOST);
    await type(admin, field("Host"), jumpHost);
    await type(admin, field("Port"), jumpPort);
    await type(admin, field("Username"), jumps.user);
    await type(admin, `document.querySelector('textarea[placeholder^="-----BEGIN OPENSSH"]')`, sshKey);
    await run(admin, `document.querySelector('[data-testid="owner-choice"] [data-owner-option="shared"]')?.click()`);
    await click(admin, shown("Test"), "Test");
    await need(admin, shown("Trust and connect"), "the unknown host key is shown", 30_000);
    await click(admin, shown("Trust and connect"), "Trust and connect");
    await need(admin, `__mc.has("The login works")`, "the SSH login works with the trusted key", 30_000);
    await click(admin, shown("Save host"), "Save host");
    await need(admin, `!__mc.button("Save host")`, "the SSH host is saved");

    await addConnection(admin, { name: DIRECT, host: "127.0.0.1", port: 15432, tls: true, refusedFirst: true });
    await addConnection(admin, { name: TUNNEL, host: "db.routes.internal", port: 5432, tls: true, from: HOST });
    await addConnection(admin, { name: PLAIN, host: "127.0.0.1", port: proxy.port, tls: false });

    // A map source (DOC-33 §8): a profile of its own, its header a secret.
    await click(admin, `document.querySelector('[aria-label="Add map source"]')`, "Add map source");
    await need(admin, field("URL"), "the map source sheet");
    await type(admin, field("Name"), TILES);
    await type(admin, field("URL"), tiles.url);
    await click(admin, `__mc.button("Test connection")`);
    check(await until(admin, `[...document.querySelectorAll("[data-slot=alert]")].some((a) => a.textContent.includes("401"))`), "without its header the tile server refuses, and the form says so");
    await openSection(admin, "Request headers");
    await type(admin, field("Request headers"), `X-Tiles-Key: ${TILES_KEY}`);
    await click(admin, `__mc.button("Test connection")`);
    check(await until(admin, `[...document.querySelectorAll("[data-slot=alert]")].some((a) => a.textContent.includes("http://127.0.0.1:9 serves the tiles and is not an allowed origin"))`), "with the header, Test connection reads the style and names the server it takes tiles from that is not approved");
    await shot(admin, "map-source-form");
    await click(admin, `__mc.button("Save")`);
    await need(admin, tree(TILES), "the map source is saved under Map sources");
    check(await until(admin, `${tree(PLAIN)}?.textContent.includes("Unencrypted")`), `${PLAIN}: the list marks it Unencrypted`);
    check(!(await run<boolean>(admin, `${tree(DIRECT)}.textContent.includes("Unencrypted")`)), `${DIRECT}: with TLS it is not marked`);

    // 2. The tree, a query tab, running, errors.
    await openEvents(admin, DIRECT);
    for (const schema of ["public", "shop"]) check(await until(admin, tree(schema)), `the tree shows the schema ${schema}`);
    await expand(admin, "events", DIRECT);
    check(await until(admin, `/int/.test(${tree("customer_id")}?.textContent ?? "")`), "a table's columns and their types load when it opens");
    await need(admin, `(${QUERY}).innerText.includes("analytics")`, "the tab holds the SELECT of the table");
    check(await until(admin, `${within("[data-testid=db-risk]")}?.dataset.risk === "Read"`), "the SELECT is classified Read");
    // Ctrl+Enter (Cmd on macOS) runs it.
    await watch(admin);
    await run(admin, `${editorArea("SQL editor")}.focus()`);
    await key(admin, "Enter", "Enter", 13, MOD);
    check(await until(admin, `${textOf("[data-testid=db-status]")}.includes("1,000 rows in")`, 30_000), "Ctrl+Enter runs the statement: 1,000 rows");
    check((await run<boolean>(admin, `Boolean(${within("[data-testid=db-snapshot]")})`)), "the result is marked as a snapshot");
    await shot(admin, "rows");
    // The grid's cell viewer from the keyboard.
    await run(admin, `(${QUERY}).querySelector(".bdg-scroller").focus()`);
    await key(admin, "ArrowDown", "ArrowDown", 40);
    await key(admin, "Enter", "Enter", 13);
    check(await until(admin, `document.querySelector('[data-testid="db-cell"]')`, 10_000), "arrows and Enter open the cell's value");
    await key(admin, "Escape", "Escape", 27);
    await need(admin, `!document.querySelector('[data-testid="db-cell"]')`, "Escape closes it");

    await execute(admin, "SELECT id\nFORM analytics.events;");
    check((await run<string>(admin, `${within("[data-testid=db-error]")}?.dataset.kind ?? ""`)) === "Syntax", "a syntax error is shown as one");
    check(/correlation id \S+/.test(await run<string>(admin, `${within("[data-testid=db-error] details")}?.textContent ?? ""`)), "the syntax error shows a correlation id under Details");
    check(await until(admin, `(${QUERY}).querySelector(".squiggly-error")`, 10_000), "the syntax error's place is marked in the editor");
    await shot(admin, "syntax-error");
    await execute(admin, "SELECT no_such_column FROM analytics.events;");
    const wrong = await resultText(admin);
    check(wrong.includes("42703") && wrong.includes("no_such_column"), "a database error shows PostgreSQL's message and SQLSTATE");

    directId = await run<string>(admin, `__mc.item(${JSON.stringify(DIRECT)}).querySelector("[data-profile-id]").getAttribute("data-profile-id")`);

    // Destructive: the connection's name, exactly.
    const inPublic = () => run<number>(admin, `Number(${tree("public")}.textContent.replace("public", ""))`);
    // The lab's database outlives a run: what a failed one left behind goes first.
    for (const left of ["VIEW IF EXISTS public.mc_walk_view", "FUNCTION IF EXISTS public.mc_walk_put()", "TABLE IF EXISTS public.mc_walk"]) await destroy(admin, `DROP ${left};`, DIRECT);
    await execute(admin, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'f');");
    const relations = Number((await cells(admin))[0]);
    await need(admin, `Number(${tree("public")}.textContent.replace("public", "")) === ${relations}`, "the tree no longer counts what was dropped");
    await execute(admin, "CREATE TABLE public.mc_walk (id int PRIMARY KEY, note text);");
    check(await until(admin, within("[data-testid=db-written]")), "CREATE TABLE (Write) runs without a confirmation");
    check(await until(admin, `Number(${tree("public")}.textContent.replace("public", "")) === ${relations + 1}`), "the tree is read again after the schema changed");
    sent.insert = `INSERT INTO public.mc_walk VALUES (1, '${ROW_VALUE}');`;
    await execute(admin, sent.insert);
    check((await status(admin)).includes("1 row changed"), "INSERT: 1 row changed");
    sent.delete = "DELETE FROM public.mc_walk;";
    await execute(admin, sent.delete);
    await need(admin, confirmInput, "DELETE without WHERE asks for confirmation");
    await type(admin, confirmInput, DIRECT.slice(0, -1));
    check(await run<boolean>(admin, `${confirmButton}.disabled`), "part of the name does not enable it");
    await shot(admin, "confirm");
    await click(admin, `[...document.querySelectorAll("[data-testid=db-confirm] button")].find((b) => b.textContent.trim() === "Cancel")`, "Cancel");
    await execute(admin, "SELECT count(*) FROM public.mc_walk;");
    check((await cells(admin))[0] === "1", "cancelling the confirmation runs nothing");
    await destroy(admin, sent.delete, DIRECT);
    check((await status(admin)).includes("1 row deleted") && (await resultText(admin)).includes("Confirmed by"), "with the name typed it runs: 1 row deleted, Confirmed by");

    // Cancel: nothing keeps running in PostgreSQL.
    const stillRunning = `SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND backend_type = 'client backend' AND query LIKE 'SELECT count(*) FROM analytics.events a,%' AND pid <> pg_backend_pid();`;
    const running = async (page: Page) => {
      await execute(page, stillRunning);
      return (await cells(page))[0];
    };
    // Another person's session asks, so the statement's tab stays as it is.
    const v = await browser("viewer");
    const viewer = v.page;
    await cdp.signIn(viewer, ORIGIN);
    await openEvents(viewer, DIRECT);
    for (const how of ["button", "Shift+Escape"]) {
      await write(admin, LONG);
      await click(admin, within("[data-testid=db-run]"), "Run");
      await need(admin, within("[data-testid=db-cancel]"), "the long statement runs");
      await cdp.sleep(800);
      check((await running(viewer)) === "1", `(control) while it runs, another session sees it in pg_stat_activity (${how})`);
      if (how === "button") await click(admin, within("[data-testid=db-cancel]"), "Cancel");
      else await key(admin, "Escape", "Escape", 27, 8);
      check(await until(admin, `${textOf("[data-testid=db-status]")}.includes("Cancelled after")`), `Cancel by ${how} ends it`);
      await cdp.sleep(500);
      const left = await running(viewer);
      check(left === "0", `after Cancel by ${how} PostgreSQL runs it no more (${left} still active)`);
    }

    // The same behind the SSH host.
    check(await lookup("db.routes.internal").then(() => false, () => true), "db.routes.internal does not resolve on this machine");
    await openEvents(admin, TUNNEL);
    await execute(admin, "SELECT id, kind FROM analytics.events ORDER BY id LIMIT 5;");
    check((await status(admin)).includes("5 rows in"), `${TUNNEL}: rows through the SSH host`);
    await write(admin, LONG);
    await click(admin, within("[data-testid=db-run]"), "Run");
    await need(admin, within("[data-testid=db-cancel]"), "the long statement runs through the SSH host");
    await cdp.sleep(800);
    check((await running(viewer)) === "1", `(control) ${TUNNEL}: PostgreSQL runs it`);
    await click(admin, within("[data-testid=db-cancel]"), "Cancel");
    check(await until(admin, `${textOf("[data-testid=db-status]")}.includes("Cancelled after")`), `${TUNNEL}: Cancel ends it`);
    await cdp.sleep(500);
    check((await running(viewer)) === "0", `${TUNNEL}: the cancel request reached PostgreSQL through the SSH host`);
    await shot(admin, "ssh");

    // 3. The viewer: READ ONLY in PostgreSQL itself. The view writes when selected from, which no
    // classifier can see.
    await openEvents(admin, DIRECT);
    await execute(admin, "CREATE FUNCTION public.mc_walk_put() RETURNS int LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.mc_walk VALUES (2, 'put'); RETURN 1; END $$;");
    check(await until(admin, within("[data-testid=db-written]")), "the walk's writing function is made");
    await execute(admin, "CREATE VIEW public.mc_walk_view AS SELECT public.mc_walk_put() AS wrote;");
    check(await until(admin, within("[data-testid=db-written]")), "a view over it is made");

    await openEvents(viewer, DIRECT);
    check(await until(viewer, within("[data-testid=db-read-only-badge]")) && (await run<boolean>(viewer, `Boolean(${within("[data-testid=db-read-only]")})`)), "the viewer's tab says read only, in the title and a banner");
    await execute(viewer, "SELECT count(*) FROM analytics.events;");
    check((await cells(viewer))[0] === "1,000,000" || (await cells(viewer))[0] === "1000000", "the viewer reads");
    await write(viewer, "SELECT * FROM public.mc_walk_view;");
    check(await until(viewer, `${within("[data-testid=db-risk]")}?.dataset.risk === "Read"`), "the writing view's SELECT is classified Read");
    await execute(viewer, "SELECT * FROM public.mc_walk_view;");
    const refused = await resultText(viewer);
    check(refused.includes("25006") && refused.includes("read-only transaction"), "PostgreSQL refuses the write inside the viewer's READ ONLY session (SQLSTATE 25006)");
    await shot(viewer, "read-only");
    await execute(viewer, "UPDATE public.mc_walk SET note = 'no' WHERE id = 1;");
    check((await run<string>(viewer, `${within("[data-testid=db-refused]")}?.dataset.perm ?? ""`)) === "db.write", "the viewer's UPDATE is refused: db.write");
    await execute(viewer, "DELETE FROM public.mc_walk;");
    check((await run<string>(viewer, `${within("[data-testid=db-refused]")}?.dataset.perm ?? ""`)) === "db.destroy", "the viewer's DELETE is refused: db.destroy, with no confirmation");
    await openEvents(admin, DIRECT);
    await execute(admin, "SELECT count(*) FROM public.mc_walk;");
    check((await cells(admin))[0] === "0", "nothing the viewer ran wrote");
    await execute(admin, "SELECT * FROM public.mc_walk_view;");
    check((await cells(admin))[0] === "1", "(control) the same view writes in a session that may write");

    // 4. Export.
    sent.export = `SELECT 1 AS id, 'a,${ROW_VALUE}' AS quoted, NULL::text AS nothing;`;
    await execute(admin, sent.export);
    const formats: [string, string, string][] = [
      ["CSV", "result.csv", `id,quoted,nothing\n1,"a,${ROW_VALUE}",\n`],
      ["TSV", "result.tsv", `id\tquoted\tnothing\n1\ta,${ROW_VALUE}\t\n`],
      ["JSON Lines", "result.jsonl", `{"id":1,"quoted":"a,${ROW_VALUE}","nothing":null}\n`],
    ];
    for (const [label, file, expected] of formats) {
      await click(admin, `__mc.button("Export…")`, "Export");
      await need(admin, `document.querySelector('[data-testid="db-export"]')`, "the export dialog");
      await tap(admin, `document.querySelector('[data-testid="db-export"] [role=combobox]')`);
      await tap(admin, `[...document.querySelectorAll("[role=option]")].find((o) => o.checkVisibility() && o.textContent.trim() === ${JSON.stringify(label)})`);
      await click(admin, `[...document.querySelectorAll('[data-testid="db-export"] button')].find((b) => b.textContent.trim() === "Export")`, "Export");
      const got = await download(file);
      check(got === expected, `Export ${label}: ${file} holds the result${got === expected ? "" : ` (${JSON.stringify(got)})`}`);
      await need(admin, `!document.querySelector('[data-testid="db-export"]')`, "the dialog closes");
    }
    await execute(admin, "UPDATE public.mc_walk SET note = 'x' WHERE id = 99;");
    await click(admin, `__mc.button("Export…")`, "Export");
    check(await until(admin, `document.querySelector('[data-testid="db-export-not-read"]')`), "a statement that writes is not exported: the dialog says so");
    await key(admin, "Escape", "Escape", 27);
    await need(admin, `!document.querySelector('[data-testid="db-export"]')`, "Escape closes the dialog");

    // PostGIS's own output on the map, under the server's CSP, and an MBTiles file of the data
    // directory's basemaps folder (DOC-19 §5, DOC-33 OQ 8).
    const map = (selector: string) => within(`[data-testid=db-map]${selector}`);
    for (const [table, shapes] of [["geo.places", 4], ["geo.parcels", 20]] as const) {
      await execute(admin, `SELECT * FROM ${table};`);
      if (!(await run<boolean>(admin, `Boolean(${map("")})`))) await click(admin, within("[data-testid=db-map-toggle]"), "Map");
      await need(admin, map(""), "the map panel");
      if (await run<boolean>(admin, `document.createElement("canvas").getContext("webgl2") === null`)) {
        check(await until(admin, `${map("")}?.innerText.includes("WebGL 2")`), "without WebGL 2 the map says so");
        break;
      }
      check(await until(admin, `${map(" canvas")} && !${map(" [data-testid=db-map-busy]")} && ${map("")}.innerText.includes("${shapes} loaded rows")`, 30_000), `${table}: the map draws the ${shapes} loaded rows`);
      check(!(await run<boolean>(admin, `Boolean(${map(" [role=alert]")})`)) && !/no shape|could not be read|uses EPSG|no SRID/.test(await run<string>(admin, `${map("")}.innerText`)), `${table}: every shape is on it`);
      if (table === "geo.places") {
        await click(admin, within("[data-testid=db-basemap]"), "Basemap");
        await tap(admin, `[...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent.includes("MBTiles"))?.querySelector("[role=radio]")`);
        await need(admin, `document.querySelector("[role=dialog] [role=combobox]")`, "the folder's files");
        await click(admin, `document.querySelector("[role=dialog] [role=combobox]")`, "the files");
        await need(admin, `[...document.querySelectorAll("[role=option]")].some((o) => o.textContent.includes("walk-world.mbtiles"))`, "the file in the list");
        await click(admin, `[...document.querySelectorAll("[role=option]")].find((o) => o.textContent.includes("walk-world.mbtiles"))`, "the file");
        check(await until(admin, `${map(" [data-testid=db-map-source]")}?.textContent === "walk-world.mbtiles · Walk tiles"`), "an MBTiles file of the server's basemaps folder is the basemap, its attribution as text");
        await key(admin, "Escape", "Escape", 27);
        await cdp.sleep(2000);
        check(await until(admin, `!${map(" [data-testid=db-map-busy]")}`) && !(await run<string>(admin, `${map("")}.innerText`)).includes("did not load"), "its tiles load through /rpc/ws");

        // A map source: MapLibre takes the rewritten style, and only the server asks the tile server.
        await click(admin, within("[data-testid=db-basemap]"), "Basemap");
        await tap(admin, `[...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent.trim() === "A map source")?.querySelector("[role=radio]")`);
        await need(admin, `document.querySelector("[role=dialog] [role=combobox]")`, "the map sources");
        await click(admin, `document.querySelector("[role=dialog] [role=combobox]")`, "the sources");
        await need(admin, `[...document.querySelectorAll("[role=option]")].some((o) => o.textContent.trim() === "${TILES}")`, "the source in the list");
        await click(admin, `[...document.querySelectorAll("[role=option]")].find((o) => o.textContent.trim() === "${TILES}")`, "the source");
        check(await until(admin, `${map(" [data-testid=db-map-source]")}?.textContent === "${TILES} · Walk source"`), "a map source is the basemap, its attribution as text");
        await key(admin, "Escape", "Escape", 27);
        await cdp.sleep(2000);
        const text = await run<string>(admin, `${map("")}.innerText`);
        check((await until(admin, `!${map(" [data-testid=db-map-busy]")}`)) && !/did not load|could not be used/.test(text), "MapLibre takes the source's own style and its tiles");
        check(text.includes("http://127.0.0.1:9"), "what the style takes from a server that is not approved is left out, and named");
        for (const [what, asked] of [["tiles", /^\/land\/\d+\/\d+\/\d+\.png$/], ["vector tiles", /^\/places\//], ["icons", /^\/sprite(@2x)?\.png$/], ["glyphs", /^\/fonts\/Walk Sans\/0-255\.pbf$/]] as const) check(tiles.asked.some((path) => asked.test(path)), `the map asked for its ${what} through the server`);
        check(!(await run<boolean>(admin, `performance.getEntriesByType("resource").some((e) => !e.name.startsWith(location.origin) && /^https?:/.test(e.name))`)), "the browser asked no other host");
        await shot(admin, "map-source");
        await click(admin, within("[data-testid=db-basemap]"), "Basemap");
        await tap(admin, `document.querySelector("[role=dialog] [role=radio]")`);
        await key(admin, "Escape", "Escape", 27);
      }
      await shot(admin, `map-${table.split(".")[1]!}`);
    }
    await click(admin, within("[data-testid=db-map-toggle]"), "Map");

    // The map of a table, from its menu: PostGIS's tiles, and a row by its shape (DOC-19 §5.3).
    await expand(admin, "geo", DIRECT);
    // Each schema has a Tables of its own, and the tree's rows follow their parent.
    const under = (label: string) => `(() => { const all = [...document.querySelectorAll("[role=treeitem]")]; const at = all.indexOf(${tree("geo", DIRECT)}); return at < 0 ? undefined : all.slice(at + 1).find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)})); })()`;
    if (!(await run<boolean>(admin, `${under("Tables")}?.getAttribute("aria-expanded") === "true"`))) await run(admin, `${under("Tables")}.querySelector("svg").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
    await need(admin, under("places"), "geo has places");
    await run(admin, `${under("places")}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))`);
    await click(admin, shown("Open map"), "Open map");
    const table = (selector: string) => `document.querySelector(${JSON.stringify(`[data-testid=db-table-map]${selector}`)})`;
    await need(admin, table(""), "the table's map opens", 30_000);
    if (!(await run<boolean>(admin, `document.createElement("canvas").getContext("webgl2") === null`))) {
      check((await until(admin, `${table(" canvas")} && !${table(" [data-testid=db-map-busy]")}`, 30_000)) && !(await run<boolean>(admin, `Boolean(${table(" [role=alert]")})`)), "geo.places draws from the server's tiles");
      await shot(admin, "table-map");
    }
    await click(admin, shown("Open rows"), "Open rows");
    await need(admin, QUERY, "Open rows is the way to the table's rows");

    await destroy(admin, "DROP VIEW public.mc_walk_view;", DIRECT);
    await destroy(admin, "DROP FUNCTION public.mc_walk_put();", DIRECT);
    await destroy(admin, "DROP TABLE public.mc_walk;", DIRECT);

    // 5. DOC-18 §1's web budget on 1,000,000 rows.
    const first_row = `(${QUERY})?.querySelector(".bdg-body [role=gridcell]")`;
    const timeToFirstRows = async (page: Page) => {
      await run(page, `${editorArea("SQL editor")}.focus()`);
      await run(
        page,
        `(() => { window.__ttfr = new Promise((resolve) => { let t0; let gone = false; addEventListener("keydown", (e) => { if (e.key !== "Enter") return; t0 = performance.now(); const tick = () => { const cell = ${first_row}; if (!cell) gone = true; if (gone && cell) resolve(performance.now() - t0); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); }, { capture: true, once: true }); }); return true; })()`,
      );
      await watch(page);
      await key(page, "Enter", "Enter", 13, MOD);
      const ms = await run<number>(page, "Promise.race([window.__ttfr, new Promise((r) => setTimeout(() => r(-1), 30000))])");
      return ms;
    };
    const refresh = await run<number>(admin, `new Promise((resolve) => { const t = []; const f = (now) => { t.push(now); if (t.length < 61) requestAnimationFrame(f); else { const d = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b); resolve(d[30]); } }; requestAnimationFrame(f); })`);
    const ttfr: Record<string, number[]> = {};
    // Over TLS with the CA (the direct connection), a new tab each set: the first run opens the session.
    for (const [name, sql] of [["1,000 rows of 5 columns", `SELECT * FROM analytics.events LIMIT 1000;`], ["1,000,000 rows of 10 columns", WIDE]] as const) {
      await openEvents(admin, DIRECT);
      await write(admin, sql);
      const samples: number[] = [];
      for (let i = 0; i < 6; i++) {
        samples.push(Math.round(await timeToFirstRows(admin)));
        await need(admin, ended, "the run ends", 120_000);
        await cdp.sleep(500);
      }
      ttfr[name] = samples;
    }
    check(Object.values(ttfr).flat().every((ms) => ms > 0), "time to first rows was measured");

    // Scrolling 200 px a frame while 1,000,000 rows stream.
    const scrolls: Record<string, number | boolean>[] = [];
    for (let i = 0; i < 3; i++) {
      await watch(admin);
      await click(admin, within("[data-testid=db-run]"), "Run");
      await need(admin, `${within("[data-testid=db-cancel]")} && ${first_row}`, "rows arrive while it still runs", 30_000);
      const s = await run<Record<string, number | boolean>>(
        admin,
        `new Promise((resolve) => { const tab = ${QUERY}; const s = tab.querySelector(".bdg-scroller"); const loaded = () => Number(tab.querySelector('[role=grid]')?.getAttribute("aria-rowcount") ?? 0); const d = []; let last; let streaming = 0; const t0 = performance.now(); const step = (now) => { const runs = tab.querySelector("[data-testid=db-cancel]") !== null; if (last !== undefined && runs) d.push(now - last); if (runs) streaming = performance.now() - t0; last = now; s.scrollTop += 200; if (runs && performance.now() - t0 < 5000) requestAnimationFrame(step); else { d.sort((a, b) => a - b); const q = (p) => d[Math.min(d.length - 1, Math.floor(p * d.length))]; resolve({ frames: d.length, streamingMs: Math.round(streaming), p50: q(0.5), p95: q(0.95), p99: q(0.99), max: d.at(-1), over32ms: d.filter((x) => x > 32).length, stillRunning: runs, ariaRows: loaded() }); } }; requestAnimationFrame(step); })`,
      );
      scrolls.push(s);
      await need(admin, ended, "the stream ends", 120_000);
      await cdp.sleep(1000);
    }
    check(scrolls.every((s) => Number(s["frames"]) > 0), "frames were measured while rows streamed");
    check((await status(admin)).includes("1,000,000 rows in"), "all 1,000,000 rows of 10 columns stream into the grid");
    const finished = await status(admin);
    // Scrolled to the end, the last row is there.
    await run(admin, `(() => { const s = (${QUERY}).querySelector(".bdg-scroller"); s.scrollTop = s.scrollHeight; return true; })()`);
    // The header is row 1; the query has no ORDER BY, so the row's number says it, not its id.
    check(await until(admin, `(${QUERY}).querySelector('[role=grid]').getAttribute("aria-rowcount") === "1000001" && (${QUERY}).querySelector('[role=row][aria-rowindex="1000001"]') !== null`), "the last row is reachable by scrolling");
    await shot(admin, "million");

    // Cancel while rows stream keeps them.
    await write(admin, "SELECT a.id FROM analytics.events a, analytics.events b;");
    await watch(admin);
    await click(admin, within("[data-testid=db-run]"), "Run");
    await need(admin, `${within("[data-testid=db-cancel]")} && ${first_row}`, "an endless result streams", 30_000);
    await cdp.sleep(1000);
    await click(admin, within("[data-testid=db-cancel]"), "Cancel");
    check(await until(admin, `/Cancelled after .+ rows that arrived are kept/.test(${textOf("[data-testid=db-status]")})`), "Cancel mid-stream keeps the rows that arrived");
    check((await cells(admin)).length > 0, "they are still in the grid");

    // How soon PostgreSQL gets the cancel request: the press in the page, its arrival at the relay.
    await openEvents(admin, PLAIN);
    const cancelMs: number[] = [];
    for (let i = 0; i < 10; i++) {
      await write(admin, LONG);
      await click(admin, within("[data-testid=db-run]"), "Run");
      await need(admin, within("[data-testid=db-cancel]"), "the statement runs");
      await cdp.sleep(500);
      const seen = proxy.cancels.length;
      const pressed = await run<number>(admin, `(() => { const t = Date.now(); ${within("[data-testid=db-cancel]")}.click(); return t; })()`);
      for (let w = 0; w < 100 && proxy.cancels.length === seen; w++) await cdp.sleep(20);
      cancelMs.push(proxy.cancels.length > seen ? proxy.cancels[seen]! - pressed : -1);
      await need(admin, `!${within("[data-testid=db-cancel]")}`, "it is cancelled");
    }
    check(cancelMs.every((ms) => ms >= 0), "every Cancel sends PostgreSQL a cancel request");

    const sortedTtfr = Object.fromEntries(Object.entries(ttfr).map(([k, v]) => [k, { samplesMs: v, firstRunMs: v[0], medianWarmMs: quantile(v.slice(1).sort((x, y) => x - y), 0.5), maxWarmMs: Math.max(...v.slice(1)) }]));
    Object.assign(perf, {
      method: {
        timeToFirstRows: "keydown of Ctrl/Cmd+Enter in the page to the frame with the first grid cell; the first sample opens the tab's session; over TLS; includes the database's own time",
        scroll: "scrollTop + 200 px per animation frame while the statement runs (at most 5 s); frame intervals are rAF to rAF, counted only while it runs",
        cancel: "Date.now() at the click in the page to Date.now() when a TCP relay between the server and PostgreSQL receives the CancelRequest (no TLS on that connection)",
      },
      machine: { cpu: cpus()[0]?.model, cores: cpus().length, os: `${platform()} ${release()} ${arch()}`, ci: Boolean(process.env["CI"]) },
      browser: a.product,
      server: /[\\/]release[\\/]/.test(server) ? "release build" : "debug build",
      refreshIntervalMs: refresh,
      timeToFirstRows: sortedTtfr,
      scrollWhileStreaming: scrolls,
      millionRows: finished.split("\n")[0],
      cancel: { samplesMs: cancelMs, medianMs: quantile([...cancelMs].sort((x, y) => x - y), 0.5), maxMs: Math.max(...cancelMs) },
    });
    // DOC-18 §1. Recorded and noted, never a failed run: these are wall-clock times of this machine.
    const firstRows = Math.max(...ttfr["1,000,000 rows of 10 columns"]!);
    const p95 = Math.max(...scrolls.map((s) => Number(s["p95"])));
    const long = scrolls.reduce((sum, s) => sum + Number(s["over32ms"]), 0);
    const slowest = Math.max(...cancelMs);
    const budget = [
      { name: "time to first rows, 1,000,000 x 10", target: "under 500 ms plus the database's time", measured: `${firstRows} ms worst of 6, the database's time included`, met: firstRows < 500 },
      { name: "scroll while streaming", target: `p95 at most 1.1 x ${refresh.toFixed(1)} ms and no frame over 32 ms`, measured: `p95 ${p95.toFixed(1)} ms in the worst run, ${long} frames over 32 ms`, met: p95 <= 1.1 * refresh && long === 0 },
      { name: "cancel to the driver's cancel request", target: "at most 100 ms", measured: `${slowest} ms worst of ${cancelMs.length}`, met: slowest <= 100 },
    ];
    perf["budget"] = budget;
    const missed = budget.filter((b) => !b.met);
    console.log(`acceptance note: ${missed.length === 0 ? "budget met (first rows, scroll, cancel)" : `budget missed: ${missed.map((b) => `${b.name} (${b.measured}; target ${b.target})`).join("; ")}`}`);
    writeFileSync(join(evidence, "db-perf.json"), `${JSON.stringify(perf, null, 2)}\n`);
    console.log(`db walk: budget ${JSON.stringify(perf)}`);

    // 6. What a reload keeps, the palette, Vietnamese and dark.
    // Dark is chosen in Settings: appearance() only paints the page, which a reload forgets.
    const theme = `document.documentElement.dataset.theme`;
    await need(admin, `${theme} === "light"`, "(control) the theme starts light");
    await key(admin, ",", "Comma", 188, MOD);
    const dark = `[...document.querySelectorAll('[aria-label="Colour scheme"] button')].find((b) => b.checkVisibility() && b.textContent.trim() === "Dark")`;
    await need(admin, dark, "Settings offers Dark");
    await tap(admin, dark);
    await need(admin, `${theme} === "dark"`, "Dark is chosen in Settings");
    await openEvents(admin, DIRECT);
    await execute(admin, "SELECT id, kind FROM analytics.events ORDER BY id LIMIT 3;");
    const width = `parseFloat((${QUERY}).querySelectorAll("[role=columnheader]")[1].style.width)`;
    const before = await run<number>(admin, width);
    await run(admin, `(() => { const h = (${QUERY}).querySelectorAll("[role=columnheader]")[1].querySelector(".bdg-resize"); const x = h.getBoundingClientRect().x; for (const [type, dx] of [["pointerdown", 0], ["pointermove", 90], ["pointerup", 90]]) h.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x + dx })); return true; })()`);
    await cdp.sleep(1200);
    const wider = await run<number>(admin, width);
    check(wider > before + 50, "a column is resized");
    const sidebar = `document.querySelector("[data-pane=sidebar]").getBoundingClientRect().width`;
    const narrow = await run<number>(admin, sidebar);
    await run(admin, `document.querySelector('[aria-label="Resize sidebar"]').focus()`);
    for (let i = 0; i < 3; i++) await key(admin, "ArrowRight", "ArrowRight", 39);
    await cdp.sleep(800);
    const widened = await run<number>(admin, sidebar);
    check(widened > narrow + 20, "the sidebar is widened from the keyboard");
    await admin.navigate(await run<string>(admin, "location.href"));
    await need(admin, within("[data-testid=db-run]"), "after a reload the query tab is back", 30_000);
    check(await until(admin, `Math.abs(${sidebar} - ${widened}) < 2`), "the sidebar keeps its width after the reload");
    check(await until(admin, `${theme} === "dark"`), "the theme chosen in Settings is still dark after the reload");
    // Monaco draws spaces as no-break spaces.
    check(await until(admin, `(${QUERY}).innerText.replaceAll("\\u00a0", " ").includes("ORDER BY id LIMIT 3")`), "with its SQL");
    await pane(admin);
    await connectTo(admin, DIRECT);
    await openEvents(admin, DIRECT);
    await execute(admin, "SELECT id, kind FROM analytics.events ORDER BY id LIMIT 3;");
    check(Math.abs((await run<number>(admin, width)) - wider) < 1, "the column keeps its width after the reload");
    // Outside the editor: inside it Cmd/Ctrl+K is the start of one of Monaco's chords.
    await run(admin, `(${QUERY}).querySelector(".bdg-scroller").focus()`);
    await key(admin, "k", "KeyK", 75, MOD);
    await need(admin, `document.querySelector('[role=combobox], input[role=combobox]')`, "Ctrl+K opens the palette");
    await admin.send("Input.insertText", { text: "New query" });
    await need(admin, `[...document.querySelectorAll("[role=option]")].some((o) => o.textContent.includes("Databases: New query"))`, "the palette offers Databases: New query");
    await key(admin, "Enter", "Enter", 13);
    check(await until(admin, `(${QUERY})?.innerText.includes("Query 1") || (${QUERY})?.innerText.includes("Query 2")`), "the palette opens a new query tab");

    await appearance(ctx(admin), "dark", "comfortable");
    await openEvents(admin, DIRECT);
    await run(admin, `localStorage.setItem("mightyconsole.locale", "vi")`);
    await viewer.send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("mightyconsole.locale", "vi")` });
    await viewer.navigate(await run<string>(viewer, "location.href"));
    await need(viewer, within("[data-testid=db-run]"), "the viewer's tab in Vietnamese", 30_000);
    await appearance(ctx(viewer), "dark", "comfortable");
    await cdp.sleep(1000);
    check(await run<boolean>(viewer, `document.documentElement.lang === "vi" && (${QUERY}).innerText.includes("Chỉ đọc") && !(${QUERY}).innerText.includes("Read only")`), "in Vietnamese the tab says Chỉ đọc, not Read only");
    await shot(viewer, "vi-dark");

    // What no page shows: the passwords and the SSH key.
    for (const [name, page] of pages) {
      const body = await run<string>(page, `document.body.innerText + [...document.querySelectorAll("input, textarea")].map((i) => i.value).join(" ")`);
      check(![password, adminPassword, sshKey.split("\n")[1]!].some((s) => body.includes(s)), `${name}: no password or key on the page`);
      const elsewhere = page.requests.filter((url) => !/^(data|blob):/.test(url) && new URL(url).host !== new URL(ORIGIN).host);
      check(elsewhere.length === 0, `${name}: the page asked no other host (${elsewhere.slice(0, 3).join(", ")})`);
    }

    // 7. The audit log (DOC-33 §6), after the server flushed it.
    const gone = new Promise((done) => child!.once("exit", done));
    child.kill("SIGINT");
    await gone;
    const auditDir = join(data, "audit");
    const logs = files(auditDir, []).filter((f) => f.endsWith(".jsonl"));
    const raw = logs.map((f) => readFileSync(f, "utf8")).join("");
    type Entry = { action: { name: string }; outcome: unknown; decision: unknown; approvalId: string | null; correlationId: string; target: { id: string } | null; detail?: Record<string, string>; principalChain: { id: string }[] };
    const entries = raw.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { entry?: Entry } & Entry).map((r) => r.entry ?? r);
    const of = (action: string) => entries.filter((e) => e.action?.name === action);
    const has = (action: string, detail: Record<string, string>) => of(action).some((e) => Object.entries(detail).every(([k, val]) => e.detail?.[k] === val));
    // The profile an entry is about: a completion's is on its admission entry.
    const targetOf = (e: Entry) => of(e.action.name).find((a) => a.correlationId === e.correlationId && a.target !== null)?.target?.id;
    const direct = (e: Entry) => targetOf(e) === directId;
    const openedBy = (access: string) => new Set(of("db.sessions.open").filter((e) => e.detail?.["access"] === access).map((e) => e.principalChain[0]!.id));
    const [readers, writers] = [openedBy("read_only"), openedBy("read_write")];
    // A completion names no target: its admission entry, with the same correlation id, does.
    const named = of("db.connect").filter((e) => e.target !== null).map((e) => e.correlationId);
    check(has("db.connect", { tool: "db" }) && of("db.connect").every((e) => named.includes(e.correlationId)), "audit: db.connect with the profile and the tool");
    check(has("db.test", { tool: "db" }), "audit: db.test");
    check(has("db.sessions.open", { access: "read_write" }) && has("db.sessions.open", { access: "read_only" }), "audit: db.sessions.open with its access mode, both modes");
    check(of("db.query.write").some((e) => direct(e) && e.detail?.["kind"] === "INSERT" && e.detail["sql_sha256"] === sha256(sent.insert!) && e.detail["rows"] === "1"), "audit: the write with its profile, kind, the SHA-256 of its SQL and rows");
    check(of("db.query.destroy").some((e) => direct(e) && e.approvalId !== null && e.detail?.["sql_sha256"] === sha256(sent.delete!) && e.detail["rows"] === "1"), "audit: the confirmed destroy with its profile, approval, SHA-256 and rows");
    check(new Set(of("db.export").filter((e) => direct(e) && e.detail?.["sql_sha256"] === sha256(sent.export!) && e.detail["rows"] === "1" && Number(e.detail["bytes"]) > 0).map((e) => e.detail!["format"])).size === 3, "audit: each export with its profile, format, rows, bytes and SHA-256");
    check(["db.query.write", "db.query.destroy"].every((action) => of(action).some((e) => (e.decision as { kind: string }).kind === "Deny" && direct(e) && readers.has(e.principalChain[0]!.id) && !writers.has(e.principalChain[0]!.id))), "audit: the refused write and destroy name the viewer, not the administrator, and the profile");
    check(of("db.query.read").every((e) => e.detail?.["reason"] !== undefined), "audit: no successful read is recorded (the default)");
    const secrets: [string, string][] = [["SQL", "mc_walk"], ["SQL", "analytics.events"], ["SQL", "no_such_column"], ["a row's value", ROW_VALUE], ["the database password", password], ["the map source's header", TILES_KEY], ["the administrator's password", adminPassword], ["the SSH key", sshKey.split("\n")[1]!]];
    for (const [what, needle] of secrets) {
      check(!raw.includes(needle), `audit: ${what} (${what === "SQL" ? needle : "not shown"}) is not in the log`);
      check(!output.includes(needle), `server output: ${what} (${what === "SQL" ? needle : "not shown"}) is not in it`);
    }
    const stored = files(data, ["audit", "downloads", "browser-admin", "browser-viewer"]).filter((f) => {
      const bytes = readFileSync(f);
      return [password, TILES_KEY, adminPassword, sshKey.split("\n")[1]!].some((s) => bytes.includes(s));
    });
    check(stored.length === 0, `no password or key in plain text in the data directory${stored.length ? ` (${stored.join(", ")})` : ""}`);
    const verify = spawnSync(server, ["audit", "verify", "--data", data], { encoding: "utf8" });
    check(verify.status === 0, `audit verify passes (${logs.length} file${logs.length === 1 ? "" : "s"}, ${entries.length} entries)`);
    writeFileSync(join(evidence, "db-audit-entries.json"), `${JSON.stringify(entries.filter((e) => e.action?.name.startsWith("db.")), null, 1)}\n`);
  } catch (error) {
    failures.push(String(error));
    console.error(String((error as Error).stack ?? error));
    for (const [name, page] of pages) await page.screenshot(join(shots, `db-failed-${name}.png`)).catch(() => undefined);
    console.error(output.slice(-4000));
  } finally {
    child?.kill();
    proxy?.close();
    tiles?.close();
    for (const b of browsers) b.kill();
    await cdp.sleep(500);
    rmSync(data, { recursive: true, force: true });
  }
  for (const [name, page] of pages) check(page.errors.filter((e) => !/about:blank|Failed to load resource/.test(e)).length === 0, `${name}: no page error (${page.errors.slice(0, 3).join(" | ")})`);
  console.log(`db walk: ${failures.length} failure(s)`);
  return failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [server, evidence] = process.argv.slice(2);
  if (!server || !evidence) {
    console.error("usage: node db-walk.mts SERVER EVIDENCE_DIR");
    process.exit(2);
  }
  process.exit(await main(resolve(server), resolve(evidence)));
}
