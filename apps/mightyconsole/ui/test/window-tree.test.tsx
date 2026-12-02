// The tree's expanded nodes are shared by the browser windows (Open question 68 (w), TSK-194 batch
// 4): a window saves its own profiles' nodes over what is stored, keeps another window's, and drops
// a deleted profile's.
import { useEffect } from "react";
import { afterEach, expect, test } from "vitest";
import { StoreProvider, loadPersisted, useStore } from "@/app/store";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { act, cleanup, render, waitFor } from "./support/render";

afterEach(() => cleanup());

const profile = (id: string): ProfileRecord => ({ id, tool: "nats", version: 1, name: id, createdAt: "x", updatedAt: "x", fields: {}, secrets: {}, extras: {} });

function Probe() {
  const { dispatch } = useStore();
  useEffect(() => {
    dispatch({ type: "profiles", profiles: [profile("A"), profile("B")] });
    dispatch({ type: "treeExpanded", profileId: "A", ids: ["p:A", "p:A/A/streams"] });
  }, [dispatch]);
  return null;
}

test("a window's save merges the tree per profile and drops a deleted profile's", async () => {
  const storage = new MemoryStorage();
  const persisted = await loadPersisted(storage, ["nats"], "tabs:w1");
  // Another window saved B's nodes after this one loaded; Ghost's profile is gone.
  await storage.putWorkspace("tree", { version: 1, profiles: { B: ["p:B"], Ghost: ["p:Ghost"] } });
  render(
    <StoreProvider persisted={persisted} storage={storage} saveDelayMs={0}>
      <Probe />
    </StoreProvider>,
  );
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  await waitFor(() => storage.workspace.has("tabs:w1"), "the window's set saved");
  expect(storage.workspace.get("tree")).toEqual({ version: 1, profiles: { A: ["p:A", "p:A/A/streams"], B: ["p:B"] } });
  expect(storage.workspace.has("tabs")).toBe(false);
});
