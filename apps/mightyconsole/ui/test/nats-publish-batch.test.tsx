// Publish to stream, Batch (TSK-278, DOC-21 §6.8.5): rows from pasted JSON lines, the checks that
// need no server, the ack with batch id and count, a refusal that names the server's code.
import { RpcError } from "@byterygon/ambidex";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { MightyClient } from "@/app/client";
import type { ProfileRecord } from "@/profiles/record";
import { PublishBatch } from "@/tools/nats/PublishBatch";
import { profile as schema } from "@/tools/nats/profile";
import { byRole, byText, cleanup, click, render, type, waitFor } from "./support/render";

afterEach(cleanup);

const profile = (): ProfileRecord => {
  const d = schema.defaults();
  return { id: "01N", tool: "nats", version: 1, name: "edge-nats", createdAt: "x", updatedAt: "x", ...d };
};

const streams = [
  { name: "ORDERS", subjects: ["orders.>"], allowAtomic: true },
  { name: "PLAIN", subjects: ["plain.>"], allowAtomic: false },
];

function show(publishBatch: ReturnType<typeof vi.fn>) {
  const client = { nats: { js: { streams: { list: vi.fn(async () => streams) }, publishBatch } } } as unknown as MightyClient;
  render(<PublishBatch client={client} connId="conn-1" profile={profile()} />);
}

async function pasteLines(lines: string) {
  await click(byRole("button", /Paste JSON lines/));
  await type(byRole("textbox", "JSON lines") as HTMLTextAreaElement, lines);
  await click(byRole("button", "Add messages"));
}

describe("the atomic batch", () => {
  test("pasted lines are sent as one batch and the ack shows its id and count", async () => {
    const publishBatch = vi.fn(async () => ({ stream: "ORDERS", batchId: "mc-7Hq2xQ", count: 2, firstSequence: 11, lastSequence: 12, elapsedMs: 18 }));
    show(publishBatch);
    await pasteLines('{"subject":"orders.a","headers":{"Nats-Msg-Id":"1"},"payload":"x"}\n{"subject":"orders.b","payload":{"n":1}}');
    await waitFor(() => byText(/2 in ORDERS, which allows atomic batches/) !== null, "the stream");
    await click(byRole("button", "Publish all or none"));
    await waitFor(() => byText("Stored 2 messages in ORDERS") !== null, "the ack");
    expect(byText("mc-7Hq2xQ")).not.toBeNull();
    expect(publishBatch).toHaveBeenCalledTimes(1);
    const [input] = publishBatch.mock.calls[0] as unknown as [{ messages: { subject: string; headers: unknown[]; payload: { codec: string } }[] }];
    expect(input.messages.map((m) => [m.subject, m.payload.codec])).toEqual([
      ["orders.a", "utf8"],
      ["orders.b", "json"],
    ]);
    expect(input.messages[0]!.headers).toEqual([{ key: "Nats-Msg-Id", value: "1", encoding: "text" }]);
  });

  test("a refused batch names the code and says nothing was stored; the messages that could be meant are marked", async () => {
    const publishBatch = vi.fn(async () => {
      throw new RpcError("Unavailable", "Refused", { details: { kind: "Remote", system: "nats", message: "Refused by ORDERS: nothing was stored.", remote: { code: "10201", detail: "atomic publish batch contains duplicate message id" }, retryable: false } });
    });
    show(publishBatch);
    await pasteLines('{"subject":"orders.a"}\n{"subject":"orders.b","headers":{"Nats-Msg-Id":"1"}}');
    await waitFor(() => !(byRole("button", "Publish all or none") as HTMLButtonElement).disabled, "the button");
    await click(byRole("button", "Publish all or none"));
    await waitFor(() => byText("Refused: nothing was stored") !== null, "the refusal");
    expect(byText("atomic publish batch contains duplicate message id")).not.toBeNull();
    expect(byText("(10201)")).not.toBeNull();
    expect(document.querySelectorAll("[data-testid=batch-row]")).toHaveLength(2);
    expect(byText("The server does not say which message it means. This one could be.")).not.toBeNull();
  });

  test("an id used twice, or a stream without atomic batches, keeps Publish off", async () => {
    const publishBatch = vi.fn();
    show(publishBatch);
    await pasteLines('{"subject":"orders.a","headers":{"Nats-Msg-Id":"1"}}\n{"subject":"orders.b","headers":{"Nats-Msg-Id":"1"}}');
    await waitFor(() => byText(/Message 1 has this Nats-Msg-Id too/) !== null, "the problem");
    expect((byRole("button", "Publish all or none") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    show(publishBatch);
    await pasteLines('{"subject":"plain.a"}');
    await waitFor(() => byText(/PLAIN does not allow atomic batches/) !== null, "the warning");
    expect((byRole("button", "Publish all or none") as HTMLButtonElement).disabled).toBe(true);
  });
});
