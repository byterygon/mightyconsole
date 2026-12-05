// A tab's screen kept mounted while its place changes, as the shell keeps it (DOC-21 §3.2.1): `step`
// is a click on a tree node or a palette entry, and the screen's own `navigate` writes the place.
import { act, type ComponentType, useState } from "react";
import type { TabProps } from "@/tools/types";

export function stepped(Screen: ComponentType<TabProps>, base: TabProps) {
  let place: (params: Record<string, unknown>) => void = () => {};
  const seen = { params: base.tab.params };
  function Stepped() {
    const [params, setParams] = useState(base.tab.params);
    place = setParams;
    seen.params = params;
    return <Screen {...base} tab={{ ...base.tab, params }} navigate={(p) => setParams(p.params)} />;
  }
  return { element: <Stepped />, seen, step: (params: Record<string, unknown>) => act(async () => place(params)) };
}
