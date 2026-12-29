// The functions a PAC file may call (DOC-23 §4.7), as Netscape described them and browsers have
// them. `ask` looks up a name at the server; the file can reach nothing else. Times are UTC: the
// sandbox has no time zone.
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

const number = (ip) => {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip))?.slice(1).map(Number);
  return parts?.every((n) => n < 256) ? parts.reduce((all, n) => all * 256 + n, 0) >>> 0 : null;
};
const without = (args) => (args.at(-1) === "GMT" ? args.slice(0, -1) : args);
/** Whether `now` is from `first` to `last`, also around the end of a week or a day. */
const between = (first, now, last) => (first <= last ? first <= now && now <= last : now >= first || now <= last);

/** Puts the functions where the file finds them. `myIp` is this server's address. */
export function install(ask, myIp) {
  const dnsResolve = (host) => (number(host) === null ? ask({ type: "resolve", name: String(host) }) : String(host));
  Object.assign(globalThis, {
    dnsResolve,
    myIpAddress: () => myIp,
    isResolvable: (host) => dnsResolve(host) !== null,
    isPlainHostName: (host) => !String(host).includes("."),
    dnsDomainIs: (host, domain) => String(host).toLowerCase().endsWith(String(domain).toLowerCase()),
    localHostOrDomainIs: (host, name) => {
      const [h, n] = [String(host).toLowerCase(), String(name).toLowerCase()];
      return h === n || (!h.includes(".") && n.startsWith(`${h}.`));
    },
    dnsDomainLevels: (host) => String(host).split(".").length - 1,
    convert_addr: (ip) => number(ip) ?? 0,
    isInNet: (host, net, mask) => {
      const [ip, n, m] = [number(dnsResolve(host)), number(net), number(mask)];
      return ip !== null && n !== null && m !== null && (ip & m) >>> 0 === (n & m) >>> 0;
    },
    shExpMatch: (text, pattern) => {
      const source = String(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".");
      return new RegExp(`^${source}$`, "s").test(String(text));
    },
    weekdayRange: (...all) => {
      const [first, last = first] = without(all).map((d) => DAYS.indexOf(d));
      return first >= 0 && last >= 0 && between(first, new Date().getUTCDay(), last);
    },
    dateRange: (...all) => {
      const args = without(all);
      const now = new Date();
      // A day, a month or a year, or two dates of the same parts.
      const read = (parts) => parts.map((p) => (typeof p === "string" ? { of: "m", n: MONTHS.indexOf(p) } : p > 31 ? { of: "y", n: p } : { of: "d", n: p }));
      const today = { d: now.getUTCDate(), m: now.getUTCMonth(), y: now.getUTCFullYear() };
      const value = (parts, at) => ["y", "m", "d"].reduce((sum, of) => (parts.some((p) => p.of === of) ? sum * 10000 + at(of) : sum), 0);
      const half = args.length === 1 ? 1 : args.length / 2;
      const [first, last] = [read(args.slice(0, half)), read(args.slice(-half))];
      const of = (parts) => value(parts, (kind) => parts.find((p) => p.of === kind).n);
      return between(of(first), value(first, (kind) => today[kind]), of(last));
    },
    timeRange: (...all) => {
      const args = without(all).map(Number);
      const now = new Date();
      const half = args.length === 1 ? 1 : args.length / 2;
      const at = (parts) => parts.reduce((sum, n) => sum * 60 + n, 0);
      // As precise as the arguments are: up to 17 is until 17:59:59, as in browsers.
      const today = [now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds()].slice(0, half);
      return between(at(args.slice(0, half)), at(today), at(args.slice(-half)));
    },
    alert: () => {},
  });
}
