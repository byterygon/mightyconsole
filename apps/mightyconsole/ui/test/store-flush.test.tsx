// TSK-133: a change still waiting for its 200 ms is written when the page is hidden or closed.
import { act, cleanup, render } from "./support/render";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StoreProvider, loadPersisted, useStore } from "@/app/store";
import { MemoryStorage } from "@/profiles/storage";

function Change() {
  const { state, dispatch } = useStore();
  return <button onClick={() => dispatch({ type: "layout", layout: { sidebarOpen: !state.layout.sidebarOpen } })}>toggle</button>;
}

async function mount() {
  const storage = new MemoryStorage();
  const put = vi.spyOn(storage, "putWorkspace");
  const persisted = await loadPersisted(storage, ["echo"]);
  render(
    <StoreProvider persisted={persisted} storage={storage} saveDelayMs={60_000}>
      <Change />
    </StoreProvider>,
  );
  return { storage, put, button: document.querySelector("button")! };
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const click = (b: HTMLElement) => act(async () => void b.click());
const hide = (type: "pagehide" | "visibilitychange", state: "hidden" | "visible" = "hidden") =>
  act(async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    (type === "pagehide" ? window : document).dispatchEvent(new Event(type));
  });

describe("the store writes a pending change when the page goes", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("on pagehide, once", async () => {
    const { storage, put, button } = await mount();
    await click(button);
    expect(put).not.toHaveBeenCalled();
    await hide("pagehide");
    await settle();
    expect(await storage.getWorkspace<{ sidebarOpen: boolean }>("layout")).toMatchObject({ sidebarOpen: false });
    const writes = put.mock.calls.length;
    await hide("pagehide");
    await hide("visibilitychange");
    expect(put.mock.calls.length).toBe(writes);
  });

  it("on visibilitychange to hidden, not to visible; nothing pending, nothing written", async () => {
    const { storage, put, button } = await mount();
    await hide("visibilitychange");
    expect(put).not.toHaveBeenCalled();
    await click(button);
    await hide("visibilitychange", "visible");
    expect(put).not.toHaveBeenCalled();
    await hide("visibilitychange");
    await settle();
    expect(await storage.getWorkspace("layout")).toMatchObject({ sidebarOpen: false });
  });
});
