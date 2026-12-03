import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { JsonViewer, type JsonViewerMode, type JsonViewerProps } from "@/components/ui/json-viewer";
import { useStoreIfAny } from "@/app/store";

// Every JSON value in Mightyconsole is shown by this one component (TSK-112): Byterygon UI's
// JsonViewer (toolbar with Copy, Expand all, Collapse all, Find, and a Tree | Text switch) with
// the choice of view remembered in the workspace settings, per `modeKey`, so a view that was left
// in Text opens in Text again after a reload. `defaultMode` is the view before any choice (a
// request or an event as stored reads best as text). Code that is not data (a command, a snippet)
// stays CodeBlock; a test (test/json-views.test.ts) fails on a CodeBlock with language json that
// shows data.

export interface JsonViewProps extends Omit<JsonViewerProps, "mode" | "onModeChange"> {
  /** Names the view in the settings: one key per place that shows JSON ("temporal.activity.input"). */
  modeKey: string;
}

// The heights a person gave resizable viewers, kept while the app tab lives: a viewer that is
// hidden (another sub-view of the tab) unmounts and comes back as tall as it was left.
const Heights = createContext<Map<string, number> | null>(null);

export function KeptHeights({ children }: { children: ReactNode }) {
  const [heights] = useState(() => new Map<string, number>());
  return <Heights value={heights}>{children}</Heights>;
}

/** The `defaultHeight` and `onHeightChange` of a resizable CodeBlock or JsonViewer at `key`. */
export function useKeptHeight(key: string) {
  const heights = useContext(Heights);
  return { defaultHeight: heights?.get(key), onHeightChange: (height: number) => void heights?.set(key, height) };
}

export function JsonView({ modeKey, defaultMode = "tree", ...rest }: JsonViewProps) {
  const props = { ...useKeptHeight(modeKey), ...rest };
  const app = useStoreIfAny();
  const chosen = app?.state.settings.jsonModes[modeKey];
  const dispatch = app?.dispatch;
  const jsonModes = app?.state.settings.jsonModes;
  const onModeChange = useCallback(
    (mode: JsonViewerMode) => dispatch?.({ type: "settings", settings: { jsonModes: { ...jsonModes, [modeKey]: mode } } }),
    [dispatch, jsonModes, modeKey],
  );
  if (!app) return <JsonViewer defaultMode={defaultMode} {...props} />;
  return <JsonViewer mode={chosen ?? defaultMode} onModeChange={onModeChange} {...props} />;
}
