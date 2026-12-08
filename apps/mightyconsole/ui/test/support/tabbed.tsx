// A tab that moves through its own history as the shell's does (DOC-21 §3.7): the screen goes when
// the tab takes a step to another kind, and Back mounts it again at the step it left.
import { act, type ComponentType, useState } from "react";
import { goTab, initialHistory, pushPlace, replacePlace } from "@/app/tab-history";
import type { TabPlace, TabProps, TabRecord } from "@/tools/types";

export function tabbed(Screen: ComponentType<TabProps>, base: TabProps) {
  let move: (change: (tab: TabRecord) => TabRecord) => void = () => {};
  const start: TabRecord = { ...base.tab, history: initialHistory({ kind: base.tab.kind, params: base.tab.params, title: base.tab.title }) };
  function Tabbed() {
    const [tab, setTab] = useState(start);
    move = setTab;
    const navigate = (place: TabPlace, options?: { replace?: boolean }) => setTab((t) => (options?.replace ? replacePlace(t, place) : pushPlace(t, place)));
    return tab.kind === base.tab.kind ? <Screen {...base} tab={tab} navigate={navigate} go={(place) => navigate(place)} /> : <p>{tab.kind}</p>;
  }
  return {
    element: <Tabbed />,
    step: (place: TabPlace) => act(async () => move((t) => pushPlace(t, place))),
    back: () => act(async () => move((t) => goTab(t, -1))),
  };
}
