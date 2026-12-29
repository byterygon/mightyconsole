// Postman's `pm` on the worker's `host` (DOC-39 §4). The server reads every message as untrusted, so
// nothing here is a security check: what a script may send, read or change is decided there.
//
// `host.input` is JSON: { event, request, response?, scopes: { environment, inherited, shared,
// collection, folders, api, globals, data, local }, cookies, info }. A variable's change is told at once, so it stays when the script
// fails later; the changed request goes back in the `done` message.
import { modules } from "./modules.js";
import { install } from "./pac.js";

const { chai, lodash, ajv: Ajv, tv4 } = modules;
let host;
const say = (message) => host.write(JSON.stringify(message));
const ask = (message) => {
  say(message);
  const { answer, error } = JSON.parse(host.read());
  if (error !== undefined) throw new Error(error);
  return answer;
};
const lineOf = (stack) => Number(/script\.js:(\d+)/.exec(stack ?? "")?.[1]) || null;
const words = (error) => (error instanceof Error ? (error.name === "Error" ? error.message : `${error.name}: ${error.message}`) : String(error));

// console ------------------------------------------------------------------------------------
const shown = (value) => {
  if (typeof value === "string") return value;
  if (value instanceof Error) return words(value);
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint" || value === undefined) return String(value);
  const seen = [];
  return JSON.stringify(
    value,
    function (_, v) {
      if (typeof v === "bigint") return String(v);
      if (typeof v !== "object" || v === null) return v;
      while (seen.length > 0 && seen.at(-1) !== this) seen.pop();
      if (seen.includes(v)) return "[circular]";
      seen.push(v);
      return v;
    },
    2,
  );
};
const log = (level) => (...values) => say({ type: "log", level, text: values.map(shown).join(" "), line: lineOf(new Error().stack) });
const console = { log: log("log"), info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug"), clear: () => say({ type: "clear" }) };
globalThis.console = console;

// Timers: the engine has none. They fire in order once the script itself has run; the server does the
// waiting, within the send's time.
const timers = new Map();
let timerId = 0;
const timer = (repeat) => (run, ms = 0, ...args) => {
  const every = Math.max(repeat ? 1 : 0, Number(ms) || 0);
  timers.set(++timerId, { at: Date.now() + every, every: repeat ? every : undefined, run, args });
  return timerId;
};
Object.assign(globalThis, {
  setTimeout: timer(false),
  setInterval: timer(true),
  setImmediate: (run, ...args) => globalThis.setTimeout(run, 0, ...args),
  clearTimeout: (id) => void timers.delete(id),
  clearInterval: (id) => void timers.delete(id),
  clearImmediate: (id) => void timers.delete(id),
});

// Lists of name and value -------------------------------------------------------------------
class PropertyList {
  constructor(items, { ignoreCase = false } = {}) {
    this.members = items.map((item) => ({ ...item }));
    Object.defineProperty(this, "same", { value: (a, b) => (ignoreCase ? String(a).toLowerCase() === String(b).toLowerCase() : a === b) });
  }
  static pair(item, value) {
    if (typeof item !== "string") return { ...item, key: String(item.key ?? item.name), value: String(item.value ?? "") };
    if (value !== undefined) return { key: item, value: String(value) };
    const [, key, rest] = /^([^:=]*)[:=]?\s*(.*)$/s.exec(item);
    return { key: key.trim(), value: rest };
  }
  one(key) { return this.members.findLast((m) => this.same(m.key, key)); }
  get(key) { return this.one(key)?.value; }
  has(key, value) { return this.members.some((m) => this.same(m.key, key) && (value === undefined || m.value === value)); }
  add(item, value) { this.members.push(PropertyList.pair(item, value)); }
  append(item) { this.add(item); }
  upsert(item, value) {
    const pair = PropertyList.pair(item, value);
    const old = this.one(pair.key);
    if (old) Object.assign(old, pair);
    else this.members.push(pair);
  }
  remove(which) {
    const gone = typeof which === "function" ? which : (m) => this.same(m.key, typeof which === "string" ? which : which?.key);
    this.members = this.members.filter((m) => !gone(m));
  }
  clear() { this.members = []; }
  count() { return this.members.length; }
  all() { return this.members; }
  idx(i) { return this.members[i]; }
  each(run) { this.members.forEach((m) => run(m)); }
  map(run) { return this.members.map((m) => run(m)); }
  filter(run) { return this.members.filter((m) => run(m)); }
  find(run) { return this.members.find((m) => run(m)); }
  reduce(run, from) { return this.members.reduce(run, from); }
  toObject() { return Object.fromEntries(this.members.map((m) => [m.key, m.value])); }
  toJSON() { return this.members; }
  [Symbol.iterator]() { return this.members[Symbol.iterator](); }
}

// The request --------------------------------------------------------------------------------
class RequestUrl {
  constructor(text) { this.update(text); }
  update(url) {
    const text = String(url);
    const [, before, query, hash = ""] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(text);
    this.before = before;
    this.hash = hash;
    this.query = new PropertyList((query ? query.split("&") : []).map((part) => {
      const at = part.indexOf("=");
      return at < 0 ? { key: part, value: null } : { key: part.slice(0, at), value: part.slice(at + 1) };
    }));
  }
  get protocol() { return /^([a-z][a-z0-9+.-]*):\/\//i.exec(this.before)?.[1]; }
  get host() { return this.getHost().split("."); }
  get path() { return this.getPath().split("/").slice(1); }
  getHost() { return this.before.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0].replace(/:\d+$/, ""); }
  getPath() { return /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/]*(\/.*)?$/is.exec(this.before)?.[1] ?? "/"; }
  getQueryString() { return this.query.map((q) => (q.value === null ? q.key : `${q.key}=${q.value}`)).join("&"); }
  getPathWithQuery() { const q = this.getQueryString(); return this.getPath() + (q && `?${q}`); }
  addQueryParams(params) { for (const p of typeof params === "string" ? new RequestUrl(`?${params}`).query : [params].flat()) this.query.add(p); }
  removeQueryParams(params) { for (const p of [params].flat()) this.query.remove(p); }
  toString() { const q = this.getQueryString(); return this.before + (q && `?${q}`) + this.hash; }
  toJSON() { return this.toString(); }
}

class RequestBody {
  constructor(body) { this.update(body ?? {}); }
  update(body) {
    const from = typeof body === "string" ? { mode: "raw", raw: body } : body;
    this.mode = from.mode;
    this.raw = from.raw;
    this.urlencoded = from.urlencoded && new PropertyList([...from.urlencoded]);
    this.formdata = from.formdata && new PropertyList([...from.formdata]);
    this.graphql = from.graphql;
  }
  isEmpty() { return !this.mode || !(this.raw || this.graphql || this.urlencoded?.count() || this.formdata?.count()); }
  toString() { return this.mode === "urlencoded" ? this.urlencoded.map((m) => `${m.key}=${m.value}`).join("&") : (this.raw ?? ""); }
}

class Request {
  constructor({ method = "GET", url, headers, header, body }) {
    this.method = method;
    const parsed = new RequestUrl(url);
    Object.defineProperty(this, "url", { enumerable: true, get: () => parsed, set: (to) => parsed.update(to) });
    const given = headers ?? header ?? [];
    this.headers = new PropertyList((Array.isArray(given) ? given : Object.entries(given).map(([key, value]) => ({ key, value }))).map((h) => PropertyList.pair(h)), { ignoreCase: true });
    this.body = new RequestBody(body);
  }
  addHeader(header) { this.headers.add(header); }
  removeHeader(name) { this.headers.remove(name); }
  upsertHeader(header) { this.headers.upsert(header); }
  getHeaders() { return this.headers.toObject(); }
  addQueryParams(params) { this.url.addQueryParams(params); }
  removeQueryParams(params) { this.url.removeQueryParams(params); }
}

// Responses, and their words in assertions ---------------------------------------------------
class Response {
  #text;
  #problem;
  constructor({ code, status, headers, body, bodyError, timeMs, size }) {
    Object.assign(this, { code, status, responseTime: timeMs, responseSize: size });
    this.headers = new PropertyList(headers, { ignoreCase: true });
    this.#text = body;
    this.#problem = bodyError;
  }
  reason() { return this.status; }
  text() {
    if (this.#problem) throw new Error(this.#problem);
    return this.#text;
  }
  json(reviver) { return JSON.parse(this.text().replace(/^\uFEFF/, ""), reviver); }
  get to() { return chai.expect(this).to; }
}

const CLASSES = { info: 1, success: 2, redirection: 3, clientError: 4, serverError: 5 };
const CODES = { accepted: 202, badRequest: 400, unauthorized: 401, unauthorised: 401, forbidden: 403, notFound: 404, notAcceptable: 406, rateLimited: 429 };
chai.use(({ Assertion }, { flag }) => {
  const is = (name, holds, expected) =>
    Assertion.addProperty(name, function () {
      const response = flag(this, "object");
      this.assert(holds(response.code), `expected response to be ${expected} but got ${response.code}`, `expected response not to be ${expected}`);
    });
  for (const [name, first] of Object.entries(CLASSES)) is(name, (code) => Math.floor(code / 100) === first, `${first}XX`);
  for (const [name, wanted] of Object.entries(CODES)) is(name, (code) => code === wanted, String(wanted));
  is("error", (code) => code >= 400, "4XX or 5XX");
  // `ok` stays Chai's own for anything but a response.
  Assertion.overwriteProperty("ok", (original) => function () {
    const response = flag(this, "object");
    if (!(response instanceof Response)) return original.call(this);
    this.assert(Math.floor(response.code / 100) === 2, `expected response to be 2XX but got ${response.code}`, "expected response not to be 2XX");
  });
  const has = (name, check) => Assertion.addMethod(name, function (...args) { check.call(this, flag(this, "object"), ...args); });
  has("status", function (response, wanted) {
    const actual = typeof wanted === "number" ? response.code : response.status;
    this.assert(actual === wanted, `expected response to have status ${typeof wanted === "number" ? "code" : "reason"} ${JSON.stringify(wanted)} but got ${JSON.stringify(actual)}`, `expected response not to have status ${JSON.stringify(wanted)}`);
  });
  has("header", function (response, name, value) {
    const ok = value === undefined || arguments.length < 3 ? response.headers.has(name) : response.headers.has(name, String(value));
    this.assert(ok, `expected response to have header '${name}'${value === undefined ? "" : ` with the value '${value}' but got '${response.headers.get(name)}'`}`, `expected response not to have header '${name}'`);
  });
  has("body", function (response, wanted) {
    const text = response.text();
    const ok = wanted === undefined ? text !== "" : wanted instanceof RegExp ? wanted.test(text) : typeof wanted === "object" ? lodash.isEqual(response.json(), wanted) : text === wanted;
    this.assert(ok, wanted === undefined ? "expected response to have content in its body" : `expected response body to equal ${shown(wanted)} but got ${text.slice(0, 200)}`, "expected response body to be different");
  });
  has("jsonBody", function (response, path, value) {
    let json;
    try { json = response.json(); } catch (error) { this.assert(false, `expected response body to be JSON: ${words(error)}`, ""); return; }
    if (path === undefined) return;
    if (typeof path === "object") { this.assert(lodash.isEqual(json, path), `expected response body to equal ${shown(path)}`, "expected response body to be different"); return; }
    const ok = value === undefined ? lodash.has(json, path) : lodash.isEqual(lodash.get(json, path), value);
    this.assert(ok, `expected response body to have ${path}${value === undefined ? "" : ` equal to ${shown(value)} but got ${shown(lodash.get(json, path))}`}`, `expected response body not to have ${path}`);
  });
  has("jsonSchema", function (subject, schema, options) {
    const validator = new Ajv({ allErrors: true, logger: false, ...options });
    const ok = validator.validate(schema, subject instanceof Response ? subject.json() : subject);
    this.assert(ok, `expected data to satisfy the schema but found: ${validator.errorsText()}`, "expected data not to satisfy the schema");
  });
});

// Variables ----------------------------------------------------------------------------------
const NAME = /\{\{([^{}]+)\}\}/g;
/** A value as the server keeps it: a number, true or false and JSON keep their type. */
const kept = (value) => {
  if (value === undefined || value === null) return "";
  return typeof value === "object" || typeof value === "boolean" || Number.isFinite(value) ? value : String(value);
};
const written = (value) => (typeof value === "object" && value !== null ? JSON.stringify(value) : value);
class Scope {
  #values;
  #scope;
  #under;
  /** `under`: what is read where the person has none of their own. */
  constructor(scope, values, under) { this.#scope = scope; this.#values = new Map(Object.entries(values ?? {})); this.#under = new Map(Object.entries(under ?? {})); }
  has(name) { return this.#values.has(name) || this.#under.has(name); }
  get(name) { return this.#values.has(name) ? this.#values.get(name) : this.#under.get(name); }
  set(name, value) {
    if (this.#scope === "data") throw new Error("pm.iterationData is read only");
    ask({ type: "set", scope: this.#scope, name: String(name), value: kept(value) });
    this.#values.set(String(name), value);
  }
  unset(name) {
    if (this.#scope === "data") throw new Error("pm.iterationData is read only");
    if (!this.#values.has(name)) return;
    ask({ type: "set", scope: this.#scope, name: String(name), value: null });
    this.#values.delete(name);
  }
  clear() { for (const name of [...this.#values.keys()]) this.unset(name); }
  toObject() { return { ...Object.fromEntries(this.#under), ...Object.fromEntries(this.#values) }; }
  toJSON() { return this.toObject(); }
  replaceIn(template) { return replaceIn(template, (name) => this.get(name)); }
  /** Without the shared values. */
  static own(scope) { return { has: (name) => scope.#values.has(name), get: (name) => scope.#values.get(name), toObject: () => Object.fromEntries(scope.#values) }; }
}
const replaceIn = (template, read) => {
  if (typeof template === "object" && template !== null) return JSON.parse(replaceIn(JSON.stringify(template), read));
  return typeof template === "string" ? template.replace(NAME, (all, name) => (name.startsWith("$") ? dynamic(name) : written(read(name))) ?? all) : template;
};
const dynamic = (name) => ask({ type: "dynamic", name });
class Skipped extends Error {}

/** Makes `pm` for one script and returns what the engine calls when the script has nothing left to do:
 * it runs the next timer and returns true, or reports the script's result and returns false. Called
 * with the error a script ended with, it returns true when that is no error. */
globalThis.start = (theirs) => {
host = theirs;
const input = JSON.parse(host.input);
if (input.pac) {
  // A PAC file and not a script: it gets its own functions, and its answer is the result.
  install(ask, input.pac.myIp);
  return (error) => {
    if (error !== undefined) return false;
    // By name: the file may also declare it with `const`.
    if (typeof FindProxyForURL !== "function") throw new Error("the file has no function FindProxyForURL");
    say({ type: "done", result: FindProxyForURL(input.pac.url, input.pac.host) ?? null });
    return false;
  };
}
const environment = new Scope("environment", input.scopes.environment, { ...input.scopes.shared, ...input.scopes.inherited });
const collection = new Scope("collection", input.scopes.collection);
const iterationData = new Scope("data", input.scopes.data);
const local = new Scope("local", input.scopes.local);
const [inherited, folders, shared, api] = ["inherited", "folders", "shared", "api"].map((name) => new Scope("data", input.scopes[name]));
// Mine for all my APIs; reads mine for this API too, where scripts kept their globals before.
const globals = new Scope("global", input.scopes.globals, input.scopes.collection);
// DOC-40 §4.1, as the server fills in a request.
const order = [local, iterationData, Scope.own(environment), inherited, collection, folders, shared, api, Scope.own(globals)];
const variables = {
  has: (name) => order.some((s) => s.has(name)),
  get: (name) => order.find((s) => s.has(name))?.get(name),
  set: (name, value) => local.set(name, value),
  unset: (name) => local.unset(name),
  clear: () => local.clear(),
  toObject: () => Object.assign({}, ...order.toReversed().map((s) => s.toObject())),
  toJSON: () => variables.toObject(),
  replaceIn: (template) => replaceIn(template, variables.get),
};

// Tests --------------------------------------------------------------------------------------
const report = (name, outcome, error) => say({ type: "test", name: String(name), outcome, ...(error === undefined ? {} : { error: words(error), line: lineOf(error?.stack) }) });
const test = (name, run) => {
  const passed = () => report(name, "passed");
  const failed = (error) => report(name, "failed", error ?? new Error("failed"));
  try {
    const result = run.length > 0 ? new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve()))) : run();
    if (typeof result?.then === "function") Promise.resolve(result).then(passed, failed);
    else passed();
  } catch (error) {
    failed(error);
  }
  return pm;
};
test.skip = (name) => { report(name, "skipped"); return pm; };
test.index = () => 0;

// Requests a script makes --------------------------------------------------------------------
const plain = (request) => ({ method: request.method, url: request.url.toString(), headers: request.headers.all().filter((h) => !h.disabled).map(({ key, value }) => ({ key, value })), body: request.body.isEmpty() ? null : { mode: request.body.mode, raw: request.body.raw, urlencoded: request.body.urlencoded, formdata: request.body.formdata, graphql: request.body.graphql } });
const sendRequest = (request, done) => {
  let answer;
  let failure = null;
  try {
    const wanted = request instanceof Request ? request : new Request(typeof request === "string" ? { url: request } : request);
    answer = new Response(ask({ type: "send", request: plain(wanted) }));
  } catch (error) {
    failure = error;
  }
  if (typeof done === "function") {
    Promise.resolve().then(() => done(failure, answer));
    return undefined;
  }
  return failure ? Promise.reject(failure) : Promise.resolve(answer);
};

// pm -----------------------------------------------------------------------------------------
const request = new Request(input.request);
const response = input.response && new Response(input.response);
let skip = false;
let next;
const cookies = new PropertyList((input.cookies ?? []).map(({ name, value }) => ({ key: name, value })));
const jar = () => {
  const call = (action) => (url, ...rest) => {
    const done = typeof rest.at(-1) === "function" ? rest.pop() : undefined;
    let result;
    let failure = null;
    try { result = ask({ type: "cookies", action, url: String(url), args: rest }); } catch (error) { failure = error; }
    if (done) { Promise.resolve().then(() => done(failure, result)); return undefined; }
    return failure ? Promise.reject(failure) : Promise.resolve(result);
  };
  return { get: call("get"), getAll: call("getAll"), set: call("set"), unset: call("unset"), clear: call("clear") };
};
const missing = (name) => () => { throw new Error(`${name} is not available in Mightyconsole`); };
const setNextRequest = (name) => {
  next = { name: name === null ? null : String(name) };
  if (!input.info.run) console.info("setNextRequest does nothing outside a run");
};
const pm = {
  info: { eventName: input.event, iteration: input.info.iteration ?? 0, iterationCount: input.info.iterationCount ?? 1, requestName: input.info.requestName, requestId: input.info.requestId },
  test,
  expect: Object.assign((value, message) => chai.expect(value, message), { fail: chai.expect.fail }),
  request,
  environment,
  collectionVariables: collection,
  globals,
  iterationData,
  variables,
  cookies: Object.assign(cookies, { jar }),
  sendRequest,
  execution: {
    skipRequest: () => {
      if (input.event !== "prerequest") throw new Error("pm.execution.skipRequest works only before the request");
      skip = true;
      finish();
      throw new Skipped();
    },
    setNextRequest,
    location: Object.assign([...(input.info.location ?? [])], { current: input.info.location?.at(-1) }),
  },
};
if (response) pm.response = response;
for (const name of ["vault", "visualizer", "require", "mock", "message", "state", "datasets"]) Object.defineProperty(pm, name, { get: missing(`pm.${name}`) });
Object.defineProperty(pm.execution, "runRequest", { get: missing("pm.execution.runRequest") });

// The older names ----------------------------------------------------------------------------
const tests = {};
const xml2Json = (text) => { let json; modules.xml2js.parseString(text, { explicitArray: false, async: false }, (_, value) => { json = value; }); return json; };
const pair = (scope) => ({ get: (n) => scope.get(n), set: (n, v) => scope.set(n, v), clear: (n) => scope.unset(n), all: () => scope.clear() });
const [env, all] = [pair(environment), pair(globals)];
Object.assign(globalThis, {
  pm,
  tests,
  xml2Json,
  tv4,
  _: lodash,
  CryptoJS: modules["crypto-js"],
  cheerio: modules.cheerio,
  environment: environment.toObject(),
  globals: globals.toObject(),
  data: iterationData.toObject(),
  iteration: pm.info.iteration,
  request: { method: request.method, url: request.url.toString(), headers: request.headers.toObject(), data: request.body.toString() },
  postman: {
    setEnvironmentVariable: env.set, getEnvironmentVariable: env.get, clearEnvironmentVariable: env.clear, clearEnvironmentVariables: env.all,
    setGlobalVariable: all.set, getGlobalVariable: all.get, clearGlobalVariable: all.clear, clearGlobalVariables: all.all,
    setNextRequest,
    getResponseHeader: (name) => response?.headers.get(name),
    getResponseCookie: (name) => cookies.get(name),
  },
  require: (name) => {
    const module = Object.hasOwn(modules, name) ? modules[name] : undefined;
    if (module === undefined) throw new Error(`the module '${name}' is not available in Mightyconsole`);
    return module;
  },
});
if (response) {
  Object.assign(globalThis, {
    responseBody: input.response.body ?? "",
    responseCode: { code: response.code, name: response.status, detail: "" },
    responseHeaders: response.headers.toObject(),
    responseTime: response.responseTime,
    responseCookies: input.cookies ?? [],
  });
}

// The end ------------------------------------------------------------------------------------
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  for (const [name, passed] of Object.entries(tests)) report(name, passed ? "passed" : "failed");
  say({ type: "done", result: { request: input.event === "prerequest" ? plain(request) : null, skip, next: next ?? null } });
};
return (error) => {
  if (error !== undefined) return error instanceof Skipped;
  const [id, next] = [...timers].reduce((a, b) => (b[1].at < a[1].at ? b : a), [0, { at: Infinity }]);
  if (id === 0) {
    finish();
    return false;
  }
  const ms = next.at - Date.now();
  if (ms > 0) ask({ type: "wait", ms });
  if (next.every === undefined) timers.delete(id);
  else next.at = Date.now() + next.every;
  next.run(...next.args);
  return true;
};
};
