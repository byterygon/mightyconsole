  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  // A request other than Card payment: no tree row is selected unless the frame says which.
  const rq = (o = {}, f = {}) => frame({ e: o.e ?? f.e ?? "staging", user: o.user ?? f.user ?? "carol", page: requestPage({ user: o.user ?? f.user, e: o.e ?? f.e, ...o }), ...(o.name ? { tabTitle: o.name } : {}), ...(o.path && o.path !== "/payments" && !f.tab ? { tab: "other", tabs: ["card", "other"] } : {}), ...f, paneOpts: { ...(o.path && o.path !== "/payments" ? { sel: "" } : {}), ...(f.paneOpts ?? {}) } });
  const pg = (tab, page, f = {}) => frame({ tab, page, tabs: ["card", tab], ...f });

  // 1 Add an API
  add("add", "a-found", "Add an API · a Swagger UI link; Test found the spec behind the page",
    () => pg("overview", overviewPage(), { overlay: addSheet("found"), paneOpts: { sel: "overview" } }),
    [["The link", "<p>§3.2: a Swagger UI page or a spec link. Test (<code>api.test</code>) runs the discovery on the draft: the link itself, <code>url=</code> in the link, the page's scripts (springdoc's <code>configUrl</code> here), then the well-known paths. No script of the page runs.</p>"],
     ["What it found", "<p>The spec URL, title, version, the number of endpoints, and the servers the spec lists, proposed as environments. They become the API's own after saving; a sync never changes them (§3.9.2).</p>"],
     ["The sheet", "<p>The app's profile sheet, as every tool's Add connection: Name, Owner (DOC-27), then the API's fields. Credentials, Reached from and TLS are further down (next frame).</p>"]]);
  add("add", "a-envs", "Add an API · environments, what each person sets, the API's credentials, Reached from, TLS",
    () => pg("overview", overviewPage(), { overlay: addSheet("envs"), paneOpts: { sel: "overview" } }),
    [["Environments", "<p>§3.7, §3.17.2: name, base URL, colour (production red by default when its name has <i>prod</i>), Protected. One Reached from line for all of them (DOC-29); an environment reached another way is a second API.</p>"],
     ["Each person sets", "<p>§3.17.8: the editors list what everyone must set per environment; newcomers get it as a set-up list (Request editor, Variables).</p>"],
     ["Credentials", "<p>§3.8.4: the API's own value per scheme and environment, write-only. <i>none</i> means each person uses their own.</p>"],
     ["TLS and the server's machine", "<p>Always verified; a pinned CA covers internal certificates (OQ 21, no skip). <i>On this server's machine</i> needs <code>profiles.hostAccess</code> (OQ 2): off, with the reason.</p>"]]);
  add("add", "a-defs", "Add an API · the page lists several definitions: pick one",
    () => pg("overview", overviewPage(), { overlay: addSheet("defs"), paneOpts: { sel: "overview" } }),
    [["Several", "<p>§3.2 step 5: springdoc groups and Swashbuckle's several documents come as <code>urls</code>. The name picked is kept, so a sync follows the same one.</p>"]]);
  add("add", "a-nothing", "Add an API · nothing found: what was tried, and the spec link instead",
    () => pg("overview", overviewPage(), { overlay: addSheet("nothing"), paneOpts: { sel: "overview" } }),
    [["Fallback", "<p>§3.2 step 6, the fallback Uy Son asked for: the form lists each address tried and why it was not a spec, and asks for the spec link itself. At most 16 fetches.</p>"]]);
  add("add", "a-plain", "Add an API · no spec: plain HTTP, one environment, Unencrypted",
    () => pg("overview", overviewPage(), { overlay: addSheet("plain"), paneOpts: { sel: "overview" } }),
    [["Plain HTTP", "<p>§3.1: an API without a spec; every request is one the person types. <code>http://</code> is allowed and marked <i>Unencrypted</i> on the API and on every request (OQ 4).</p>"]]);
  add("add", "a-edit", "Alice changes staging's base URL · the secrets bound to it go, and the form says how many",
    () => pg("overview", overviewPage({ user: "alice" }), { user: "alice", overlay: editEnvDlg(), paneOpts: { sel: "overview" } }),
    [["Bound secrets", "<p>§3.9.2: a changed base URL removes the API's secrets for that environment and every person's own; the answer gives the count, and the dialog says it before saving.</p>"]]);

  // 2 The API: tree, overview, docs, search
  add("api", "t-tree", "The API tab · the endpoint tree by tag, my requests under their endpoint, the environment, the spec's version",
    () => rq({ tab: "Body" }),
    [["Tree", "<p>§3.14, §3.17.4: under the open API, the environment Select, the spec's version and age with Sync now, Favourites, Recent, the tags with their endpoints, my requests under their endpoint (the first is its default), Samples, Folders, and Not in the spec. Deprecated endpoints are struck through.</p>"],
     ["Tab", "<p>A request opens in a tab that names its environment and carries its colour as a band (§3.17.2). Opening an endpoint without requests opens a preview tab (TSK-111), in italics.</p>"],
     ["Send", "<p>Carries the environment's colour and name. Ctrl+Enter sends, Ctrl+S saves (§3.16).</p>"]]);
  add("api", "t-overview", "The API's page · its spec, environments, and the ways to its change log, drift, samples, history and clean-up",
    () => pg("overview", overviewPage(), { paneOpts: { sel: "overview" } }),
    [["Opening", "<p>The Spec row of the tree opens it. <code>api.connect</code> syncs in the background when the copy is older than 10 minutes; Sync now at any time; a background check every 15 minutes (OQ 7).</p>"]]);
  add("api", "t-first", "First open · a protected environment is never picked for you; the set-up list shows what is missing",
    () => pg("overview", overviewPage({ setup: "dev" }), { e: "dev", overlay: pickEnvMenu(), paneOpts: { sel: "overview" } }),
    [["First time", "<p>§3.17.2: the first time, the person picks an environment; after that their last choice is kept. §3.17.8: the set-up list for that environment.</p>"]]);
  add("api", "t-search", "One search · endpoints, my requests, samples and folders",
    () => rq({ name: "Refund half", path: "/refunds", tag: "refunds", tab: "Params", resp: "none" }, { tab: "shared", paneOpts: { q: "refund", html: searchTree() } }),
    [["Search", "<p>§3.17.4: path, summary, <code>operationId</code> and name, in one list grouped by kind. Ctrl+P in the pane.</p>"]]);
  add("api", "t-docs", "Docs · the spec read like Swagger UI, each endpoint with Try it",
    () => pg("docs", docsPage(), { paneOpts: { sel: "overview" } }),
    [["Docs view", "<p>§3.16: plain text from the spec, never HTML or Markdown, links not active (OQ 15). Try it opens the endpoint's default request.</p>"]]);

  // 3 The request editor
  add("request", "r-params", "Params · path, query, header and cookie params of the endpoint",
    () => rq({ tab: "Params" }),
    [["Params", "<p>§3.14: from the spec, with their types; a value may hold <code>{{name}}</code>. Extra headers are on Headers.</p>"]]);
  add("request", "r-form", "Body · the form view, built from the schema",
    () => rq({ tab: "Body", view: "Form" }),
    [["Form", "<p>§3.17.3: required marks, enums as pickers, arrays with add and remove, nested objects. The form and the text edit the same body.</p>"]]);
  add("request", "r-fill", "Body · Fill from the spec: an example of the spec, or one made from the schema",
    () => rq({ tab: "Body", fill: true }),
    [["Fill", "<p>§3.16, §3.17.3: the spec's examples, or one made from the schema (required fields, enums, formats, defaults). Replaces the body; Ctrl+Z undoes it.</p>"]]);
  add("request", "r-suggest", "Body · dynamic values while typing {{$",
    () => rq({ tab: "Body", tabHtml: suggestBody() }),
    [["Dynamic values", "<p>§3.17.3: <code>{{$uuid}}</code>, <code>$timestamp</code>, <code>$isoTimestamp</code>, <code>$randomInt</code>, <code>$randomString</code>, <code>$randomEmail</code>, <code>$randomName</code>, made on the server at send.</p>"]]);
  add("request", "r-checks", "Body · checked against the schema before sending",
    () => rq({ tab: "Body", resp: "none", tabHtml: checksBody() }),
    [["Checks", "<p>§3.16: params and body against the endpoint's schema; problems listed in place and under the editor; sending still allowed.</p>"]]);
  add("request", "r-multipart", "Body · multipart with a file part",
    () => rq({ name: "Upload statement", m: "POST", path: "/accounts/{accountId}/statements", tag: "accounts", tab: "Body", kind: "Multipart", vals: { accountId: "acc_31F9" }, resp: "none" }),
    [["Body types", "<p>§3.16: raw (JSON, XML, text, HTML, JavaScript), form URL-encoded, multipart with text and file parts, a binary file, GraphQL over HTTP.</p>"],
     ["Files", "<p>Uploaded in 4 MiB parts like <code>nats.obj</code> (OQ 27): at most 100 MiB a file, kept 1 hour idle, never saved in the request.</p>"]]);
  add("request", "r-auth", "Auth · inherited from the API; which credential is used; my own, write-only",
    () => rq({ tab: "Auth" }),
    [["Which", "<p>§3.8.4: at send, mine if set, else the API's, else none. The request says which (<i>The API's token</i>), never the value.</p>"],
     ["Mine", "<p>Write-only (OQ 3): set, replace, remove; never read back, even by its owner.</p>"]]);
  add("request", "r-authtypes", "Auth · the types of milestone 1",
    () => rq({ tab: "Auth", menu: true }),
    [["Types", "<p>§3.16: none, Basic, Bearer, API key (header, query, cookie), Digest, OAuth 2 client credentials and password, JWT bearer, AWS Signature v4, and a token from a login request. All applied on the server.</p>"]]);
  add("request", "r-headers", "Headers · inherited ones listed; a header the server sets is refused inline",
    () => rq({ tab: "Headers", refused: true }),
    [["Refused", "<p>§3.8.3: Host, Content-Length, Transfer-Encoding, Connection, Upgrade, TE, Trailer, Keep-Alive, Proxy-Connection, Proxy-Authorization are set by the server; typing one marks it, and it is not sent.</p>"],
     ["Inherited", "<p>§3.16: request → folder → API, each row naming where it comes from.</p>"]]);
  add("request", "r-vars", "Variables · each name with where its value comes from; mine over shared with Reset",
    () => rq({ tab: "Variables" }),
    [["Sources", "<p>§3.7, §3.17.8: my secret, mine for this environment, mine for every environment, shared. A badge where mine overrides shared, with Reset to shared.</p>"],
     ["Plain text", "<p>§3.12: values not marked secret are stored in plain text; the line under the table says so.</p>"]]);
  add("request", "r-after", "After response · set a variable and assertions, without code",
    () => rq({ tab: "After response", resp: "checks" }),
    [["Rules", "<p>§3.16: jq over status, headers, cookies and body, run on the server by the jq worker. Results show beside the response (Checks).</p>"]]);
  add("request", "r-docs", "Docs · the endpoint's description, schema and responses beside the request",
    () => rq({ tab: "Docs" }),
    [["Docs", "<p>The same plain text as the Docs view, for this endpoint.</p>"]]);
  add("request", "r-new", "An endpoint with nothing saved · a new request from the spec, and suggestions from my last responses",
    () => frame({ tab: "get", page: newRequestPage(), dirty: true, paneOpts: { sel: "ep-get" } }),
    [["New", "<p>§3.1: the first request of an endpoint is made when the person first edits it; until Save it is a preview.</p>"],
     ["Suggestions", "<p>§3.17.3: recent values of fields with the same name from my own last responses of this API, newest first; nothing from other people's data.</p>"]]);

  // 4 The response
  add("response", "s-sending", "Sending · Cancel drops the connection",
    () => rq({ tab: "Body", resp: "sending", send: "sending" }),
    [["Time", "<p>§3.8.3: connect 10 s, the whole call 30 s by default (at most 300 s, per request).</p>"]]);
  add("response", "s-json", "The response · status, time, size, checked against the spec, with the credential and environment used",
    () => rq({ tab: "Body", resp: "json" }),
    [["Header", "<p>§3.8.5: status, time, size, the spec check, and which environment and credential the server used.</p>"],
     ["Body", "<p>The JSON viewer with the jq Query bar (TSK-113), Find, Tree and Text, Copy and Save.</p>"]]);
  add("response", "s-use", "Any value · Use as variable, Use in a request, or open a link of the spec",
    () => rq({ tab: "Body", resp: "use" }),
    [["Values", "<p>§3.17.3: one click from a value: a variable (the name proposed from the key), a param or body field of another request, or the spec's <code>links</code>.</p>"]]);
  add("response", "s-mismatch", "The spec check · differences listed with their JSON path",
    () => rq({ name: "Bob's user", m: "GET", path: "/users/{id}", tag: "users", tab: "Params", resp: "mismatch", vals: { id: "usr_2041" }, moved: false }, { tab: "user" }),
    [["Check", "<p>§3.8.5: the status is one the endpoint declares, and the JSON body matches the schema; at most 100 differences.</p>"]]);
  add("response", "s-headers", "Headers", () => rq({ tab: "Body", resp: "headers" }), [["Headers", "<p>As received. A cookie's value is hidden like a secret.</p>"]]);
  add("response", "s-cookies", "Cookies · set by the response, and the cookie manager",
    () => rq({ tab: "Body", resp: "cookies" }),
    [["Jar", "<p>§3.16, OQ 24: per person, API and environment, in memory while the API is open; see, edit and delete.</p>"]]);
  add("response", "s-timeline", "Timeline · the path through the connection tree, timings, TLS, and the raw exchange",
    () => rq({ tab: "Body", resp: "timeline" }),
    [["Timeline", "<p>§3.16: the hops of the Reached from path, DNS, connect, TLS, first byte, the certificate, and the request and response as sent, with credentials and secret values as •••. Dynamic values show what they became.</p>"]]);
  add("response", "s-redirect", "A redirect · shown, not followed; Follow only under the base URL",
    () => rq({ name: "Receipt", m: "GET", path: "/payments/{paymentId}/receipt", vals: { paymentId: "pay_8Kd2mQ" }, tab: "Params", resp: "redirect" }),
    [["Redirects", "<p>§3.8.5: never followed by themselves. Follow sends a new GET, checked like any send, and only on the same origin under the base path.</p>"]]);
  add("response", "s-cut", "Over the limit and unencrypted · the body cut at 32 MiB on a plain HTTP API",
    () => rq({ name: "All invoices", m: "GET", path: "/invoices", tag: "legacy-billing", tab: "Params", resp: "cut", unenc: true }),
    [["Limits", "<p>§3.8.5: headers 256 KiB, body 32 MiB; past that the read stops and the response is marked Cut.</p>"], ["Unencrypted", "<p>OQ 4: the mark on the response and in the URL bar.</p>"]]);
  add("response", "s-hex", "Binary · shown as hex with Save, never rendered",
    () => rq({ name: "Statement PDF", m: "GET", path: "/accounts/{accountId}/statements/{id}", vals: { accountId: "acc_31F9", id: "st_11" }, tab: "Params", resp: "hex" }),
    [["Not rendered", "<p>§3.8.5, OQ 20 and 25: no HTML preview, images and PDFs as hex with Save.</p>"]]);

  // 5 What changed after a sync
  add("changes", "c-banner", "After a sync · the banner, the tree's marks, and a request whose body no longer fits",
    () => rq({ tab: "Body", marks: true, banner: syncBanner() }, { paneOpts: { marks: true, synced: true } }),
    [["Banner", "<p>§3.4: until the person opens the change list. The impact names their own requests (§3.17.6).</p>"],
     ["Body", "<p>§3.5: a property in the basis and gone is struck through; a retyped one is marked <i>the spec now expects integer</i>; a new required property is listed with Insert, never inserted by itself.</p>"]]);
  add("changes", "c-params", "After a sync · params: removed, kept and not sent; new and required, empty",
    () => rq({ tab: "Params", marks: true }, { paneOpts: { marks: true, synced: true } }),
    [["Rows", "<p>§3.5's table: new (empty, required, nothing sent), removed (kept, not sent unless <i>Send anyway</i>, OQ 9), retyped (sent, with the mark).</p>"]]);
  add("changes", "c-log", "The change log · breaking, other changes and additions, and which of my requests each touches",
    () => pg("changes", changesPage(), { paneOpts: { marks: true, synced: true } }),
    [["Breaking", "<p>§3.17.6: an endpoint removed, a required param or property added, a type changed, an enum value or media type removed, a security requirement added.</p>"],
     ["Versions", "<p>The last 20; who or what fetched each (<code>system:api-sync</code> for the background check).</p>"]]);
  add("changes", "c-compare", "The change log · two versions of an endpoint side by side",
    () => pg("changes", changesPage({ compare: true }), { paneOpts: { marks: true, synced: true } }),
    [["Compare", "<p>§3.17.6: any two versions, per endpoint.</p>"]]);
  add("changes", "c-toast", "A breaking version found in the background · the toast and the badge",
    () => pg("overview", overviewPage(), { overlay: specToast(), paneOpts: { connected: false, badge: true }, state: "Disconnected" }),
    [["Notification", "<p>§3.17.6, OQ 40: <code>ApiSpecChanged</code> on <code>app.events</code> to people who opened the API in the last 14 days; a badge and a toast, never email.</p>"]]);
  add("changes", "c-notin", "Not in the spec any more · kept, still sendable outside the spec, attach to another endpoint",
    () => frame({ tab: "close", page: notInSpecPage({ menu: true }), paneOpts: { sel: "notin", open: [], marks: true, synced: true }, tabs: ["card", "close"] }),
    [["Kept", "<p>§3.5 step 3: kept with its method and path, marked, still sendable as a request outside the spec; attach by hand, values move by field name.</p>"]]);
  add("changes", "c-moved", "Moved · found again by operationId; the renamed path param's value copied in one click",
    () => frame({ tab: "user", page: movedPage(), paneOpts: { open: ["users"], sel: "GET /users/{}", marks: true, synced: true } }),
    [["Moved", "<p>§3.5 step 2, OQ 10: the same <code>operationId</code> on exactly one endpoint.</p>"]]);

  // 6 Samples and deep links
  add("samples", "sm-list", "Samples of an endpoint · copy, copy link, delete (author or editor)",
    () => pg("samples", samplesPage(), { paneOpts: { sel: "samples" } }),
    [["Samples", "<p>§3.6: everyone who sees the API reads them; the author's name and date; matched to the spec like requests.</p>"]]);
  add("samples", "sm-copied", "Copied · a request of my own, \"(copy)\"",
    () => pg("samples", samplesPage({ copied: true }), { paneOpts: { sel: "samples" } }),
    [["Copy", "<p>§3.6: <i>&lt;sample&gt; (copy)</i>, then mine to edit.</p>"]]);
  add("samples", "sm-share", "Share · publish as sample, copy a link",
    () => rq({ tab: "Body" }, { overlay: shareMenu() }),
    [["Deep links", "<p>§3.17.5, OQ 37: a link to an API, endpoint, sample or my request; whoever may read the API opens it there.</p>"]]);
  add("samples", "sm-publish", "Publish as sample · what goes in and what is left out",
    () => rq({ tab: "Body" }, { overlay: publishDlg() }),
    [["Publish", "<p>§3.6, OQ 11: <code>api.write</code>. Secret variables as names; Authorization-like headers left out with this notice.</p>"]]);
  add("samples", "sm-linked", "Bob opens Carol's link · read-only, Copy to my requests",
    () => frame({ user: "bob", tab: "card", page: linkedPage() }),
    [["Read-only", "<p>OQ 37: it holds no secret (the detector ran when the link was made).</p>"]]);
  add("samples", "sm-empty", "No samples yet", () => pg("samples", samplesPage({ empty: true }), { paneOpts: { sel: "samples" } }), [["Empty", "<p>Says how to publish one.</p>"]]);

  // 7 Environments, credentials, secrets
  add("safety", "e-prod", "production · the red Send, the shield, the tab's band",
    () => rq({ name: "Delete test user", m: "DELETE", path: "/users/{id}", tag: "users", vals: { id: "42" }, tab: "Params", resp: "none", e: "prod" }, { tab: "del", tabs: ["card", "del"], paneOpts: { open: ["users"], sel: "" } }),
    [["Where you are", "<p>§3.17.2: the colour on the tab, the environment Select and the Send button, with the name beside it.</p>"]]);
  add("safety", "e-protected", "A write to a protected environment · one click in a dialog, checked by the server",
    () => rq({ name: "Delete test user", m: "DELETE", path: "/users/{id}", tag: "users", vals: { id: "42" }, tab: "Params", resp: "none", e: "prod" }, { tab: "del", tabs: ["card", "del"], overlay: protectedDlg(), paneOpts: { open: ["users"], sel: "" } }),
    [["Protected", "<p>OQ 36: a click, not typed text; <code>protectedConfirmed</code> is checked on the server, so a stale tab or a shortcut cannot skip it. DELETE elsewhere is an ordinary send (OQ 1).</p>"]]);
  add("safety", "e-secret", "The secret detector on Save · Move to a secret variable",
    () => rq({ tab: "Headers", secret: true }, { dirty: true }),
    [["Detector", "<p>§3.17.7: header names like Authorization, values starting with Bearer or Basic, JWTs, known prefixes, long random strings. A save warns; Move puts the value in my secret store and the field becomes <code>{{name}}</code>.</p>"]]);
  add("safety", "e-refused", "Publishing with a finding · refused until it is moved or kept on purpose",
    () => rq({ tab: "Headers", secret: true }, { overlay: publishDlg({ refused: true }) }),
    [["Publish, export", "<p>OQ 38: refused until each finding is moved or marked <i>not a secret</i>; that choice is audited.</p>"]]);
  add("safety", "e-login", "A login request · the token fetched and refreshed by the server",
    () => pg("overview", overviewPage({ user: "alice" }), { user: "alice", overlay: loginSheet(), paneOpts: { sel: "overview" } }),
    [["Login", "<p>§3.17.1, OQ 35: before a send when the token is missing or expires within 30 s, and once after a 401. In memory per person, API and environment; every login is a send in the audit log.</p>"]]);
  add("safety", "e-mine", "Auth · a login token in use, shown by where it comes from",
    () => rq({ tab: "Auth", login: true, cred: "login" }),
    [["Status", "<p><i>Token from login, refreshed 2 min ago</i>, as §3.17.1 words it.</p>"]]);
  add("safety", "e-setup", "Variables missing · the set-up list, and Send says what blocks it",
    () => rq({ tab: "Variables", setup: true, missing: true, send: "blocked", resp: "unknownvar" }),
    [["Set-up list", "<p>§3.17.8: each item a field to fill. A name found nowhere refuses the send and lists the names; never sent empty (§3.7).</p>"]]);

  // 8 Folders, history, code, import and export, drift, clean-up
  add("more", "f-folder", "A folder · auth that its requests inherit", () => pg("folder", folderPage()), [["Folders", "<p>§3.16: at most 4 levels; auth, headers, variables and rules inherited request → folder → API. Folder auth names credentials, never holds them.</p>"]]);
  add("more", "h-history", "History · my last sends, open or send again", () => pg("history", historyPage()), [["History", "<p>OQ 23: 200 per API, 30 days, credentials masked; bodies only when turned on (7 days).</p>"]]);
  add("more", "x-snippets", "Code · curl, HTTP, fetch, Python, Go, Java, C#", () => rq({ tab: "Body" }, { overlay: snippetsDlg() }), [["Snippets", "<p>§3.16: made in the browser from what it shows; <code>&lt;token&gt;</code> and <code>{{name}}</code> stay placeholders.</p>"]]);
  add("more", "x-import", "Import · Postman, Insomnia, Bruno, cURL, HAR, OpenAPI, Mightyconsole", () => pg("overview", overviewPage(), { overlay: importDlg() }), [["Import", "<p>§3.13, §3.16. A cURL can also be pasted into the URL field.</p>"]]);
  add("more", "x-import-done", "Import done · matched, kept, dropped, and secrets moved", () => pg("overview", overviewPage(), { overlay: importDlg({ result: true }) }), [["Result", "<p>Scripts and tests are dropped with a count (milestone 2). Secrets found go to the store.</p>"]]);
  add("more", "x-export", "Export · Postman or Mightyconsole, never secrets", () => pg("overview", overviewPage(), { overlay: exportDlg() }), [["Export", "<p>§3.13: my requests and, if asked, the samples.</p>"]]);
  add("more", "d-drift", "The drift report · where the API differs from its spec", () => pg("drift", driftPage()), [["Drift", "<p>§3.17.9, OQ 39: endpoint, status, JSON path, kind, count, first and last seen; every reader sees it; Copy report as Markdown for the backend team.</p>"]]);
  add("more", "o-cleanup", "Clean up · not in the spec any more, or not opened for 90 days", () => pg("cleanup", cleanupPage()), [["Clean up", "<p>§3.17.4: delete in bulk; only my own requests.</p>"]]);
  add("more", "o-twin", "Save as · the same request already exists", () => rq({ tab: "Body" }, { overlay: twinDlg() }), [["Twin", "<p>§3.17.4: offers to open the one I have.</p>"]]);

  // 9 Roles and states
  add("states", "st-viewer-post", "Bob, viewer · Send off for POST, with the reason",
    () => rq({ tab: "Body", user: "bob", resp: "none" }, { user: "bob" }),
    [["Viewer", "<p>§3.10: <code>api.read</code> sends GET, HEAD and OPTIONS; POST, PUT, PATCH and DELETE need <code>api.write</code>. Bob keeps his own requests, settings and credentials (completeness exceptions).</p>"]]);
  add("states", "st-viewer-get", "Bob, viewer · a GET is sent", () => rq({ name: "Last payment", m: "GET", path: "/payments/{paymentId}", vals: { paymentId: "pay_8Kd2mQ" }, tab: "Params", user: "bob", resp: "json" }, { user: "bob", tab: "get" }), [["GET", "<p><code>api.send.read</code>.</p>"]]);
  add("states", "st-viewer-share", "Bob, viewer · Publish as sample off", () => rq({ tab: "Body", user: "bob", resp: "none" }, { user: "bob", overlay: shareMenu("bob") }), [["Samples", "<p>OQ 11: publishing needs <code>api.write</code>; copying does not.</p>"]]);
  add("states", "st-noaccess", "Finn · no access to the API", () => frame({ user: "finn", tab: "overview", tabs: ["overview"], page: statePage("noaccess"), paneOpts: { connected: false }, state: "Disconnected" }), [["Refusal", "<p>The DOC-27 words, with Copy access request.</p>"]]);
  add("states", "st-loading", "Loading", () => frame({ page: statePage("loading") }), [["Loading", "<p>Skeletons while <code>api.connect</code> and the request load.</p>"]]);
  add("states", "st-firstsync", "No spec yet · the first sync", () => pg("overview", statePage("firstsync"), { tabs: ["overview"], paneOpts: { first: true } }), [["First", "<p>Right after adding the API.</p>"]]);
  add("states", "st-syncfail", "Sync failed · the old copy is kept", () => pg("overview", overviewPage({ failed: true, servers: false }), { paneOpts: { sel: "overview" } }), [["Failure", "<p>§3.4: unreachable, refused, not a spec, over a limit: the current copy stays, with when it was taken.</p>"]]);
  add("states", "st-servers", "The spec lists new servers · Alice may add one as an environment", () => pg("overview", overviewPage({ servers: true, user: "alice" }), { user: "alice", paneOpts: { sel: "overview" } }), [["Never adopted", "<p>§3.4, §3.9.2: editors see the action; others see the same line as information.</p>"]]);
  add("states", "st-unreachable", "Errors · the target did not answer", () => rq({ tab: "Body", resp: "unreachable" }), [["Where", "<p>The path drawn with the failing hop.</p>"]]);
  add("states", "st-hop", "Errors · a hop of the Reached from line failed", () => rq({ tab: "Body", resp: "hop" }), [["Hop", "<p>DOC-29: the request did not leave the server.</p>"]]);
  add("states", "st-policy", "Errors · refused by the outbound policy", () => rq({ tab: "Body", resp: "policy" }), [["Policy", "<p>DOC-25 OQ 27.</p>"]]);
  add("states", "st-tls", "Errors · the certificate is not trusted", () => rq({ tab: "Body", resp: "tls" }), [["TLS", "<p>Pin the CA; no skip (OQ 21).</p>"]]);
  add("states", "st-loopback", "Errors · this server's own machine", () => rq({ tab: "Body", resp: "loopback" }), [["Loopback", "<p>OQ 2.</p>"]]);
  add("states", "st-limit", "Errors · over the send budget", () => rq({ tab: "Body", resp: "limit" }), [["Budget", "<p>§3.9.5: 120 a minute per person; 4 in flight per person and API.</p>"]]);

  // ---------- Review sheet ----------
  const PARTS = [
    ["add", "1 · Add an API", "From a Swagger UI link to the spec, its environments and credentials"],
    ["api", "2 · The API", "The endpoint tree, the API's page, search and the docs view"],
    ["request", "3 · The request editor", "Params, body, auth, headers, variables and rules, each person's own"],
    ["response", "4 · The response", "Shown as data, checked against the spec, with its timeline and cookies"],
    ["changes", "5 · What changed after a sync", "The banner, the change log, and the values that no longer fit"],
    ["samples", "6 · Samples and links", "Shared by copy; deep links open read-only"],
    ["safety", "7 · Environments, credentials and secrets", "Where you are, protected sends, login tokens, the secret detector, the set-up list"],
    ["more", "8 · Folders, history, code, import, drift, clean-up", "The rest of milestone 1"],
    ["states", "9 · Roles and states", "Viewer and no access; loading, empty, failed sync and send errors"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk229api-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk229api-" + k, v); } catch { /* storage off */ } };
  const state = { theme: params.get("theme") ?? read("theme", "auto"), density: params.get("density") ?? read("density", "comfortable"), lang: params.get("lang") ?? read("lang", "en") };
  const solo = params.get("solo");

  function render() {
    LANG = state.lang === "vi" ? "vi" : "en";
    MISSING.clear();
    const host = document.getElementById("parts");
    host.innerHTML = PARTS.map(([k, eyebrow, lead]) => {
      const items = SCREENS.filter((s) => s.part === k && (!solo || s.id === solo));
      if (solo && !items.length) return "";
      return `<section class="part${solo ? " solo-host" : ""}" id="part-${k}">${solo ? "" : `<div class="part-head"><p class="eyebrow">${eyebrow}</p><h2 class="s">${lead}</h2></div>`}
        ${items.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}<div class="frame-wrap"><div class="frame-scale">${s.html()}</div></div>${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#questions">Open questions</a>';
    // Self-check for the translation: every string a frame drew in Vietnamese has an entry.
    if (LANG === "vi" && MISSING.size) console.warn("api-client mockup: no Vietnamese for", JSON.stringify([...MISSING]));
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
    fit();
  }
  function fit() {
    document.querySelectorAll(".frame-wrap").forEach((w) => {
      const s = solo ? 1 : Math.min(1, w.clientWidth / 1440);
      w.firstElementChild.style.transform = `scale(${s})`;
      w.style.height = 900 * s + "px";
    });
  }
  document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state[seg.dataset.ctl] = b.dataset.v;
    write(seg.dataset.ctl, b.dataset.v);
    if (seg.dataset.ctl === "lang") render(); else apply();
  }));

  if (solo) document.body.classList.add("solo");
  mq.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", fit);
  render();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
