
  // ---------- Frames ----------
  const P_ = (s) => `<p>${s}</p>`;
  const SCREENS = [];
  // size: a frame that is always drawn at that window; the others follow the sheet's Window control.
  const add = (part, id, title, html, notes, size) => SCREENS.push({ part, id, title, html, notes: notes.map(([h, b]) => [h, P_(b)]), size });
  const NARROW = [1280, 720], WIDE = [1920, 1080];
  const stream = (key, page, o) => fr(key === "LONG" ? LONG : key, key === "LONG" ? LONG : key, page, { first: key === "LONG" ? [LONG] : ["ORDERS", "INVENTORY", "PAYMENTS"].includes(key) ? [] : [key], ...o });

  add("info", "i-info", "Info · Typical", () => stream("ORDERS", infoTab("ORDERS")), [
    ["Pattern", "Detail page (§4.4): header, summary cards (§4.11), then the parts as tabs. Everything stops at 1000 px (§2.4)."],
    ["Components", "<code>Stat</code> in <code>Card</code>, <code>Meter</code>, <code>Tabs</code>, <code>Badge</code>, <code>DropdownMenu</code>, <code>AutoRefreshControl</code>."],
    ["Decision", "Six cards hold the main numbers. Messages and Consumers link to their tabs. The settings move to a Configuration tab, last in the row. Alternative: closed sections under the cards on this tab."]]);
  add("info", "i-limit", "Info · A limit is reached", () => stream("INVENTORY", infoTab("INVENTORY")), [
    ["At the limit", "Messages is full and Discard is new, so the bar is red and the line above says what happens. Bytes has no limit: the value stands alone, without an empty bar that would read as 0%."],
    ["Age", "A stream with Max age reaches 100% in normal use, so Age keeps the accent colour and says that older messages are removed. Question 3."]]);
  add("info", "i-mirror", "Info · A mirror", () => stream("AUDIT_MIRROR", infoTab("AUDIT_MIRROR")), [["Mirror", "Edit is off and the line under the header says why, as today. The origin and its lag stay under the cluster's peers. Sources use the same rows."]]);
  add("info", "i-empty", "Info · Empty stream, one server", () => stream("ORDERS_V2", infoTab("ORDERS_V2")), [["Empty", "A missing fact is a dash. The two empty sections use the inline EmptyState. Publish message… opens the Publish tab on this stream."]]);
  add("info", "i-long", "Info · Long names", () => stream("LONG", infoTab("LONG")), [["Long names", "Names, subjects and peers end with an ellipsis and have their full text in a tooltip. A number of 11 digits or more is shortened in its card (98.4B) and is in full in its tooltip. The subjects are in full on Configuration, with Copy."]]);
  add("info", "i-stale", "Info · A refresh failed", () => stream("ORDERS", infoTab("ORDERS", { bad: "nats: timeout", offline: true })), [["Failing", "The last numbers stay and the header says from when they are. A peer that is offline is named in its row."]]);
  add("info", "i-fail", "Info · The first read failed", () => stream("ORDERS", infoFailed()), [["Failing", "No numbers, so no tabs. The system's message is behind Details, open here to show it."]]);
  add("info", "c-conf", "Configuration · Typical", () => stream("ORDERS", confTab("ORDERS")), [
    ["Pattern", "Fact lists (<code>DescriptionList</code>) in named groups, at most 8 facts each (§4.4). Read only: Edit in the header opens the form sheet."],
    ["Decision", "Every setting always has its row, a dash when it is not set. Today an unset one is missing, so nobody can tell it from one the screen does not show."]]);
  add("info", "c-empty", "Configuration · Few settings", () => stream("ORDERS_V2", confTab("ORDERS_V2")), [["Empty", "Metadata without entries is an inline EmptyState. NATS's own <code>_nats.*</code> labels stay hidden, as today."]]);
  add("info", "c-long", "Configuration · Long values", () => stream("LONG", confTab("LONG")), [["Long names", "A value longer than its column ends with an ellipsis and has a Copy button (§4.4)."]]);
  add("info", "c-stale", "Configuration · A refresh failed", () => stream("ORDERS", confTab("ORDERS", { bad: "nats: timeout" })), [["Failing", "The same marker as on Info: the header belongs to both tabs. A first read that fails looks like <code>i-fail</code>."]]);

  add("tables", "s-list", "Streams · Typical, 6 columns", () => fr("streams", t("Streams"), streamsPage()), [
    ["Pattern", "Table (§4.3). The name takes the free space; one line per cell."],
    ["The column that goes", "Created. It is on the stream's Configuration tab. Alternative: drop Storage and keep Created."]]);
  add("tables", "s-long", "Streams · Long names", () => fr("streams", t("Streams"), streamsPage({ long: true })), [["Long names", "The badge keeps its place and the name gives way."]]);
  add("tables", "s-fail", "Streams · Failing", () => fr("streams", t("Streams"), streamsPage({ fail: true })), [["Failing", "The filter and New stream are absent until the list has been read."]]);
  add("tables", "b-list", "Key-Value buckets · Typical, 6 columns", () => fr("kvs", t("Key-Value"), kvsPage()), [
    ["The column that goes", "History. It is in the bucket's own header line (\"history 5\") and in Edit bucket…. Created stays because a bucket's page does not show it. Alternative: drop Created and add it to that line, where a 1280 px window would cut it off."]]);
  add("tables", "b-long", "Key-Value buckets · Long names", () => fr("kvs", t("Key-Value"), kvsPage({ long: true })), [["Long names", "The same rule as Streams."]]);
  add("tables", "b-fail", "Key-Value buckets · Failing", () => fr("kvs", t("Key-Value"), kvsPage({ fail: true })), [["Failing", "The Object Store list is the same page with its own words."]]);
  add("tables", "m-wide", "Monitor · Wide, 1920 × 1080", () => fr("monitor", "", monitorPage()), [
    ["Pattern", "Monitoring table (§4.3, at most 9 columns). A stream has 8 columns. Its consumers have 9, under their own header row."],
    ["Meter", "Storage and Memory in the cards, and Highest limit in each row, use the rule's thresholds. Memory has no limit here, so it has no bar."]], WIDE);
  add("tables", "m-narrow", "Monitor · Narrow, 1280 × 720", () => fr("monitor", "", monitorPage()), [
    ["Columns that go", "Of a stream: Bytes, Replicas. Of a consumer: Redelivered, Waiting pulls, Last active. The <i>discard new</i> badge goes too. The grid switches when it is under 1024 px wide, as it does today. More rows than fit scroll inside the grid."],
    ["Where they are", "Bytes: the stream's Info, and the Streams list. Replicas and Discard: its Configuration. The consumer's three: its own page."]], NARROW);
  add("tables", "m-long", "Monitor · Long names", () => fr("monitor", "", monitorPage({ long: true })), [["Long names", "A number too long for its narrow column is shortened (98.4B) and is in full in its tooltip."]]);
  add("tables", "m-fail", "Monitor · A tick failed", () => fr("monitor", "", monitorPage({ fail: true })), [["Failing", "As built: the badge says Not current, the rows stay, one line says since when."]]);
  add("tables", "k-wide", "A stream's Consumers · Wide, 1920 × 1080", () => stream("ORDERS", consumersTab()), [["Pattern", "Monitoring table, 9 columns, not counting the row's Edit button. The columns and words of the approved list (TSK-226)."]], WIDE);
  add("tables", "k-narrow", "A stream's Consumers · Narrow, 1280 × 720", () => stream("ORDERS", consumersTab()), [
    ["Columns that go", "Filter, Redelivered, Pull requests. Six stay: Name, Health, Where it is, Not delivered yet, Awaiting ack, Last delivery."],
    ["Where they are", "All three are on the consumer's Info. When redeliveries or missing readers are the problem, Health already says so in words. Alternative: keep Filter and drop Last delivery."]], NARROW);
  add("tables", "k-long", "A stream's Consumers · Long names", () => stream("LONG", consumersTab({ long: true })), [["Long names", "The numbers keep their width; the name gives way."]]);
  add("tables", "k-fail", "A stream's Consumers · The Monitor is not readable", () => stream("ORDERS", consumersTab({ fail: true })), [["Failing", "The consumers were read, their trends were not. Health falls back to what one read shows, and a line says so."]]);

  add("watch", "w-obj", "Object Store · Watch tab", () => fr("docs", "docs", watchTab("obj")), [
    ["Decision", "Watch is the second tab in both, so it has an address and Back works. The header's Watch button goes. Upload stays on while watching; today it turns off. Alternative: a header toggle in both."],
    ["Header", "At 1280 px the header line ends with an ellipsis before the storage; the tooltip has all of it, as today."],
    ["Same order", "What to watch, what comes first, the codec, then the run button at the end. The object store has no Keys field."]]);
  add("watch", "w-kv", "Key-Value · Watch tab", () => fr("flags", "flags", watchTab("kv")), [["Same screen", "The tab, its rows and its words are the object store's. Only the Keys field and History first differ."]]);
  add("watch", "w-objects", "Object Store · Objects tab", () => fr("docs", "docs", objectsTab()), [["Narrow", "Beside its detail pane the list shows Name, Size, Chunks, Modified. Digest and Description are in the pane. No headers is an inline EmptyState."]]);
  add("watch", "w-idle", "Object Store · Watch, not started", () => fr("docs", "docs", watchTab("obj", { idle: true })), [["Empty", "The button is in the source row, so the empty state has no second one. Today's text says \"Press Start\", a button this view does not have."]]);
  add("watch", "w-long", "Object Store · Watch, long names", () => fr(LONG, LONG, watchTab("obj", { long: true, sel: true }), {}), [["Long names", "Name and value end with an ellipsis. The selected entry opens in the detail pane, as today."]]);
  add("watch", "w-fail", "Key-Value · Watch, the connection closed", () => fr("flags", "flags", watchTab("kv", { fail: true })), [["Failing", "The entries stay. Try again continues after the last revision seen."]]);

  add("empty", "e-streams", "Streams · First use", () => fr("streams", t("Streams"), streamsPage({ none: true }), { blank: true }), [
    ["Pattern", "State (§4.10), centered: the thing's icon, one line, one action."],
    ["Decision", "The primary action is on the screen once (§9, 7), so New stream leaves the header while the list is empty. The filter is hidden too, as the Monitor does."]]);
  add("empty", "e-nomatch", "Streams · Nothing found", () => fr("streams", t("Streams"), streamsPage({ noMatch: true })), [["Nothing found", "Names the filter and offers Clear filters. New stream stays in the header."]]);
  add("empty", "e-kvs", "Key-Value · First use", () => fr("kvs", t("Key-Value"), kvsPage({ none: true }), { blank: true }), [["First use", "The same form."]]);
  add("empty", "e-objects", "Object Store · First use", () => fr("objects", t("Object Store"), objectsNone(), { blank: true }), [["First use", "The same form."]]);
  add("empty", "e-monitor", "Monitor · First use", () => fr("monitor", "", monitorPage({ none: true }), { blank: true }), [["First use", "As built, with the title in the form of §4.10."]]);
  add("empty", "e-monitor-nomatch", "Monitor · Nothing found", () => fr("monitor", "", monitorPage({ noMatch: true })), [["Nothing found", "Clear filters clears the text, Problems only and the pressed card."]]);
  add("empty", "e-consumers", "A stream's Consumers · First use", () => stream("ORDERS_V2", consumersTab({ none: true })), [["A whole tab", "The tab has nothing else, so the state is centered. New consumer… moves here from the bar."]]);
  add("empty", "e-keys", "Keys · First use", () => fr("flags", "flags", keysTab({ none: true })), [["First use", "Put key moves here from the header."]]);
  add("empty", "e-keys-nomatch", "Keys · Nothing found", () => fr("flags", "flags", keysTab({ noMatch: true })), [["Nothing found", "Today this offers Put key; it needs the way back to the list."]]);
  add("empty", "e-keys-fail", "Keys · Failing", () => fr("flags", "flags", keysTab({ fail: true })), [["Failing", "The same form as every failed first read."]]);
  add("empty", "e-objs", "Objects · First use", () => fr("docs", "docs", objectsTab({ none: true })), [["First use", "Upload moves here from the header."]]);
  add("empty", "e-objs-nomatch", "Objects · Nothing found", () => fr("docs", "docs", objectsTab({ noMatch: true })), [["Nothing found", "The same form."]]);

  // ---------- Review sheet ----------
  const PARTS = [
    ["info", "1 · Stream Info", "The main numbers as summary cards, limits as meters, the configuration on its own tab"],
    ["tables", "2 · Tables", "Streams and buckets at 6 columns, the Monitor and a stream's Consumers wide and narrow"],
    ["watch", "3 · Watch", "A tab in Key-Value and in the object store"],
    ["empty", "4 · Empty states", "First use, nothing found, and an empty section inside a tab"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk345-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk345-" + k, v); } catch { /* storage off */ } };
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
    if (LANG === "vi" && MISSING.size) console.warn("nats-info-tables mockup: no Vietnamese for", JSON.stringify([...MISSING]));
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
