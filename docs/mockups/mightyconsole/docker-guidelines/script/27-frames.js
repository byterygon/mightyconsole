  // ---------- Frames ----------
  const P_ = (s) => `<p>${s}</p>`;
  const SCREENS = [];
  const add = (part, id, title, html, ...notes) => SCREENS.push({ part, id, title, html, notes: notes.map(([h, b]) => [h, P_(b)]) });
  const NARROW = [1280, 720], WIDE = [1920, 1080];
  const PAT = {
    list: ["Pattern", "List page (§3), Table (§4.3), filters on one row, states (§4.10). No column has a sort arrow until a person sorts: the list starts in its own order."],
    detail: ["Pattern", "Detail page (§4.4): header, fact lists of at most 8 facts, then the parts one below the other: an image has four (Used by, Tags, what its containers run by default, Labels), a volume and a network up to three. It stops at 1000 px (§2.4). One scrolling page and no tabs: decision 10. The Live badge is the lists\u2019 own: the page reads again on Docker\u2019s events."],
    long: ["Long names", "One line in each cell. The cut text is whole in a tooltip, on hover and on focus. The state and the badge keep their place and the name gives way."],
    fail: ["Failing", "ErrorState (§4.10): what could not be read, what to check, the server's message behind Details (open here), Retry. There is no bar and no count, because nothing was read. The advice \"Check that Docker is running\" is for a host that did not answer at all. Today's ErrorState cannot show this yet: build note 11."],
    stale: ["Failing", "The last rows stay. The alert says from when they are and offers Retry. The Live badge goes."],
    gone: ["Gone", "The state TSK-370 made for a container, with the way back to the list."],
  };
  const page = (sel, title, html, o) => () => dk(sel, typeof title === "function" ? title() : title, html(), typeof o === "function" ? o() : o);
  const T = (k) => () => t(k);
  const MANY = { host: "ci-runner", many: true };

  // Containers
  add("containers", "c-list", "Containers · Typical", page("containers", T("Containers"), () => containersPage()), PAT.list,
    ["Columns", "Name, Image, State, Ports, Created: five, with the tick box beside them. State holds the state with its exit code, then health, then for how long. The duration is never cut at 1280 px. A long image gives up its registry and path first, then its name, and keeps its tag. Docker's own sentence is its tooltip. Decision 1."],
    ["Kept", "Groups by Compose project, the project's tick box and ⋯, the chips, the filter, the sort. The stack icon tells a project from a container."]);
  add("containers", "c-selected", "Containers · Rows selected", page("containers", T("Containers"), () => containersPage({ picked: ["shop-api-1", "shop-api-2", "nightly-backup"] })),
    ["Pattern", "Bulk actions stand in the page's header once rows are selected (§4.3). The filter bar does not change and stays one row. Decision 2."], ["Selection", "A dash in a tick box: some of the rows below it are selected. Remove… opens today's dialog. A chip or a filter that hides a selected row also takes it out of the selection."]);
  add("containers", "c-states", "Containers · Every state", page("containers", T("Containers"), () => containersPage({ states: true, host: "ledger-host" }), { states: true, host: "ledger-host" }), ["States", "Running with a check that is starting, healthy, unhealthy, and with no check. Paused, restarting, created, dead, removing, exited with a code and with 0. In red: unhealthy, dead, and an exit code other than 0. Dead, created and removing have no time, because Docker's sentence has none."], ["Order", "Group by project is off here. The list's own order: running, then restarting and paused, then the rest, each by name."]);
  add("containers", "c-project", "A Compose project's Containers · Rows selected", page("shop", "shop", () => projectContainers()), ["Pattern", "The same table and the same bulk actions, left of the Compose menu. Start is off: both selected containers run. Compose Down, Clean up and Up keep their dialogs and steps as they are."]);
  add("containers", "c-partly", "Containers · An action failed for one container", page("containers", T("Containers"), () => containersPage({ picked: ["shop-db-1"], partly: true })), ["Failing", "As TSK-370 made it: the failure is named in place with Docker's words, and the container that failed stays selected. The alert has its dismiss button. Start is off, because the container runs."]);
  add("containers", "c-empty", "Containers · First use", page("containers", T("Containers"), () => containersPage({ none: true }), { none: true }), ["Empty", "EmptyState (§4.10), centered. The tool cannot create a container, so there is no button."]);
  add("containers", "c-nomatch", "Containers · Nothing matches the filter", page("containers", T("Containers"), () => containersPage({ noMatch: true })), ["Empty", "It repeats the filter and offers Clear filters. The filter bar stays."]);
  add("containers", "c-long", "Containers · Long names", page("containers", T("Containers"), () => containersPage({ long: true }), { long: true }), PAT.long);
  add("containers", "c-fail", "Containers · The first read failed", page("containers", T("Containers"), () => containersPage({ fail: true }), { fail: true }), PAT.fail);
  add("containers", "c-stale", "Containers · A refresh failed", page("containers", T("Containers"), () => containersPage({ stale: true })), PAT.stale);
  add("containers", "c-many", "Containers · 2,418 rows", page("containers", T("Containers"), () => manyContainers(), MANY), ["Long list", "Only the rows in view are drawn (<code>TableVirtualBody</code>) above 200 rows. There are no pages: the scrollbar, the counts and the filter find a row. The frame is scrolled into the containers of no project. Decision 7."]);
  add("containers", "c-many-selected", "Containers · Select all with a filter", page("containers", T("Containers"), () => manyContainers({ q: "test" }), MANY),
    ["Select all", "It selects every row that matches the filter, also those out of view. A filter or a chip that hides a row drops it from the selection, so no action reaches a row a person cannot see, and a narrower filter brings the count under the limit. Rows in a folded group count as selected."], ["The limit", "The server takes 200 containers in one action. Above that the actions are off and the line above the table says why and what to do."], ["Footer", "It counts the matches while a filter is on."]);
  add("containers", "c-remove", "Containers · Remove many", page("containers", T("Containers"), () => manyContainers(), () => ({ ...MANY, overlay: removeMany() })), ["Dialog", "Today's Remove dialog and its options. The names scroll in their own box, so the buttons stay in view."]);

  // Images
  add("images", "i-list", "Images · Typical", page("images", T("Images"), () => imagesPage()), PAT.list, ["The name opens", "Repository is a link to the image's page. ⋯ keeps Inspect, the copies and Remove…. Hover shows Open in new tab beside the name, as on a container. Decision 3."], ["Count", "The header and the tree count images, dangling ones too: 8 with a tag and 1 dangling make 9. The rows count tags: postgres is one image with two."]);
  add("images", "i-empty", "Images · First use", page("images", T("Images"), () => imagesPage({ none: true }), { none: true }), ["Empty", "EmptyState, centered."]);
  add("images", "i-nomatch", "Images · Nothing matches the filter", page("images", T("Images"), () => imagesPage({ noMatch: true })), ["Empty", "Clear filters also clears the two tick boxes."]);
  add("images", "i-long", "Images · Long names", page("images", T("Images"), () => imagesPage({ long: true }), { long: true }), PAT.long);
  add("images", "i-fail", "Images · The first read failed", page("images", T("Images"), () => imagesPage({ fail: true }), { fail: true }), ["Failing", "Here Docker's host answered and refused. The advice names the account, not Docker. The server's message under Details has the command that fixes it."]);
  add("images", "i-stale", "Images · A refresh failed", page("images", T("Images"), () => imagesPage({ stale: true })), PAT.stale);
  add("images", "i-many", "Images · 1,248 rows", page("images", T("Images"), () => imagesPage({ many: true }), MANY), ["Long list", "As Containers. These lists have no tick boxes today and get none."]);
  add("images", "i-one", "Image · Typical", page("images", "postgres:17.2", () => imagePage()), PAT.detail, ["Used by", "Each container is a link to its page. The rows come from the list the tab already reads."], ["Defaults", "From inspect. Environment variables stay in Inspect, where a value is shown only when asked for."]);
  add("images", "i-one-menu", "Image · Its menu", page("images", "postgres:17.2", () => imagePage({ menu: imageMenu() })), ["Menu", "The row's menu with the same reason under Remove…, danger last."]);
  add("images", "i-inspect", "Image · Inspect", page("images", "postgres:17.2", () => imagePage(), () => ({ overlay: inspectSheet("image", "postgres:17.2") })), ["Inspect", "Today's sheet, from the header here and from ⋯ in the list."]);
  add("images", "i-one-empty", "Image · Unused", page("images", "ghcr.io/acme/shop-api:2.4.0", () => imagePage({ none: true })), ["Empty", "No container: one inline EmptyState. A digest Docker does not have is a dash."]);
  add("images", "i-one-untagged", "Image · No tag", page("images", "5d0a7be81f46", () => imagePage({ untagged: true })), ["Identity", "An image without a name has its short ID as title, in the tab too, and its address holds the whole ID. A container whose tag has moved to a newer image opens this page, because it is the image it runs."], ["Menu", "No Copy docker pull name: there is none."]);
  add("images", "i-one-long", "Image · Long names", page("images", LONG_REPO, () => imagePage({ long: true }), { long: true }), ["Long names", "A value longer than its column is cut and has Copy where it is worth copying (§4.4)."]);
  add("images", "i-one-many", "Image · 30 containers use it", page("images", "postgres:17.2", () => imagePage({ many: true }), MANY), ["Long list", "Used by is part of the page and scrolls with it. Above 200 rows it is drawn as the lists are."]);
  add("images", "i-one-fail", "Image · The first read failed", page("images", "postgres:17.2", () => imagePage({ fail: true }), { fail: true }), PAT.fail);
  add("images", "i-one-stale", "Image · A refresh failed", page("images", "postgres:17.2", () => imagePage({ stale: true })), PAT.stale);
  add("images", "i-one-gone", "Image · Gone", page("images", "postgres:17.2", () => goneP("postgres:17.2", t("Back to Images"))), PAT.gone);

  // Volumes
  add("volumes", "v-list", "Volumes · Typical", page("volumes", T("Volumes"), () => volumesPage()), PAT.list);
  add("volumes", "v-empty", "Volumes · First use", page("volumes", T("Volumes"), () => volumesPage({ none: true }), { none: true }), ["Empty", "EmptyState, centered."]);
  add("volumes", "v-nomatch", "Volumes · Nothing matches the filter", page("volumes", T("Volumes"), () => volumesPage({ noMatch: true })), ["Empty", "The same as the other lists."]);
  add("volumes", "v-long", "Volumes · Long names", page("volumes", T("Volumes"), () => volumesPage({ long: true }), { long: true }), PAT.long, ["Anonymous", "Docker names an anonymous volume with 64 characters. It is cut as any other name."]);
  add("volumes", "v-fail", "Volumes · The first read failed", page("volumes", T("Volumes"), () => volumesPage({ fail: true }), { fail: true }), PAT.fail);
  add("volumes", "v-stale", "Volumes · A refresh failed", page("volumes", T("Volumes"), () => volumesPage({ stale: true })), PAT.stale);
  add("volumes", "v-nosize", "Volumes · Docker could not measure them", page("volumes", T("Volumes"), () => volumesPage({ sizes: true })), ["Failing in part", "The rows are right and only the sizes are missing: dashes, and the footer says why, as today."]);
  add("volumes", "v-many", "Volumes · 1,630 rows", page("volumes", T("Volumes"), () => volumesPage({ many: true }), MANY), ["Long list", "As Containers."]);
  add("volumes", "v-one", "Volume · Typical", page("volumes", "shop_pgdata", () => volumePage()), PAT.detail, ["Project", "Read from the Compose label. It opens the project's tab."], ["Driver options", "This volume has none, so there is no such section."]);
  add("volumes", "v-one-empty", "Volume · Unused and anonymous", page("volumes", "4be1f0c2d97a…", () => volumePage({ none: true })), ["Empty", "No container and no project."]);
  add("volumes", "v-one-long", "Volume · Long names and driver options", page("volumes", `${LONG_PROJECT}_reporting_archive`, () => volumePage({ long: true }), { long: true }), ["Driver options", "A section only when the volume has some. Their names, and every value hidden, as a container's Environment. A value that Docker did not measure, here the size, is a dash."]);
  add("volumes", "v-one-secret", "Volume · Driver options with a password", page("volumes", "shop_reports", () => volumePage({ secret: true })), ["Hidden", "A password can stand in any option, in <code>o</code> as well as in <code>device</code>, so every value is hidden until its eye is pressed. No list of suspicious names decides. While hidden, the value is nowhere in the page: no tooltip, title or label."], ["Shown", "One value is shown here and wraps. The others stay hidden. All hide again for another volume and in a reopened tab."], ["Copy", "It copies without showing, and its toast says only what was copied: \"Copied the value of o\"."]);
  add("volumes", "v-one-fail", "Volume · The first read failed", page("volumes", "shop_pgdata", () => volumePage({ fail: true }), { fail: true }), PAT.fail);
  add("volumes", "v-one-stale", "Volume · A refresh failed", page("volumes", "shop_pgdata", () => volumePage({ stale: true })), PAT.stale);
  add("volumes", "v-one-gone", "Volume · Gone", page("volumes", "shop_pgdata", () => goneP("shop_pgdata", t("Back to Volumes"))), PAT.gone);

  // Networks
  add("networks", "n-list", "Networks · Typical", page("networks", T("Networks"), () => networksPage()), PAT.list, ["Subnets", "One line: the first subnet without its gateway, then \"+2 more\", whose tooltip has every subnet with its gateway. Decision 4."]);
  add("networks", "n-more", "Networks · The other subnets", page("networks", T("Networks"), () => networksPage({ tip: true })), ["Keyboard", "\"+2 more\" takes the focus, and the tooltip opens on focus as well as on hover. The network's page has the same subnets in a table, so the tooltip is never the only place."]);
  add("networks", "n-empty", "Networks · First use", page("networks", T("Networks"), () => networksPage({ none: true }), { none: true }), ["Empty", "Docker always has its three predefined networks, so this list is never empty."]);
  add("networks", "n-nomatch", "Networks · Nothing matches the filter", page("networks", T("Networks"), () => networksPage({ noMatch: true })), ["Empty", "The same as the other lists."]);
  add("networks", "n-long", "Networks · Long names", page("networks", T("Networks"), () => networksPage({ long: true }), { long: true }), PAT.long);
  add("networks", "n-fail", "Networks · The first read failed", page("networks", T("Networks"), () => networksPage({ fail: true }), { fail: true }), PAT.fail);
  add("networks", "n-stale", "Networks · A refresh failed", page("networks", T("Networks"), () => networksPage({ stale: true })), PAT.stale);
  add("networks", "n-many", "Networks · 512 rows", page("networks", T("Networks"), () => networksPage({ many: true }), MANY), ["Long list", "As Containers."]);
  add("networks", "n-one", "Network · Typical", page("networks", "shop_default", () => networkPage()), PAT.detail, ["Addresses", "From inspect, which holds them for running containers only. A stopped or restarting container has a dash."]);
  add("networks", "n-one-empty", "Network · Unused", page("networks", "backup_private", () => networkPage({ none: true })), ["Empty", "No container is attached."]);
  add("networks", "n-one-long", "Network · Long names", page("networks", `${LONG_PROJECT}_reporting_private`, () => networkPage({ long: true }), { long: true }), PAT.long);
  add("networks", "n-one-fail", "Network · The first read failed", page("networks", "shop_default", () => networkPage({ fail: true }), { fail: true }), PAT.fail);
  add("networks", "n-one-stale", "Network · A refresh failed", page("networks", "shop_default", () => networkPage({ stale: true })), PAT.stale);
  add("networks", "n-one-gone", "Network · Gone", page("networks", "shop_default", () => goneP("shop_default", t("Back to Networks"))), PAT.gone);

  // Host
  const HT = T("Host");
  add("host", "h-over", "Host · Overview", page("host", HT, () => hostPage()), ["Pattern", "Dashboard cards (§4.11) over a detail page (§4.4). Four cards, two of them links. Then the parts as tabs. Decision 5."], ["Facts", "The name is the title and nothing else. The other facts stand in three named groups of at most 6."]);
  add("host", "h-plain", "Host · The connection is not encrypted", page("host", HT, () => hostPage("Overview", { host: "lab-box" }), { host: "lab-box" }), ["Security warning", "The same words, colour and badge as today, first under the header, across the page's whole width. It has no Dismiss. The tabs are below it, so it is in view on every tab."]);
  add("host", "h-plain-events", "Host · Not encrypted, on Events", page("host", HT, () => hostPage("Events", { host: "lab-box" }), { host: "lab-box" }), ["Security warning", "It does not leave with the tab."]);
  add("host", "h-disk", "Host · Disk usage", page("host", HT, () => hostPage("Disk usage")), ["Pattern", "Table (§4.3), five columns. The bar compares the kinds with each other in chart colour 1, as the bars of the approved NATS Info. The numbers stand beside it."], ["When", "Read only when this tab opens: Docker measures every volume for it."]);
  add("host", "h-disk-wait", "Host · Disk usage is being read", page("host", HT, () => hostPage("Disk usage", { wait: true })), ["Loading", "Skeleton rows, and one line that says why it takes time."]);
  add("host", "h-disk-fail", "Host · Disk usage failed", page("host", HT, () => hostPage("Disk usage", { diskFail: true })), ["Failing", "Only this part fails. The cards and the other tabs keep working. Docker answers, only not in time, so the advice is to try again."]);
  add("host", "h-events", "Host · Events", page("host", HT, () => hostPage("Events")), ["Pattern", "Feed (§4.5): newest first, the last 200 since the tab opened, as today. It has the whole width now."], ["Live", "The badge that stood beside the title Events stands at the end of the tab row while this tab is open. It goes when the stream stops, and the line \"Trying again…\" comes."]);
  add("host", "h-events-empty", "Host · No events yet", page("host", HT, () => hostPage("Events", { quiet: true })), ["Empty", "Docker does not send older events, so the text says since when. The badge says that it listens."]);
  add("host", "h-empty", "Host · First use, nothing on it", page("host", HT, () => hostPage("Disk usage", { fresh: true }), { none: true }), ["Empty", "Zeros are true here and stay."]);
  add("host", "h-long", "Host · Long names and engine warnings", page("host", HT, () => hostPage("Overview", { long: true, warn: true }), () => ({ host: LONG_HOST, long: true })), PAT.long, ["Engine warnings", "First on Overview, in Docker's words."]);
  add("host", "h-fail", "Host · The first read failed", page("host", HT, () => hostPage("Overview", { fail: true }), { fail: true }), PAT.fail);
  add("host", "h-stale", "Host · A refresh failed", page("host", HT, () => hostPage("Overview", { stale: true })), PAT.stale);

  // Container Overview
  const CP = (id, name, title, o, d, ...n) => add("overview", id, title, page(name, name, () => containerPage(o), d), ...n);
  CP("o-list", "shop-api-1", "Container Overview · Typical", {}, {}, ["Pattern", "Detail page (§4.4): header, tabs, at most 8 facts, named groups, an aside for health and events."], ["Health", "The badge beside the name says the state. The aside says how it is checked and the last five results. The third one, the Health fact, goes. Decision 6."], ["Terminal", "A tab, as Logs and Files. The button in the header goes."], ["Links", "The image, the networks and the volumes open their new pages. The image link opens the image the container runs, also when its tag has moved since."]);
  CP("o-bad", "shop-api-2", "Container Overview · Unhealthy", { bad: true }, {}, ["Health", "The badge is red and the results on the right give the reason."]);
  CP("o-empty", "migrate-7f3a", "Container Overview · Stopped, few facts", { stopped: true }, {}, ["Empty", "No health check, no variables, no events: each section says so on one line. No health badge."]);
  CP("o-long", "reporting-worker-1", "Container Overview · Long names", { long: true }, { long: true }, PAT.long);
  CP("o-fail", "shop-api-1", "Container Overview · The first read failed", { fail: true }, { fail: true }, PAT.fail);
  CP("o-stale", "shop-api-1", "Container Overview · A refresh failed", { stale: true }, {}, PAT.stale);
  CP("o-gone", "migrate-7f3a", "Container · Gone", { gone: true, stopped: true }, {}, PAT.gone);

  // Merged logs
  add("logs", "l-list", "A Compose project's Logs · Typical", page("shop", "shop", () => projectLogs()), ["Pattern", "Feed (§4.5). Only the colours are in question here. The rest is today's tab."], ["Colours", "Chart colours 1 to 8 in the order of the names, on the line's edge and beside the source's name. The name is always there, so colour is never alone. Decision 8."]);
  add("logs", "l-long", "A Compose project's Logs · Long names", page(LONG_PROJECT, LONG_PROJECT, () => projectLogs({ long: true }), { long: true }), ["Long names", "A source is its service with its number. The project's name, which is the page's title, is left out, so the part that differs is in view. A filter chip cuts a longer one, with its tooltip."]);
  add("logs", "l-many", "A Compose project's Logs · More than 8 services", page("shop", "shop", () => projectLogs({ many: true })), ["Colours", "The ninth name takes colour 1 again. The name tells the two apart."]);
  add("logs", "l-quiet", "A Compose project's Logs · No line yet", page("shop", "shop", () => projectLogs({ quiet: true })), ["Empty", "Today's line. The colours come with the first lines."]);

  const PARTS = [
    ["containers", "A · Containers", "Five columns, bulk actions in the header, long lists"],
    ["images", "B · Images and an image's page", "The name opens a page"],
    ["volumes", "C · Volumes and a volume's page", "The same page with the volume's facts"],
    ["networks", "D · Networks and a network's page", "Subnets on one line"],
    ["host", "E · Host", "Cards, three tabs, the security warning above them"],
    ["overview", "F · Container Overview", "Health and Terminal in one place each"],
    ["logs", "G · A Compose project's merged logs", "Colours for the sources"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk371-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk371-" + k, v); } catch { /* storage off */ } };
  const state = Object.fromEntries([["theme", "auto"], ["density", "comfortable"], ["lang", "en"], ["size", "1280"]].map(([k, d]) => [k, params.get(k) ?? read(k, d)]));
  const solo = params.get("solo");

  function render() {
    LANG = state.lang === "vi" ? "vi" : "en";
    MISSING.clear();
    const draw = (s) => {
      WIN = s.size ?? (state.size === "1920" ? WIDE : NARROW);
      return `<div class="frame-wrap" data-w="${WIN[0]}" data-h="${WIN[1]}" style="max-width: ${WIN[0]}px"><div class="frame-scale" style="--frame-w: ${WIN[0]}; --frame-h: ${WIN[1]}">${s.html()}</div></div>`;
    };
    document.getElementById("parts").innerHTML = PARTS.map(([k, eyebrow, lead]) => {
      const items = SCREENS.filter((s) => s.part === k && (!solo || s.id === solo));
      if (solo && !items.length) return "";
      return `<section class="part${solo ? " solo-host" : ""}" id="part-${k}">${solo ? "" : `<div class="part-head"><p class="eyebrow">${eyebrow}</p><h2 class="s">${lead}</h2></div>`}
        ${items.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}${draw(s)}${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#facts">Where each fact goes</a><a href="#questions">Questions</a><a href="#build">Build notes</a>';
    // Self-check for the translation: every string a frame drew in Vietnamese has an entry.
    if (LANG === "vi" && MISSING.size) console.warn("docker-guidelines mockup: no Vietnamese for", JSON.stringify([...MISSING]));
    apply();
  }
  const mq = matchMedia("(prefers-color-scheme: dark)");
  function resolvedTheme() {
    if (state.theme !== "auto") return state.theme;
    const root = document.documentElement.getAttribute("data-theme");
    return root === "dark" || root === "light" ? root : mq.matches ? "dark" : "light";
  }
  function apply() {
    const theme = resolvedTheme();
    document.querySelectorAll("[data-frame]").forEach((f) => {
      f.setAttribute("data-theme", theme);
      f.setAttribute("data-density", state.density);
      f.querySelectorAll("[data-theme-label]").forEach((e) => (e.textContent = t(theme === "dark" ? "Dark" : "Light")));
      f.querySelectorAll("[data-density-label]").forEach((e) => (e.textContent = t(state.density === "compact" ? "Compact" : "Comfortable")));
    });
    document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(state[seg.dataset.ctl] === b.dataset.v))));
    fitFrames();
  }
  function fitFrames() {
    document.querySelectorAll(".frame-wrap").forEach((w) => {
      const s = solo ? 1 : Math.min(1, w.clientWidth / Number(w.dataset.w));
      w.firstElementChild.style.transform = `scale(${s})`;
      w.style.height = Number(w.dataset.h) * s + "px";
    });
  }
  document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state[seg.dataset.ctl] = b.dataset.v;
    write(seg.dataset.ctl, b.dataset.v);
    if (seg.dataset.ctl === "lang" || seg.dataset.ctl === "size") render(); else apply();
  }));

  if (solo) document.body.classList.add("solo");
  mq.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", fitFrames);
  render();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
