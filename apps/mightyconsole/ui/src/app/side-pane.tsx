// A list or a chart with its detail to the right, the splitter between them dragged or moved with
// the arrow keys (TSK-202). The detail's share of the width is kept per `paneKey` in the workspace
// settings, beside the message views' (`detailPanes`).
import { useState, type ReactNode } from "react";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { DETAIL_PANE_LIMITS, useStoreIfAny } from "@/app/store";

const DEFAULT_SIZE = 40;

export function SidePane({ paneKey, "aria-label": ariaLabel, handleLabel, children, detail, defaultSize = DEFAULT_SIZE }: { paneKey: string; /** The detail's first share of the width, in percent. */ defaultSize?: number; "aria-label": string; handleLabel: string; children: ReactNode; detail: ReactNode }) {
  const app = useStoreIfAny();
  const [local, setLocal] = useState(defaultSize);
  const panes = app?.state.settings.detailPanes;
  const size = app ? (panes?.[paneKey]?.size ?? defaultSize) : local;
  const setSize = (next: number) => {
    if (app && panes) app.dispatch({ type: "settings", settings: { detailPanes: { ...panes, [paneKey]: { size: next, side: "right", maximized: false } } } });
    else setLocal(next);
  };
  return (
    <Resizable orientation="horizontal" aria-label={ariaLabel} sizes={[100 - size, size]} onSizesChange={(sizes) => sizes[1] !== undefined && setSize(sizes[1])} className="min-h-0 flex-1">
      <ResizablePanel minSize={100 - DETAIL_PANE_LIMITS.max} maxSize={100 - DETAIL_PANE_LIMITS.min} className="flex min-h-0 min-w-0 flex-col">
        {children}
      </ResizablePanel>
      <ResizableHandle withGrip aria-label={handleLabel} className="z-[var(--by-z-sticky)] data-[orientation=horizontal]:after:-inset-x-[var(--by-size-control-xs)]" />
      <ResizablePanel minSize={DETAIL_PANE_LIMITS.min} maxSize={DETAIL_PANE_LIMITS.max} className="flex min-h-0 min-w-0 flex-col">
        {detail}
      </ResizablePanel>
    </Resizable>
  );
}
