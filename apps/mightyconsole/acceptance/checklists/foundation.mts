// TSK-79, the foundation (Mightyconsole spec section 18). Every item is wired to the tests that
// prove it, plus a walk through the shell in a browser with screenshots.
import { browser, cargo, type Checklist, command, manual, server, vitest } from "../checklist.mts";

const LAB_ALL = ["nats", "kafka", "k8s", "temporal", "docker", "langgraph"];

export default {
  id: "foundation",
  task: "TSK-79",
  title: "Foundation",
  builtWhen: "apps/mightyconsole/server/src/tools/echo",
  lab: LAB_ALL,
  items: [
    {
      id: "layout",
      text: "apps/mightyconsole/{server,rpc-gen,ui,lab} exist; every Cargo.toml and package.json says AGPL-3.0-only; the AGPL text; deny.toml exceptions; check-licenses and cargo deny pass; nothing permissive depends on apps/mightyconsole.",
      checks: [
        command("check-licenses", ["node", "scripts/check-licenses.mjs"]),
        command("cargo deny check licenses bans sources", ["cargo", "deny", "check", "licenses", "bans", "sources"], { requires: ["cargo-deny"] }),
      ],
    },
    {
      id: "listen",
      text: "With no flags the server listens on 127.0.0.1:7443 only, makes its certificate once and reuses it, prints the URL and the fingerprint; another address with the generated certificate prints the self-signed certificate warning.",
      checks: [
        cargo("cli::tests::no_flags_means_loopback_7443_and_a_generated_certificate"),
        cargo("tls::tests::the_certificate_is_made_once_and_reused"),
        server("loopback: the address, the fingerprint and the URL", ["--listen", "127.0.0.1:0"], [/listening on 127\.0\.0\.1:\d+/, /certificate SHA-256 (?:[0-9A-F]{2}:){31}[0-9A-F]{2}/, /open https:\/\/localhost:\d+\//]),
        // Everyone signs in (DOC-25 §3.6.2 point 3): beyond loopback the warning is about the
        // generated certificate.
        server("another address: the self-signed certificate warning", ["--listen", "0.0.0.0:0"], [/WARNING: the certificate is self-signed: give --tls-cert and --tls-key/]),
      ],
    },
    {
      id: "session",
      text: "Loading the page through an allowed Host gives a session; an upgrade with another Origin or Host is rejected; a second browser tab gets its own session and cannot use the first one's connId.",
      checks: [
        cargo("the_page_signed_out_and_signed_in_with_its_headers"),
        cargo("the_upgrade_needs_the_host_the_origin_the_cookie_and_the_token"),
        cargo("a_handle_belongs_to_the_connection_that_opened_it"),
      ],
    },
    {
      id: "codegen",
      text: "mightyconsole-rpc-gen writes api.ts and api.manifest.json; the drift test fails when stale; app.info, app.events and term.* exist with the kinds and risks of 2.7; every procedure is Hidden.",
      checks: [cargo("committed_artifacts_match_the_router"), cargo("the_procedures_of_the_spec")],
    },
    {
      id: "tool-contract",
      text: "The tool contract works with a sample tool: handles released by disconnect and by the idle sweep (fake clock), StreamProgress sent, NotFound for a foreign or closed connId.",
      checks: [
        cargo("closing_the_websocket_releases_its_handles"),
        cargo("the_idle_sweep_releases_unused_handles_but_not_streaming_ones"),
        cargo("a_stream_follows_the_credits_and_reports_progress"),
        cargo("a_terminal_echoes_its_input_and_reports_its_exit"),
      ],
    },
    {
      id: "profiles",
      text: "Profiles: create, edit, delete in IndexedDB; export without and with secrets; import with Replace, Keep both, Skip; migration from version 0 with the backup kept; a newer version read-only; the in-memory fallback warns.",
      checks: [vitest("test/profiles.test.ts"), vitest("test/shell.test.tsx", "profiles through the shell")],
    },
    {
      id: "shell",
      text: "The shell matches TSK-64's: tool rail, connection list, tabs restored after a reload, command bar, status bar, palette with every action and binding, every row of 3.4, the states of 3.5, Settings and About; axe passes in light, dark, compact and comfortable. TSK-101 and TSK-105 (DOC-21 §3.7): URLs per place and back and forward per tab; the navigation row (Back's list, crumbs from the routes with siblings and overflow, the link and Copy link); links in the same tab, Mod+click or middle-click for another; a sheet with changes asks before leaving (useBlocker); the missing-profile page.",
      checks: [
        vitest("test/shell.test.tsx", "keyboard, palette, dialogs"),
        vitest("test/shell.test.tsx", "accessibility"),
        vitest("test/shell.test.tsx", "connections, tabs and live views"),
        browser("the shell in a browser, light and dark, with a live tab", async ({ page, origin, until, run, shot }) => {
          await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
          await page.navigate(`${origin}/`);
          // The walks run in English whatever the machine's language (DOC-26 §3.12).
          await until(`document.documentElement.lang === "en"`, "the page in English");
          // The navigation opens on its first tool (TSK-91); the foundation's checks use Echo.
          await until(`__mc.button("Echo")`, "the tool navigation");
          await run(`__mc.click(__mc.button("Echo"))`);
          await until(`__mc.has("No Echo connections added") || __mc.item("acceptance")`, "the connection list");
          await until(`__mc.has(${JSON.stringify(origin)})`, "app.info in the status bar");
          await shot("empty shell, light");
          if (!(await run<boolean>(`Boolean(__mc.item("acceptance"))`))) {
            await run(`__mc.click(__mc.button("Add connection"))`);
            await until(`__mc.field("Name")`, "the profile sheet");
            await shot("profile sheet");
            await run(`__mc.type(__mc.field("Name"), "acceptance")`);
            await run(`__mc.click(__mc.button("Save"))`);
            await until(`__mc.item("acceptance")`, "the saved profile");
          }
          await run(`__mc.dblclick(__mc.item("acceptance"))`);
          await until(`__mc.item("Ticks")`, "echo.connect and the resource tree");
          await run(`__mc.dblclick(__mc.item("Ticks"))`);
          await until(`__mc.button("Start")`, "the Ticks tab");
          await run(`__mc.click(__mc.button("Start"))`);
          await until(`__mc.has("tick 3")`, "ticks streamed with credits");
          await shot("live tab, light");
          await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
          await until(`document.documentElement.dataset.theme === "dark"`, "the dark theme");
          await shot("live tab, dark");
          await page.navigate(`${origin}/`);
          await until(`[...document.querySelectorAll("[role=tab]")].some((t) => t.getAttribute("title")?.startsWith("Ticks · acceptance"))`, "the tab restored after a reload");
          await shot("after a reload, dark");
          await page.send("Emulation.setEmulatedMedia", { features: [] });
        }),
        vitest("test/routing.test.tsx"),
        vitest("test/nav-row.test.tsx"),
        command("the Breadcrumb's overflow in packages/ui", ["pnpm", "--filter", "@byterygon/ui", "exec", "vitest", "run", "src/components/breadcrumb"]),
        command("browser-check: the row, Back's list, siblings, the fold, the blocker and the missing-profile page", ["node", "scripts/browser-check.ts"], {
          cwd: "apps/mightyconsole/ui",
          env: { MIGHTYCONSOLE_SERVER: "{server}", BYTERYGON_REQUIRE_BROWSER: "1", MIGHTYCONSOLE_FAILURE_SHOTS: "{evidence}/screenshots" },
        }),
      ],
    },
    {
      id: "i18n",
      text: "DOC-26 (TSK-171): the UI speaks English and Vietnamese. The language is the account's (app.preferences.set, Me.locale), else this browser's, else the browser's own; Settings → Language and the sign-in page's menu; the sign-in page, the account gate, the shell, Settings → Appearance and Echo with the messaging core converted, in Vietnamese with no English outside data and server messages; i18n:check keeps en and vi in step; the walks run in English.",
      checks: [
        cargo("preferences::a_built_in_account_keeps_its_language_and_only_en_vi_or_null_are_taken"),
        cargo("preferences::an_oidc_user_keeps_their_own_language_and_never_another_persons"),
        cargo("preferences::refused_while_the_password_must_change"),
        vitest("test/i18n.test.tsx"),
        vitest("test/i18n-check.test.ts"),
        vitest("test/i18n-echo.test.tsx"),
        vitest("test/i18n-detail.test.tsx"),
        vitest("test/i18n-shell.test.tsx"),
        vitest("test/i18n-ui.test.tsx"),
        browser(
          "the sign-in page, the shell, Settings → Language and Echo in Vietnamese",
          async ({ page, origin, until, run, shot, signedOutPage }) => {
            // The sign-in page: a browser context without the run's session.
            const signIn = await signedOutPage("vi");
            await signIn.page.navigate(`${origin}/`);
            await signIn.until(`document.documentElement.lang === "vi" && document.querySelector("h1")?.textContent === "Đăng nhập"`, "the sign-in page in Vietnamese");
            await signIn.shot("sign-in, vi");
            // The app, as a person whose browser speaks Vietnamese.
            await page.navigate(`${origin}/`);
            await until(`document.documentElement.lang === "vi"`, "the page in Vietnamese");
            await until(`__mc.button("Echo")`, "the tool navigation");
            await run(`__mc.click(__mc.button("Echo"))`);
            await until(`__mc.has("Chưa thêm kết nối Echo nào") || __mc.item("acceptance")`, "the connection list in Vietnamese");
            await shot("shell, vi");
            if (!(await run<boolean>(`Boolean(__mc.item("acceptance"))`))) {
              await run(`__mc.click(__mc.button("Thêm kết nối"))`);
              await until(`__mc.field("Name")`, "the profile sheet");
              await run(`__mc.type(__mc.field("Name"), "acceptance")`);
              await run(`__mc.click(__mc.button("Save"))`);
              await until(`__mc.item("acceptance")`, "the saved profile");
            }
            await run(`__mc.dblclick(__mc.item("acceptance"))`);
            await until(`__mc.item("Tick")`, "the resource tree in Vietnamese");
            await run(`__mc.dblclick(__mc.item("Tick"))`);
            await until(`__mc.button("Bắt đầu")`, "the Ticks tab in Vietnamese");
            await run(`__mc.click(__mc.button("Bắt đầu"))`);
            await until(`__mc.has("tick 3") && __mc.has("Trực tiếp")`, "ticks streamed, the badge in Vietnamese");
            await shot("Echo ticks, vi");
            // The shared components' own words (TSK-175): the Composer's headers and editor, and the
            // JSON view's toolbar in a record's detail.
            await run(`__mc.dblclick(__mc.item("Trình soạn"))`);
            await until(`document.querySelector("[data-slot=composer] [data-slot=code-editor]:not([data-loading])")`, "the Composer in Vietnamese");
            await shot("Echo composer, vi");
            await run(`__mc.click([...document.querySelectorAll("[data-slot=composer] button")].find((b) => b.textContent.trim() === "Gửi"))`);
            await until(`__mc.has("Đã ghi vào partition")`, "a record written");
            await run(`__mc.dblclick(__mc.item("Danh sách record"))`);
            const runRecords = `[...document.querySelectorAll("[data-slot=message-viewer-run]")].find((b) => b.getClientRects().length > 0)`;
            await until(runRecords, "the records tab in Vietnamese");
            await run(`__mc.click(${runRecords})`);
            const cell = `[...document.querySelectorAll("[data-slot=message-viewer] .bdg-body [role=gridcell]")].find((c) => c.getClientRects().length > 0)`;
            await until(cell, "the record in the grid");
            await run(`(() => { const c = ${cell}; for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) c.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true })); return true; })()`);
            await until(`document.querySelector("[data-slot=json-viewer-toolbar] [aria-label='Sao chép giá trị']")`, "the JSON view's toolbar in Vietnamese");
            await shot("record detail, the shared JSON view, vi");
            await run(`__mc.click(__mc.button("Cài đặt"))`);
            await until(`document.querySelector("[data-testid=settings-appearance] [role=combobox][aria-label='Ngôn ngữ']")?.textContent.includes("Tiếng Việt")`, "Settings → Language, Tiếng Việt chosen");
            await shot("Settings, Appearance, vi");
          },
          { locale: "vi" },
        ),
        manual("the same Vietnamese screens on Windows (Segoe UI Variable with Inter for the letters it lacks): no clipped marks, no mixed fonts in a word"),
      ],
    },
    {
      id: "browser-tabs",
      text: "TSK-194 batch 1 (DOC-21 §3.2.1, Open question 68): one flat tab strip, no groups and no preview tabs, each tab with its tool's mark; a click in the tree is a step in the tab one is in, whatever it showed, and Back returns; Ctrl or Cmd + click opens a new tab right of the focused one, never merged; a tab holding a draft asks before a step leaves it; the tabs document version 4 reads versions 1 to 3 without losing a tab; the tree follows the focused tab (its tool, its ancestors open, its node selected, focus left where it was), a tool picked by hand holding until the next tab focus.",
      checks: [
        vitest("test/browser-tabs.test.tsx"),
        vitest("test/tree-follows.test.tsx"),
        command("Tabs (keepVisible, TabsLabel) and Tree (selection details, scrollTo) in packages/ui", ["pnpm", "--filter", "@byterygon/ui", "exec", "vitest", "run", "src/components/tabs", "src/components/tree"]),
        browser("the flat strip, a tree click as a step, a new tab by Ctrl+click, and the tree following the tab", async ({ page, origin, until, run, shot }) => {
          const selected = (title: string) => `[...document.querySelectorAll("[role=tab][aria-selected=true]")].some((t) => t.textContent.includes(${JSON.stringify(title)}))`;
          const rowSelected = (label: string) => `[...document.querySelectorAll("[role=treeitem][aria-selected=true]")].some((r) => r.textContent.includes(${JSON.stringify(label)}))`;
          const navOn = (tool: string) => `document.querySelector("[data-nav-item][aria-current=page]")?.dataset.tool === ${JSON.stringify(tool)}`;
          const items = `[...document.querySelectorAll("[role=tablist][aria-label=Tabs] [data-slot=tabs-item]")]`;
          const tabTitled = (title: string) => `[...document.querySelectorAll("[role=tablist][aria-label=Tabs] [role=tab]")].find((t) => t.textContent.includes(${JSON.stringify(title)}))`;
          await page.navigate(`${origin}/`);
          await until(`__mc.button("Echo")`, "the tool navigation");
          await run(`__mc.click(__mc.button("Echo"))`);
          await until(`__mc.has("No Echo connections added") || __mc.item("acceptance")`, "the connection list");
          if (!(await run<boolean>(`Boolean(__mc.item("acceptance"))`))) {
            await run(`__mc.click(__mc.button("Add connection"))`);
            await until(`__mc.field("Name")`, "the profile sheet");
            await run(`__mc.type(__mc.field("Name"), "acceptance")`);
            await run(`__mc.click(__mc.button("Save"))`);
            await until(`__mc.item("acceptance")`, "the saved profile");
          }
          await run(`__mc.dblclick(__mc.item("acceptance"))`);
          await until(`__mc.item("Ping")`, "the Echo tree");
          // A click: Ping in the tab one is in (a new one when none is focused).
          await run(`__mc.click(__mc.item("Ping"))`);
          await until(`${selected("Ping")} && location.pathname.endsWith("/ping")`, "Ping");
          const count = await run<number>(`${items}.length`);
          // The next click is a step in the same tab: no preview, the strip keeps its count.
          await run(`__mc.click(__mc.item("Composer"))`);
          await until(`${selected("Composer")} && ${items}.length === ${String(count)} && !document.querySelector("[data-preview]")`, "Composer as a step in the same tab");
          // Ctrl+click: a new tab right of the focused one, behind it, never merged.
          await run(`__mc.item("Ping").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }))`);
          await until(`${items}.length === ${String(count + 1)} && ${selected("Composer")}`, "Ping in a new tab behind Composer");
          const flat = await run<boolean>(`${items}.every((i) => !String(i.dataset.value).startsWith("group:") && i.querySelector("[role=tab] svg"))`);
          if (!flat) throw new Error("a group item in the strip, or a tab without its tool's mark");
          await shot("the flat strip, Composer focused, Ping behind it");
          // Back in the Composer tab returns to Ping, its first step.
          await run(`__mc.click(document.querySelector("[role=tabpanel]:not([hidden]) button[aria-label=Back]"))`);
          await until(`${selected("Ping")} && location.pathname.endsWith("/ping")`, "Back in the tab to Ping");
          await run(`__mc.click(document.querySelector("[role=tabpanel]:not([hidden]) button[aria-label=Forward]"))`);
          await until(`${selected("Composer")}`, "Forward to Composer");
          // The next step loads another page: wait for the tabs to reach the workspace first, saved
          // as version 4 (200 ms after they settle; the reveal and the tree keep them changing a moment).
          const kept = await run<boolean>(`new Promise((resolve) => {
            const start = Date.now();
            const read = () => {
              const open = indexedDB.open("mightyconsole");
              open.onerror = () => resolve(false);
              open.onsuccess = () => {
                const db = open.result;
                const get = db.transaction("workspace").objectStore("workspace").get((() => { const k = Object.keys(sessionStorage).find((x) => x.startsWith("mightyconsole:@") && x.endsWith(":window")); return k ? k.slice("mightyconsole:".length, -"window".length) + "tabs:" + sessionStorage.getItem(k) : ""; })());
                get.onsuccess = () => {
                  db.close();
                  const doc = get.result ?? {};
                  const tabs = doc.tabs ?? [];
                  if (doc.version === 4 && doc.groups === undefined && tabs.some((t) => t.kind === "echo.compose")) resolve(true);
                  else if (Date.now() - start > 15000) resolve(false);
                  else setTimeout(read, 200);
                };
                get.onerror = () => { db.close(); resolve(false); };
              };
            };
            read();
          })`);
          if (!kept) throw new Error("the Composer tab did not reach the workspace as version 4 within 15 s");
          // A second tool's tab through its URL: the tree on that tool. The profile is "lab" with the
          // defaults, the one the LangGraph checklist adds and connects later in this browser:
          // another name would leave it a list with neither "lab" nor the empty state.
          await page.navigate(`${origin}/langgraph/lab/threads`);
          await until(`__mc.has("This link needs a LangGraph profile named lab") || ${selected("Threads")}`, "the LangGraph link");
          if (await run<boolean>(`Boolean(__mc.button("Create profile lab"))`)) {
            await run(`__mc.click(__mc.button("Create profile lab"))`);
            await until(`__mc.button("Save")`, "the LangGraph profile sheet");
            await run(`__mc.click(__mc.button("Save"))`);
          }
          await until(`${selected("Threads")} && ${navOn("langgraph")}`, "the LangGraph tab and its tool in the navigation");
          await shot("a LangGraph tab, the tree on LangGraph");
          await run(`__mc.click(${tabTitled("Composer")})`);
          await until(`${navOn("echo")} && ${rowSelected("Composer")}`, "the Composer tab: Echo's tree with Composer selected");
          await shot("the tree back on Echo");
        }),
      ],
    },
    {
      id: "open-in-new-tab",
      text: "TSK-194 batch 2 (DOC-21 §3.2.1, Open question 68 (e), (f), (l), (m)): a place opens the same way from the tree, a link in a page, a breadcrumb, the palette: a click is a step here, Ctrl or Cmd + click, the middle button, Ctrl or Cmd + Enter and the row's Open in new tab button a new tab behind (with Shift in front), never merged; a link to a place is a real <a href> with a menu (Open, Open in new tab, Copy link) while the rest of the page keeps the browser's menu; a tree node's menu starts with the same items; a new browser tab waits for the tab sets per window (batch 4).",
      checks: [
        vitest("test/open-intent.test.ts"),
        vitest("test/place-link.test.tsx"),
        vitest("test/browser-tabs.test.tsx", "opening a place the same way everywhere"),
        command("Tree (keys held, a node's row action) and CommandPalette (keys held, footer) in packages/ui", ["pnpm", "--filter", "@byterygon/ui", "exec", "vitest", "run", "src/components/tree", "src/components/command-palette"]),
        browser("a node's Open in new tab button and Ctrl+Enter in the palette open a tab behind", async ({ page, origin, until, run, shot }) => {
          const selected = (title: string) => `[...document.querySelectorAll("[role=tab][aria-selected=true]")].some((t) => t.textContent.includes(${JSON.stringify(title)}))`;
          const items = `[...document.querySelectorAll("[role=tablist][aria-label=Tabs] [data-slot=tabs-item]")]`;
          await page.navigate(`${origin}/`);
          await until(`__mc.button("Echo")`, "the tool navigation");
          await run(`__mc.click(__mc.button("Echo"))`);
          await until(`__mc.has("No Echo connections added") || __mc.item("acceptance")`, "the connection list");
          if (!(await run<boolean>(`Boolean(__mc.item("acceptance"))`))) {
            await run(`__mc.click(__mc.button("Add connection"))`);
            await until(`__mc.field("Name")`, "the profile sheet");
            await run(`__mc.type(__mc.field("Name"), "acceptance")`);
            await run(`__mc.click(__mc.button("Save"))`);
            await until(`__mc.item("acceptance")`, "the saved profile");
          }
          if (!(await run<boolean>(`Boolean(__mc.item("Ping"))`))) await run(`__mc.dblclick(__mc.item("acceptance"))`);
          await until(`__mc.item("Ping")`, "the Echo tree");
          await run(`__mc.click(__mc.item("Composer"))`);
          await until(selected("Composer"), "Composer");
          const count = await run<number>(`${items}.length`);
          // The row's button: for the pointer (tabIndex -1), a tab behind; the node stays unselected.
          const button = `__mc.item("Ping").querySelector('[aria-label="Open Ping in new tab"]')`;
          if ((await run<string | null>(`${button}?.getAttribute("tabindex") ?? null`)) !== "-1") throw new Error("Ping's Open in new tab button is missing or reachable by Tab");
          await run(`__mc.click(${button})`);
          await until(`${items}.length === ${String(count + 1)} && ${selected("Composer")}`, "Ping in a new tab behind Composer");
          await shot("Ping opened behind by the tree node's button");
          // The palette: Ctrl+Enter on an entry, a tab behind; the footer shows the keys.
          await run(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: navigator.platform.indexOf("Mac") < 0, metaKey: navigator.platform.indexOf("Mac") >= 0, bubbles: true, cancelable: true }))`);
          await until(`document.querySelector("[data-slot=command-palette-input]") && document.querySelector("[data-slot=command-palette-footer]")?.textContent.includes("Open in new tab")`, "the palette and its footer");
          await run(`__mc.type(document.querySelector("[data-slot=command-palette-input]"), "Ping acceptance")`);
          await until(`document.querySelector('[role="option"][data-highlighted]')?.textContent.trim().startsWith("Ping")`, "Ping highlighted");
          await run(`document.querySelector("[data-slot=command-palette-input]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true }))`);
          await until(`!document.querySelector("[data-slot=command-palette-input]") && ${items}.length === ${String(count + 2)} && ${selected("Composer")}`, "Ping in another tab behind, never merged");
          await shot("two Ping tabs behind Composer");
        }),
      ],
    },
    {
      id: "tab-menu",
      text: "TSK-194 batch 3 (DOC-21 §3.2.1, Open question 68 (n), (o), (t), (y)): a tab's menu offers Duplicate (a copy with its history right of it, focused; navigating on in it leaves the original), Pin (first, the mark only, no close button), Reload, Copy link, Close, Close others, Close tabs to the right, Close tabs of its connection (pinned tabs stay) and Reopen closed tab (where it was); the + button, Alt+Shift+N and the palette open the New tab page, where a pick is a step and Back returns; the palette lists the open tabs in their own group; a breadcrumb level above is a link with the place menu.",
      checks: [
        vitest("test/browser-tabs.test.tsx", "the tab menu"),
        vitest("test/browser-tabs.test.tsx", "button and the New tab page"),
        vitest("test/nav-row.test.tsx", "crumbs, the link, Copy link"),
        browser("Duplicate and navigate on, Pin, Reload and the New tab page in Chrome", async ({ page, origin, until, run, shot }) => {
          // Walks share one browser: earlier items left tabs of the same titles, so every step names
          // a tab by its strip value (its id), never by its title.
          const items = `[...document.querySelectorAll("[role=tablist][aria-label=Tabs] [data-slot=tabs-item]")]`;
          const itemOf = (value: string) => `${items}.find((i) => i.dataset.value === ${JSON.stringify(value)})`;
          // In parentheses: `??` next to `===` or `&&` without them is a syntax error, and a wait on one never ends.
          const selectedValue = `(document.querySelector("[role=tablist][aria-label=Tabs] [role=tab][aria-selected=true]")?.closest("[data-slot=tabs-item]")?.dataset.value ?? "")`;
          const titleIn = (value: string) => `(${itemOf(value)}?.textContent ?? "")`;
          const values = () => run<string[]>(`${items}.map((i) => i.dataset.value)`);
          // The tab that is in the strip now and was not in `before`, once it is the focused one.
          const newFocused = (before: string[]) => `(() => { const v = ${selectedValue}; return v && !${JSON.stringify(before)}.includes(v) ? v : ""; })()`;
          const menuItem = (label: string) => `[...document.querySelectorAll("[role=menu] [role=menuitem]")].find((m) => m.textContent.trim().startsWith(${JSON.stringify(label)}))`;
          const menuOn = async (value: string) => {
            // The last menu has gone: one still closing would answer the wait below, and a click on its items does nothing.
            await until(`!document.querySelector("[role=menu]")`, "the last menu closed");
            await run(`${itemOf(value)}.querySelector("[role=tab]").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))`);
            await until(menuItem("Duplicate"), "the tab's menu");
          };
          // The Composer's template name: the screen's own state, not its draft (a Reload asks nothing), and empty once it mounts again.
          const templateField = `document.querySelector('[role=tabpanel]:not([hidden]) input[aria-label="Template name"]')`;
          await page.navigate(`${origin}/`);
          await until(`__mc.button("Echo")`, "the tool navigation");
          await run(`__mc.click(__mc.button("Echo"))`);
          await until(`__mc.has("No Echo connections added") || __mc.item("acceptance")`, "the connection list");
          if (!(await run<boolean>(`Boolean(__mc.item("acceptance"))`))) {
            await run(`__mc.click(__mc.button("Add connection"))`);
            await until(`__mc.field("Name")`, "the profile sheet");
            await run(`__mc.type(__mc.field("Name"), "acceptance")`);
            await run(`__mc.click(__mc.button("Save"))`);
            await until(`__mc.item("acceptance")`, "the saved profile");
          }
          if (!(await run<boolean>(`Boolean(__mc.item("Ping"))`))) await run(`__mc.dblclick(__mc.item("acceptance"))`);
          await until(`__mc.item("Ping")`, "the Echo tree");
          // A Ping tab of its own, in front: the original.
          const before = await values();
          await run(`__mc.open("Ping")`);
          await until(`${newFocused(before)} && location.pathname.endsWith("/ping")`, "Ping in a new tab, focused");
          const original = await run<string>(selectedValue);
          // Duplicate: a copy right of it, focused; a step in the copy leaves the original on Ping.
          await menuOn(original);
          const withOriginal = await values();
          await run(`__mc.click(${menuItem("Duplicate")})`);
          await until(newFocused(withOriginal), "the copy, focused");
          const copy = await run<string>(selectedValue);
          const at = await run<number>(`${items}.findIndex((i) => i.dataset.value === ${JSON.stringify(copy)}) - ${items}.findIndex((i) => i.dataset.value === ${JSON.stringify(original)})`);
          if (at !== 1) throw new Error(`the copy is not right of the original (${String(at)})`);
          await run(`__mc.click(__mc.item("Composer"))`);
          await until(`${titleIn(copy)}.includes("Composer") && ${titleIn(original)}.includes("Ping")`, "the copy stepped on to Composer, the original still on Ping");
          await shot("a duplicate stepped on to Composer, the original on Ping");
          // Pin the copy: first, the mark only, no close button; then unpin it.
          await menuOn(copy);
          await run(`__mc.click(${menuItem("Pin")})`);
          await until(`${items}[0]?.dataset.value === ${JSON.stringify(copy)} && ${itemOf(copy)}.querySelector("[data-pinned]") && !${itemOf(copy)}.querySelector("[data-slot=tabs-close]")`, "the copy pinned first, with no close button");
          await menuOn(copy);
          await run(`__mc.click(${menuItem("Unpin")})`);
          await until(`!${itemOf(copy)}.querySelector("[data-pinned]")`, "the copy unpinned");
          // Reload the copy: its screen mounted again at its place, so what was typed in it is gone.
          await until(templateField, "the Composer's template name");
          await run(`(window.__mcBeforeReload = ${templateField}, __mc.type(window.__mcBeforeReload, "before reload"), true)`);
          await menuOn(copy);
          await run(`__mc.click(${menuItem("Reload")})`);
          try {
            await until(`${selectedValue} === ${JSON.stringify(copy)} && location.pathname.endsWith("/compose") && ${templateField}?.value === "" && !window.__mcBeforeReload.isConnected`, "the copy's Composer mounted again at its place");
          } catch (error) {
            // What the page holds, so a failure says why (the lab is the only place this runs).
            const state = await run<string>(`JSON.stringify({ selected: ${selectedValue}, copy: ${JSON.stringify(copy)}, value: ${templateField}?.value ?? null, oldConnected: window.__mcBeforeReload?.isConnected ?? null, dialog: document.querySelector("[role=alertdialog]")?.textContent ?? null, menu: document.querySelector("[role=menu]")?.textContent ?? null })`).catch(() => "unknown");
            throw new Error(`${error instanceof Error ? error.message : String(error)}; state: ${state}`);
          }
          // The + button: the New tab page at the end; a pick is a step, Back returns.
          await run(`__mc.click(document.querySelector('[aria-label="New tab"]:not([role=tab])'))`);
          await until(`document.querySelector("[role=tabpanel]:not([hidden]) [data-testid=new-tab]")`, "the New tab page");
          const fresh = await run<string>(selectedValue);
          if ((await run<string>(`${items}.at(-1)?.dataset.value ?? ""`)) !== fresh) throw new Error("the New tab page is not at the end of the strip");
          await shot("the New tab page");
          await run(`__mc.click([...document.querySelectorAll("[role=tabpanel]:not([hidden]) [data-testid=new-tab] a[data-place]")].find((a) => a.textContent.trim().startsWith("Ping")))`);
          await until(`${selectedValue} === ${JSON.stringify(fresh)} && ${titleIn(fresh)}.includes("Ping")`, "Ping picked as a step in the New tab");
          await run(`__mc.click(document.querySelector("[role=tabpanel]:not([hidden]) button[aria-label=Back]"))`);
          await until(`document.querySelector("[role=tabpanel]:not([hidden]) [data-testid=new-tab]")`, "Back to the New tab page");
          await run(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "W", code: "KeyW", altKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
          await until(`!${itemOf(fresh)}`, "the New tab page closed");
        }),
        manual("Alt+Shift+N reaches the app in Chrome, Edge and Firefox on Windows, macOS and Linux (no browser takes the key first; Open question 68 (t)); a headless browser cannot tell"),
      ],
    },
    {
      id: "window-sets",
      text: "TSK-194 batch 4 (DOC-21 §3.2.1, Open question 68 (h) to (k), (u) to (w)): each browser window keeps its own tab set; a reload keeps it; the browser's Duplicate tab gets a fresh id with a copy; a window opened at a place's URL starts with that one tab; a new window at / restores the newest set no window holds (never one another window took); sets unused 30 days go; the tree stays shared, merged per profile; Shift+click, Open in new browser tab and the tab menu open a new window; the New tab page lists the windows closed earlier with Restore here and Forget.",
      checks: [
        vitest("test/window-sets.test.ts"),
        vitest("test/window-tree.test.tsx"),
        vitest("test/browser-tabs.test.tsx", "windows closed earlier"),
        vitest("test/open-intent.test.ts"),
        // The window sets in more pages of one browser: browser-check step 3d+, run by csp-offline above and CI's Mightyconsole in Chrome.
        manual("two real windows in Chrome, Edge and Firefox: a reload, the browser's own Duplicate tab, Shift+click on a link and Open in new browser tab (one tab), a closed window restored at / and from the New tab page"),
      ],
    },
    {
      id: "server-lost",
      text: "Losing the server shows the overlay, and after it returns the UI reconnects and calls connect again for connected profiles.",
      checks: [vitest("test/shell.test.tsx", "losing the server shows the overlay"), vitest("test/units.test.ts", "supervisor")],
    },
    {
      id: "csp-offline",
      text: "The UI is served with the CSP of 2.3; the server and the UI smoke make no outbound connection (CI network namespace).",
      checks: [
        cargo("the_ui_directory_is_served_with_the_session_in_its_page"),
        command("browser-check: CSP, session and no request outside the server", ["node", "scripts/browser-check.ts"], {
          cwd: "apps/mightyconsole/ui",
          env: { MIGHTYCONSOLE_SERVER: "{server}", BYTERYGON_REQUIRE_BROWSER: "1", MIGHTYCONSOLE_FAILURE_SHOTS: "{evidence}/screenshots" },
        }),
        manual("the same check with no network at all: the CI step \"Mightyconsole in Chrome (network disconnected)\" of the PR"),
      ],
    },
    {
      id: "lab",
      text: "lab up starts every service healthy and seeded with one command; images pinned by digest; every port on 127.0.0.1; generated credentials only, nothing secret committed; the LangGraph check result in section 14.",
      lab: true,
      checks: [
        command("lab check (every service up and seeded)", ["node", "apps/mightyconsole/lab/lab.mts", "check", ...LAB_ALL]),
        command("lab images check", ["node", "apps/mightyconsole/lab/lab.mts", "images", "check"]),
        vitest("test/lab.test.ts"),
      ],
    },
    {
      id: "ci",
      text: "CI builds and tests it all; green.",
      checks: [manual("the CI run of the task's last PR is green (link it)")],
    },
  ],
} satisfies Checklist;
