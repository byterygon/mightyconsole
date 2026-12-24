<script>
"use strict";
/* The frames, the sheet around them and the mockup's own controls (dashed, never part of the product). */
const own = (id, name, doc, more = {}) => ({ id, name, doc, ...more });
const THREE = [own("green", "Shop green", "green"), own("night", "Night shift", "night"), own("finance", "Finance", "finance")];
const TEN = [...THREE, ...["Warehouse", "Support desk", "Wall screen", "Presentation", "Large text", "Evening", "Quiet blue"].map((n, i) => own(`t${i}`, n, ["blue", "green", "night", "finance"][i % 4]))];
const LONGS = [own("green", LONG_64, "green"), own("night", LONG_64_VI, "night"), own("finance", "Finance", "finance")];
const VIS = [own("green", "Xanh cửa hàng", "green"), own("night", "Ca đêm", "night"), own("finance", "Phòng tài chính", "finance")];
const BROKEN = [own("green", "Shop green", "green", { fix: true }), THREE[1], THREE[2]];
const KEEP = (left = SECONDS) => ({ type: "keep", prev: "default", left, run: false });

/* [id, title, note, state, { force, mock }] : force fixes the language, theme or density of a frame. */
const PARTS = [
  { id: "s-list", title: "1. Danh sách theme", frames: [
    ["list", "Có vài theme của mình", "Theme của mình nằm trên, tám giao diện có sẵn nằm dưới. Chọn một theme của mình sẽ hiện câu hỏi “Giữ theme này?”.", { themes: THREE, open: true }],
    ["list-none", "Chưa thêm theme nào", "Trang giống hôm nay, danh sách có thêm “Add theme…”.", { open: true }],
    ["list-ten", "Đã đủ 10 theme", "“Add theme…” bị tắt và ghi rõ lý do.", { themes: TEN, used: "green", open: true }],
  ] },
  { id: "s-add", title: "2. Thêm theme", frames: [
    ["add", "Chọn tệp", "Kéo thả một tệp vào khung, hoặc bấm khung để nhận một tệp mẫu.", { themes: THREE, sheet: { kind: null, name: "" } }],
    ["add-file", "Đã chọn tệp, đặt tên", "Tên lấy từ tệp và sửa được.", { themes: THREE, sheet: { kind: "good", name: "Shop blue" } }],
    ["add-left", "Tệp có vài phần không dùng được", "Vẫn thêm được. “Details” liệt kê phần bị bỏ qua.", { themes: THREE, sheet: { kind: "left", name: "Shop blue" }, details: true }],
    ["add-done", "Đã thêm", "Theme chưa được dùng ngay. Bấm “Use theme” để thử.", { themes: [...THREE, own("n3", "Shop blue", "blue")], exp: true, toast: { key: "Theme added", use: "n3" } }],
  ] },
  { id: "s-fail", title: "3. Tệp không thêm được", frames: [
    ["fail", "Mỗi loại lỗi một thông báo", "Chọn loại lỗi ở hàng nút ngay trên khung. Không lỗi nào làm thay đổi theme đang dùng.", { themes: THREE, sheet: { kind: "css", name: "" } }, { mock: "fail" }],
  ] },
  { id: "s-keep", title: "4. Giữ theme này?", frames: [
    ["keep", "Đang đếm ngược 20 giây", "Trang đã đổi sang theme mới, còn hộp thoại giữ giao diện có sẵn nên luôn đọc được. Bấm “Chạy” để xem đếm ngược. Con trỏ bàn phím bắt đầu ở “Go back”, nên lỡ nhấn Enter hay Esc thì chỉ quay về, không mất gì.", { themes: THREE, used: "green", dlg: KEEP() }, { mock: "keep" }],
    ["keep-back", "Hết giờ hoặc bấm Go back", "Giao diện trước trở lại. Theme vẫn còn trong danh sách, chọn lại lúc nào cũng được.", { themes: THREE, toast: { key: "Back to {name}", vars: { name: "Byterygon (default)" } } }],
  ] },
  { id: "s-manage", title: "5. Đổi tên, tải xuống, gỡ", frames: [
    ["manage", "My themes và nút ⋯", "Theme đang dùng có nhãn “In use”.", { themes: THREE, used: "green", exp: true, menu: "night" }],
    ["rename", "Đổi tên", "Tên trùng hoặc để trống thì báo ngay dưới ô. Thử đổi thành “Finance”.", { themes: THREE, used: "green", exp: true, dlg: { type: "rename", id: "night", name: "Night shift" } }],
    ["remove", "Gỡ một theme", "", { themes: THREE, used: "green", exp: true, dlg: { type: "remove", id: "night" } }],
    ["remove-used", "Gỡ theme đang dùng", "Hộp thoại nói trước là trang sẽ quay về giao diện mặc định.", { themes: THREE, used: "green", exp: true, dlg: { type: "remove", id: "green" } }],
  ] },
  { id: "s-fix", title: "6. Theme cần sửa sau khi nâng cấp", frames: [
    ["fix-start", "Thông báo khi mở Mightyconsole", "Theme không còn đạt thì không được dùng. Người dùng vẫn làm việc bình thường với giao diện mặc định.", { page: "streams", themes: BROKEN, banner: "fix" }],
    ["fix-list", "Theme đó trong My themes", "Theme không bị xoá. Tải tệp về sửa, rồi “Replace file…”.", { themes: BROKEN, exp: true, menu: "green" }],
    ["gone-start", "Theme đã bị gỡ ở máy khác", "", { page: "streams", themes: THREE.slice(1), banner: "gone" }],
  ] },
  { id: "s-stress", title: "7. Tên dài, tiếng Việt, tối, gọn", frames: [
    ["long-list", "Tên 64 ký tự trong danh sách", "Tên dài bị cắt bằng dấu …, rê chuột thấy đủ.", { themes: LONGS, used: "green", open: true }],
    ["long-manage", "Tên 64 ký tự trong My themes", "Tên xuống dòng, nút ⋯ vẫn ở hàng đầu.", { themes: LONGS, used: "green", exp: true }],
    ["long-keep", "Tên 64 ký tự trong hộp thoại", "", { themes: LONGS, used: "night", dlg: { ...KEEP(), prev: "green" } }],
    ["long-remove", "Tên 64 ký tự khi gỡ", "Tiêu đề rút gọn, tên đầy đủ nằm bên dưới.", { themes: LONGS, used: "green", exp: true, dlg: { type: "remove", id: "green" } }],
    ["vi-list", "Tiếng Việt", "Trong ứng dụng, “theme” đang được dịch là “chủ đề”.", { themes: VIS, used: "green", exp: true, menu: "night" }, { force: { lang: "vi" } }],
    ["vi-keep", "Tiếng Việt, giữ chủ đề này?", "", { themes: VIS, used: "green", dlg: KEEP() }, { force: { lang: "vi" } }],
    ["dark", "Chế độ tối", "", { themes: THREE, used: "green", dlg: KEEP() }, { force: { theme: "dark" } }],
    ["compact", "Mật độ gọn", "", { themes: TEN, used: "green", exp: true }, { force: { density: "compact" } }],
  ] },
];
const KINDS = [["css", "Không phải tệp theme"], ["json", "Tệp hỏng"], ["big", "Quá lớn"], ["values", "Giá trị sai"], ["read", "Chữ khó đọc"], ["taken", "Trùng tên"], ["ten", "Đủ 10 theme"], ["server", "Máy chủ không lưu được"]];

const q = new URLSearchParams(location.search), one = (key, all, d) => (all.includes(q.get(key)) ? q.get(key) : d);
const view = { lang: one("lang", ["en", "vi"], "en"), theme: one("theme", ["light", "dark"], matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"), density: one("density", ["comfortable", "compact"], "comfortable"), size: one("size", ["1280", "1920"], "1280") };
const FRAMES = new Map(PARTS.flatMap((p) => p.frames).map((f) => [f[0], f]));
const solo = FRAMES.has(q.get("solo")) ? q.get("solo") : null;
document.documentElement.dataset.theme = view.theme;

function mount(el, id, bar) {
  const [, , , init, { force = {}, mock } = {}] = FRAMES.get(id), env = { ...view, ...force, solo: solo !== null };
  const state = structuredClone(init);
  L = env.lang;
  if (state.toast?.key) state.toast = { ...state.toast, text: T(state.toast.key, { name: T("Byterygon (default)") }) };
  const kind = q.get("kind");
  const start = (k) => { if (k === "taken" || k === "ten" || k === "server") state.sheet = { kind: k, name: k === "taken" ? "Shop green" : "Shop blue", err: k === "taken" ? "You already have a theme with this name" : null }; else state.sheet = { kind: k, name: "" }; state.details = k === "values" || k === "read"; };
  if (id === "fail" && KINDS.some(([k]) => k === kind)) start(kind);
  if (state.dlg?.type === "keep") { if (solo) state.dlg.run = q.get("run") !== "0"; const left = Number(q.get("left")); if (left > 0 && left <= SECONDS) state.dlg.left = left; }
  let app;
  env.onDraw = () => app && draw();
  env.onHeard = () => app && draw();
  const draw = () => {
    const at = bar?.contains(document.activeElement) ? [...bar.querySelectorAll("button")].indexOf(document.activeElement) : -1;
    if (mock === "fail") bar.innerHTML = `<b>Bản vẽ: loại lỗi</b><div class="seg">${KINDS.map(([k, l]) => `<button type="button" data-kind="${k}" aria-pressed="${app.s.sheet?.kind === k}">${l}</button>`).join("")}</div>`;
    if (mock === "keep") {
      const on = app.s.dlg?.type === "keep";
      bar.innerHTML = `<b>Bản vẽ: đếm ngược</b><div class="seg"><button type="button" data-run="${on && app.s.dlg.run ? "stop" : "go"}">${on && app.s.dlg.run ? "Tạm dừng" : "Chạy"}</button><button type="button" data-run="again">Làm lại từ đầu</button></div><span>${on ? `Còn ${app.s.dlg.left} giây` : "Đã xong"}</span><span style="flex-basis:100%">Trình đọc màn hình đọc: lúc mở, khi còn 10 giây, còn 5 giây, và khi quay về. Không đọc từng giây.</span><ol class="heard">${app.heard.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>`;
    }
    /* The bar is drawn again each second: the keyboard stays on its button. */
    if (at >= 0) bar.querySelectorAll("button")[at].focus();
  };
  if (mock) bar.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.kind) { start(b.dataset.kind); Object.assign(app.s, structuredClone(state)); app.render(); }
    else {
      const go = b.dataset.run;
      if (go === "again" || app.s.dlg?.type !== "keep") { L = env.lang; Object.assign(app.s, structuredClone(init), { toast: null, open: false, menu: null, sheet: null, page: "settings" }); app.heard = []; app.say(app.opening()); app.s.dlg.run = go !== "again"; }
      else app.s.dlg.run = go === "go";
      app.render();
    }
  };
  if (solo) app = null;
  app = new App(el, state, env);
  app.focus = state.dlg ? { keep: "back", rename: "name", remove: "cancel" }[state.dlg.type] : state.sheet ? (!state.sheet.kind ? null : FAILS[state.sheet.kind] ? "file" : "name") : state.open ? `o-${state.used ?? "default"}` : state.menu ? "i-rename" : null;
  app.render();
  draw();
  return app;
}

if (solo) {
  document.body.classList.add("solo");
  document.title = `${FRAMES.get(solo)[1]} · Mightyconsole, theme của mình`;
  const el = document.createElement("div"), bar = document.createElement("div");
  el.className = "fr";
  bar.className = "mock";
  document.body.append(el);
  if (FRAMES.get(solo)[4]?.mock && q.get("bar") !== "0") document.body.append(bar);
  const app = mount(el, solo, bar);
  addEventListener("resize", () => app.render());
} else {
  const link = (id) => { const f = { ...view, ...FRAMES.get(id)[4]?.force }; return `?solo=${id}&theme=${f.theme}&density=${f.density}&lang=${f.lang}`; };
  document.getElementById("toc").innerHTML = [["ask", "Cần bạn xem"], ...PARTS.map((p) => [p.id, p.title]), ["notes", "8. Ghi chú"]].map(([id, l]) => `<a href="#${id}">${l}</a>`).join("");
  document.getElementById("parts").innerHTML = PARTS.map((p) => `<section class="part" id="${p.id}"><div class="part-head"><h2 class="s">${p.title}</h2></div>${p.frames.map(([id, title, note, , o]) => `<figure class="screen" id="f-${id}"><div class="screen-head"><h3 class="s">${title}</h3><a data-link="${id}" href="${link(id)}"><code>${id}</code></a></div>${note ? `<p class="lead">${note}</p>` : ""}${o?.mock ? `<div class="mock" data-bar="${id}"></div>` : ""}<div class="holder" data-frame="${id}"></div></figure>`).join("")}${p.id === "s-fail" ? '<div class="map-wrap" id="words"></div>' : ""}</section>`).join("");
  const words = () => {
    const say = (lang, k) => { L = lang; const file = FILES[k]; return FAILS[k] ? `<b>${T("Unable to add {file}", { file })}.</b> ${T(FAILS[k][0])}` : k === "taken" ? T("You already have a theme with this name") : k === "ten" ? `<b>${T("Unable to add {file}", { file })}.</b> ${T("You can keep 10 themes. Remove one first.")}` : `<b>${T("Unable to save the theme")}.</b> ${T("Try again.")}`; };
    document.getElementById("words").innerHTML = `<table class="map"><thead><tr><th>Khi nào</th><th>Tiếng Anh</th><th>Tiếng Việt</th></tr></thead><tbody>${KINDS.map(([k, l]) => `<tr><td>${l}</td><td>${say("en", k)}</td><td>${say("vi", k)}</td></tr>`).join("")}</tbody></table>`;
  };
  words();
  const live = new Map();
  const size = () => {
    const w = Number(view.size), h = w === 1920 ? 1080 : 720;
    for (const n of document.querySelectorAll(".holder")) {
      n.style.maxWidth = `${w + 2}px`;
      const k = Math.min(1, (n.offsetWidth - 2) / w);
      n.style.height = `${h * k + 2}px`;
      if (n.firstElementChild) n.firstElementChild.style.cssText = `width:${w}px;height:${h}px;transform:scale(${k})`;
    }
  };
  const draw = (n) => { const el = document.createElement("div"); el.className = "fr"; n.replaceChildren(el); size(); live.set(n, mount(el, n.dataset.frame, document.querySelector(`[data-bar="${n.dataset.frame}"]`))); };
  /* Frames far from the screen are not drawn, so the sheet stays quick. */
  const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting && !live.has(e.target)) draw(e.target); }, { rootMargin: "500px" });
  const watch = () => document.querySelectorAll(".holder").forEach((n) => { seen.unobserve(n); seen.observe(n); });
  const press = () => { for (const g of document.querySelectorAll("[data-ctl]")) for (const b of g.children) b.setAttribute("aria-pressed", String(view[g.dataset.ctl] === b.dataset.v)); };
  document.querySelector(".controls").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (!b) return;
    view[b.parentElement.dataset.ctl] = b.dataset.v;
    document.documentElement.dataset.theme = view.theme;
    for (const a of document.querySelectorAll("[data-link]")) a.href = link(a.dataset.link);
    press();
    for (const [n, app] of live) { clearInterval(app.timer); n.replaceChildren(); }
    live.clear();
    size();
    watch();
  });
  addEventListener("resize", size);
  press();
  size();
  watch();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}
</script>
