// The Studio with a page of its own: the state is read from the address or from this browser and
// written back to both after every edit, a link pasted into the address bar opens its theme, and the
// Studio's own look follows the system's light or dark.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Loaded, clearState, holdState, loadState, saveState, stateHash } from "./state/persist.ts";
import { Studio, type StudioState } from "./studio.tsx";

export interface AppProps {
  readonly initial: Loaded;
  /** Replaces the persistence (tests). */
  readonly save?: (hash: string) => void;
}

/** `<html>` in the system's light or dark: the page and every popup of the Studio's own controls. */
function useSystemScheme() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const dark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
    const apply = () => {
      root.dataset["theme"] = dark?.matches ? "dark" : "light";
      root.dataset["density"] = "comfortable";
    };
    apply();
    dark?.addEventListener("change", apply);
    return () => dark?.removeEventListener("change", apply);
  }, []);
}

export function App({ initial, save = saveState }: AppProps) {
  const [opened, setOpened] = useState(initial);
  useSystemScheme();

  // Hashes are made one after the other, so the last edit is the last one written.
  const queue = useRef(Promise.resolve());
  const written = useRef(initial.source === "hash" && typeof location !== "undefined" ? location.hash : "");
  const onThemeChange = useCallback(
    ({ theme, view }: StudioState) => {
      const release = holdState(theme, view);
      queue.current = queue.current.then(async () => {
        written.current = await stateHash(theme, view);
        save(written.current);
        release();
      });
    },
    [save],
  );

  // A link's theme is this browser's last state from now on.
  useEffect(() => {
    if (opened.source === "hash" && !opened.own) onThemeChange(opened);
  }, [opened, onThemeChange]);

  useEffect(() => {
    const onHash = () => {
      if (location.hash === written.current) return;
      void loadState(location.hash).then((loaded) => {
        if (loaded.source !== "hash") return;
        written.current = location.hash;
        setOpened(loaded);
      });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const first = opened.source === "default";
  return <Studio theme={first ? undefined : opened.theme} view={first ? undefined : opened.view} origin={opened.source === "hash" && !opened.own ? "link" : "storage"} notices={opened.diagnostics} onThemeChange={onThemeChange} onClosed={clearState} />;
}
