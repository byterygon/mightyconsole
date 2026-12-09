// The Workflows and Activities lists' paging by token (Open question 45 (i)): tokens[i] fetches page
// i + 1, Previous reuses the tokens already seen, and there is no jump to page n, which the
// visibility API cannot do. The page, its tokens and the rows per page are kept with the tab's step,
// so Back from a row shows the same page, read again (TSK-220).
import { useCallback, useEffect, useRef, useState } from "react";
import { recall, remember, useStepScroll } from "@/app/step-memory";
import type { DescribedError, TabProps } from "../types";

interface Kept {
  namespace: string;
  query: string;
  pageSize: number;
  page: number;
  tokens: (string | null)[];
}

interface Ask {
  connId: string;
  namespace: string;
  query: string;
}

export function useTokenPages<Row>(options: {
  tab: TabProps["tab"];
  connId: string | null;
  namespace: string;
  query: string;
  /** The profile's rows per page. */
  defaultPageSize: number;
  note: TabProps["note"];
  list(input: Ask & { pageSize: number; nextPageToken: string | null }): Promise<{ executions: Row[]; nextPageToken?: string | null }>;
  /** The total, `null` when the server does not count. */
  count(input: Ask): Promise<number | null>;
  /** Rows that reached the table. */
  onRows?(rows: Row[], namespace: string, query: string): void;
}) {
  const { tab, connId, namespace, query } = options;
  const latest = useRef(options);
  latest.current = options;
  const [rows, setRows] = useState<Row[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const tokens = useRef<(string | null)[]>([null]);
  const [error, setError] = useState<DescribedError | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  // A response that arrives after a newer request started is dropped.
  const generation = useRef(0);
  // A page is being fetched by hand; an auto refresh then waits for the next tick (TSK-223).
  const busy = useRef(false);
  const invalidNow = useRef(false);
  // Rows per page: the profile's setting, changed for this tab from the footer.
  const [pageSize, setPageSize] = useState(() => recall<Kept>(tab).pageSize ?? options.defaultPageSize);
  // A step of the mounted list (Back between two queries) brings its rows per page.
  useEffect(() => {
    const kept = recall<Kept>(latest.current.tab).pageSize;
    if (kept !== undefined) setPageSize(kept);
  }, [tab.params]);

  const shown = (result: { executions: Row[]; nextPageToken?: string | null }, ns: string, q: string, target: number, seen: (string | null)[]) => {
    setRows(result.executions);
    setNext(result.nextPageToken ?? null);
    tokens.current = seen;
    if (result.nextPageToken) tokens.current[target] = result.nextPageToken;
    setPage(target);
    const { tab: step, onRows } = latest.current;
    onRows?.(result.executions, ns, q);
    // Another page starts at the top.
    remember(step, { ...(recall<Kept>(step).page === target ? {} : { scrollTop: 0 }), namespace: ns, query: q, pageSize, page: target, tokens: tokens.current });
  };

  /**
   * Page 1 and the count, or the page a step was left on, with the tokens that led there. A `quiet`
   * load (auto refresh) shows no loading state, keeps the rows and the page when it fails, throws
   * its error, and never makes a newer manual load stale.
   */
  const load = useCallback(
    async (ns: string, q: string, target = 1, seen: (string | null)[] = [null], quiet = false): Promise<void> => {
      if (connId === null) return;
      const mine = quiet ? generation.current : ++generation.current;
      if (!quiet) {
        busy.current = true;
        setLoading(true);
        setError(null);
        setInvalid(null);
      }
      try {
        const [result, total] = await Promise.all([
          latest.current.list({ connId, namespace: ns, query: q, pageSize, nextPageToken: seen[target - 1] ?? null }),
          latest.current.count({ connId, namespace: ns, query: q }).catch(() => null),
        ]);
        if (mine !== generation.current) return;
        // Fewer rows than when the page was left: it is gone.
        if (target > 1 && result.executions.length === 0) return load(ns, q, 1, [null], quiet);
        shown(result, ns, q, target, seen.slice(0, target));
        if (!quiet || total !== null) setCount(total);
      } catch (e) {
        if (mine !== generation.current) return;
        if (quiet) throw e;
        // A remembered token the server no longer takes.
        if (target > 1) return load(ns, q);
        const described = latest.current.note(e);
        setRows([]);
        setNext(null);
        setCount(null);
        if (described.kind === "Invalid") setInvalid(described.title);
        else setError(described);
      } finally {
        if (!quiet && mine === generation.current) {
          busy.current = false;
          setLoading(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callbacks are read from `latest`
    [connId, pageSize],
  );

  const goPage = async (target: number) => {
    const token = tokens.current[target - 1];
    if (connId === null || target < 1 || token === undefined) return;
    const mine = generation.current;
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const result = await latest.current.list({ connId, namespace, query, pageSize, nextPageToken: token });
      if (mine !== generation.current) return;
      // A full last page may come with a token to an empty one: stay, there is no next page.
      if (target > page && result.executions.length === 0) return setNext(null);
      shown(result, namespace, query, target, tokens.current);
    } catch (e) {
      if (mine === generation.current) setError(latest.current.note(e));
    } finally {
      busy.current = false;
      if (mine === generation.current) setLoading(false);
    }
  };

  /** The page the step last showed for this namespace, query and rows per page, read again; else page 1. */
  const refresh = () => {
    const kept = recall<Kept>(latest.current.tab);
    const same = kept.namespace === namespace && kept.query === query && kept.pageSize === pageSize;
    void load(namespace, query, same ? kept.page : 1, same ? kept.tokens : undefined);
  };

  /**
   * The auto refresh: the page the step shows, read again quietly. It waits while a page is being
   * fetched by hand or the query is invalid, and throws when the server fails (the rows stay).
   */
  const refreshQuiet = async (): Promise<void> => {
    const kept = recall<Kept>(latest.current.tab);
    if (busy.current || invalidNow.current || kept.namespace !== namespace || kept.query !== query || kept.pageSize !== pageSize) return;
    await load(namespace, query, kept.page ?? 1, kept.tokens, true);
  };

  // Also when the connection, the namespace, the shown query or the rows per page change: after Back
  // that is the page the step was left on.
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `load` changes with pageSize
  }, [load, namespace, query]);

  invalidNow.current = invalid !== null;
  const table = useStepScroll(tab, rows);
  return { rows, count, next, loading, page, pageSize, setPageSize, error, invalid, load, refresh, refreshQuiet, goPage, table };
}
