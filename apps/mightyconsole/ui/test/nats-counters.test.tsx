// A counter stream's Counters view (DOC-21 §6.8.3, TSK-276): the totals as strings of any size, Add
// (its Nats-Msg-Id kept for a retry after a lost answer), Start again from 0 (the subject's purge),
// the Increment's rule and the dialogs in Vietnamese.
import { RpcError } from "@byterygon/ambidex";
import { act, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { NatsCountersList } from "@/gen/api";
import { CountersView, bigText, isIncrement } from "@/tools/nats/CountersView";
import { axeViolations, byRole, byText, cleanup, click, dialogWith, render, settle, type, useLanguage, waitFor } from "./support/render";

afterEach(async () => {
  cleanup();
  await useLanguage("en");
});

const LIST: NatsCountersList = {
  counters: [
    { subject: "pageviews.home", value: "1284507", lastIncrement: "+1", timeUs: 1_794_000_000_000_000, sequence: 88412, sources: [{ stream: "PV_EU", subject: "pageviews.home", value: "812004" }] },
    { subject: "pageviews.bytes", value: "18446744073709551616", lastIncrement: "+65536", timeUs: 1_794_000_000_000_000, sequence: 88413, sources: [] },
    { subject: "pageviews.signup", value: "1002", lastIncrement: "-1", timeUs: 1_794_000_000_000_000, sequence: 88377, sources: [] },
  ],
  truncated: false,
  total: 3,
};

function fake(list: NatsCountersList = LIST) {
  let failFirst = true;
  const add = vi.fn(async (input: { subject: string; increment: string; msgId?: string | null }) => {
    if (failFirst) {
      failFirst = false;
      throw new Error("No answer from the stream");
    }
    return { stream: "PAGEVIEWS", sequence: 88414, value: "48137", duplicate: false };
  });
  const purge = vi.fn(async (_input: unknown) => ({ purged: 1 }));
  const read = vi.fn(async (_input: { subject: string | null }) => list);
  const client = { nats: { js: { counters: { list: read, add }, streams: { purge } } } } as unknown as MightyClient;
  return { client, add, purge, read };
}

function view(client: MightyClient) {
  return render(
    <CountersView client={client} connId="c1" stream="PAGEVIEWS" profileName="edge-nats" version="1:0" active addGate={null} zeroGate={null} zeroBlocked={null} note={describeError} onMessages={() => {}} onChanged={() => {}} />,
  );
}

describe("Counters", () => {
  test("a total is shown whole, whatever its size, with its last change and sources", async () => {
    expect(bigText("18446744073709551616")).toBe("18,446,744,073,709,551,616");
    expect(isIncrement("+25") && isIncrement("-3") && isIncrement("1000000000000000000000")).toBe(true);
    expect(["", "+", "1.5", "1e3", "--1"].some(isIncrement)).toBe(false);
    const { client } = fake();
    const { container } = view(client);
    await waitFor(() => byText("pageviews.bytes") !== null, "the rows");
    expect(byText("18,446,744,073,709,551,616")).not.toBeNull();
    expect(byText("-1")).not.toBeNull();
    expect(byText("PV_EU")).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  test("Add sends the increment and keeps its Nats-Msg-Id for a retry, then the total shows", async () => {
    const { client, add } = fake();
    view(client);
    await waitFor(() => byText("pageviews.home") !== null, "the rows");
    await click(byRole("button", "Add to pageviews.home"));
    const dialog = dialogWith("Add to a counter")!;
    expect(dialog).not.toBeNull();
    const [, increment] = [...dialog.querySelectorAll("input")];
    await type(increment as HTMLInputElement, "+25");
    await click(byRole("button", "Add", dialog));
    await settle();
    expect(byText(/No answer from the stream/)).not.toBeNull();
    await click(byRole("button", "Add", dialog));
    await waitFor(() => byText("pageviews.home is now 48,137") !== null, "the new total");
    const [first, second] = add.mock.calls.map((c) => c[0]);
    expect(first).toMatchObject({ subject: "pageviews.home", increment: "+25" });
    expect(second?.msgId).toBe(first?.msgId);
    // Another press after a success is a new increment: a new id.
    await click(byRole("button", "Add again", dialog));
    await settle();
    expect(add.mock.calls[2]?.[0].msgId).not.toBe(first?.msgId);
  });

  test("an increment that is not a whole number cannot be sent: Add marks it and moves focus to it", async () => {
    const { client, add } = fake();
    view(client);
    await waitFor(() => byText("pageviews.home") !== null, "the rows");
    await click(byRole("button", "Add…"));
    const dialog = dialogWith("Add to a counter")!;
    const [subject, increment] = [...dialog.querySelectorAll("input")] as HTMLInputElement[];
    await type(subject!, "pageviews.home");
    await type(increment!, "1.5");
    expect(byRole("button", "Add", dialog)).toHaveProperty("disabled", false);
    expect(byText("A whole number, such as 1, +25 or -3.")).toBeNull();
    await click(byRole("button", "Add", dialog));
    expect(byText("A whole number, such as 1, +25 or -3.")).not.toBeNull();
    expect(document.activeElement).toBe(increment);
    // An empty subject is marked too, and comes first.
    await type(subject!, "");
    await click(byRole("button", "Add", dialog));
    expect(byText("A subject is required.")).not.toBeNull();
    expect(document.activeElement).toBe(subject);
    expect(add).not.toHaveBeenCalled();
  });

  test("Start again from 0 purges the subject and says what goes", async () => {
    const { client, purge } = fake();
    view(client);
    await waitFor(() => byText("pageviews.signup") !== null, "the rows");
    await click(byRole("button", "More for pageviews.signup"));
    await click(byRole("menuitem", "Start again from 0…"));
    const dialog = dialogWith("Start pageviews.signup again from 0 in PAGEVIEWS on edge-nats?")!;
    expect(dialog.textContent).toContain("its total of 1,002 is lost");
    await click(byRole("button", "Start again from 0", dialog));
    await settle();
    expect(purge).toHaveBeenCalledWith({ connId: "c1", stream: "PAGEVIEWS", subject: "pageviews.signup" });
  });

  test("a filter no subject matches offers Clear filters", async () => {
    const { client, read } = fake();
    read.mockImplementation(async (i) => (i.subject === null ? LIST : { ...LIST, counters: [] }));
    view(client);
    await waitFor(() => byText("pageviews.signup") !== null, "the rows");
    const input = document.querySelector("input[aria-label='Filter subjects']") as HTMLInputElement;
    await type(input, "nope.>");
    await waitFor(() => byText("No subjects match nope.>") !== null, "no match");
    await click(byRole("button", "Clear filters"));
    expect(input.value).toBe("");
    await waitFor(() => byText("pageviews.signup") !== null, "the rows again");
  });

  test("no counters yet: Add once, in the empty state, and no filter", async () => {
    const { client } = fake({ ...LIST, counters: [], total: 0 });
    view(client);
    await waitFor(() => byText("No counters yet") !== null, "the empty view");
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Add…")).toHaveLength(1);
    expect(document.querySelector("input[aria-label='Filter subjects']")).toBeNull();
  });

  test("a later read that fails over no counters shows the error without the empty view", async () => {
    const { client, read } = fake({ ...LIST, counters: [], total: 0 });
    let move = () => {};
    function Moving() {
      const [version, setVersion] = useState("1:0");
      move = () => setVersion("1:1");
      return <CountersView client={client} connId="c1" stream="PAGEVIEWS" profileName="edge-nats" version={version} active addGate={null} zeroGate={null} zeroBlocked={null} note={describeError} onMessages={() => {}} onChanged={() => {}} />;
    }
    render(<Moving />);
    await waitFor(() => byText("No counters yet") !== null, "the empty view");
    read.mockRejectedValue(new RpcError("Unavailable", "nats: timeout"));
    act(() => move());
    await waitFor(() => byRole("button", "Retry") !== null, "the error");
    expect(byText("No counters yet")).toBeNull();
  });

  test("in Vietnamese", async () => {
    await useLanguage("vi");
    const { client } = fake();
    view(client);
    await waitFor(() => byText("pageviews.home") !== null, "the rows");
    expect(byText("Thay đổi cuối")).not.toBeNull();
    await click(byRole("button", "Add vào pageviews.home"));
    expect(dialogWith("Cộng vào counter")).not.toBeNull();
  });
});
