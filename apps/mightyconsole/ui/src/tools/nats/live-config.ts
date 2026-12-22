import { useEffect, useState } from "react";

/**
 * What a form edits, as it is on the server now against what the draft was taken from. `edit` is
 * what the tab holds; it may never refresh, so a save reads again and passes the answer to `news`.
 * `keyOf` is the editable configuration as text: counts and sizes that move are no change.
 */
export function useLiveConfig<T>(edit: T | null, keyOf: (value: T) => string) {
  const [from, setFrom] = useState<T | null>(edit);
  const [live, setLive] = useState<T | null>(edit);
  useEffect(() => setLive(edit), [edit]);
  const differ = (a: T | null, b: T | null) => a !== null && b !== null && keyOf(a) !== keyOf(b);
  return {
    live,
    changed: differ(live, from),
    /** The draft now starts from this. */
    take(value: T | null) {
      setFrom(value);
      setLive(value);
    },
    /** Whether what was just read is a change the form has not shown yet; from now on it shows it. */
    news(read: T): boolean {
      setLive(read);
      return differ(read, from) && differ(read, live);
    },
  };
}
