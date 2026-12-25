// Find and replace of the API tool (TSK-399; mockup t-replace): every change is listed first, one can
// be left out, a secret cannot be chosen, a request saved meanwhile is listed again, and Undo.
import { afterEach, expect, test, vi } from "vitest";
import { type Notice, NoticeContext } from "@/app/page";
import type { ApiItemSummary, ApiReplaceItem } from "@/gen/api";
import { ReplaceDialog, pieces } from "@/tools/api/ReplaceDialog";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, cleanup, click, render, settle, type, waitFor } from "./support/render";

afterEach(() => {
  cleanup();
  release("c1");
});

const fit = { match: { state: "notInSpec" }, marks: [] } as unknown as ApiItemSummary["fit"];
const line = (before: string, after: string) => ({ before, after });
const PAY: ApiReplaceItem = {
  id: "r1",
  kind: "request",
  name: "Pay",
  method: "POST",
  etag: "e1",
  changes: [
    { place: "body.text", secret: false, moreLines: 2, lines: [line('"currency": "EUR"', '"currency": "USD"')] },
    { place: "headers.0", secret: false, moreLines: 0, lines: [line("X-Currency: EUR", "X-Currency: USD")] },
  ],
};
const LAST: ApiReplaceItem = {
  id: "r2",
  kind: "request",
  name: "Last payment",
  method: "GET",
  etag: "e2",
  changes: [
    { place: "path", secret: false, moreLines: 0, lines: [line("/p?c=EUR", "/p?c=USD")] },
    { place: "params.0", secret: true, moreLines: 0, lines: [{ before: "token: •••" }] },
  ],
};

async function mount(left: { id: string; why: "changed" | "invalid" }[] = [], folder?: string) {
  const preview = vi.fn(async (arg: { find: string }) => ({ items: arg.find === "EUR" ? [PAY, LAST] : [], more: false }));
  const replace = vi.fn(async (_: unknown) => ({ changed: 2, left, before: [{ id: "r1", kind: "request", name: "Pay", method: "POST", path: "/pay", params: [], headers: [], auth: { kind: "inherit" }, variables: {}, after: [], tags: [], position: 3, etag: "e9", createdAt: 1, updatedAt: 1 }] }));
  const save = vi.fn(async (_: unknown) => ({}));
  const items = [{ id: "f1", kind: "folder", name: "Checkout", updatedAt: 1, fit }];
  const client = { api: { requests: { list: async () => ({ items }), replacePreview: preview, replace, save } } } as never;
  apiTreeData.load({ profile: { id: "p", fields: {} } as never, connId: "c1", client });
  await settle(6);
  const notices: Notice[] = [];
  const closed = vi.fn();
  render(
    <NoticeContext value={(n) => notices.push(n)}>
      <ReplaceDialog client={client} connId="c1" {...(folder ? { folder } : {})} onClose={closed} />
    </NoticeContext>,
  );
  await settle(3);
  return { preview, replace, save, notices, closed };
}
const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!;
const inputs = () => [...dialog().querySelectorAll<HTMLInputElement>("input:not([type=checkbox])")].filter((i) => i.maxLength === 200);
const tick = (label: string) => dialog().querySelector<HTMLElement>(`[role=checkbox][aria-label="${label}"]`)!;
const button = (name: string) => [...dialog().querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
async function ask(find: string, put: string) {
  await type(inputs()[0]!, find);
  await type(inputs()[1]!, put);
}

test("lists every change, makes the ticked ones, and Undo saves them back", async () => {
  const { preview, replace, save, notices, closed } = await mount([], "f1");
  expect(button("Replace").disabled).toBe(true);
  await ask("EUR", "USD");
  await waitFor(() => Boolean(button("Replace 3")), "the changes");
  expect(preview).toHaveBeenLastCalledWith({ connId: "c1", find: "EUR", with: "USD", matchCase: true, folder: "f1" });
  expect(dialog().textContent).toContain("3 of 3 changes, in 2 requests");
  expect(dialog().textContent).toContain("and 2 more lines");
  expect([...dialog().querySelectorAll("strong")].slice(0, 2).map((s) => s.textContent)).toEqual(["EUR", "USD"]);
  // What looks like a secret is told, and cannot be chosen.
  expect(tick("Params of Last payment").getAttribute("aria-disabled")).toBe("true");
  expect(await axeViolations(dialog())).toEqual([]);
  await click(tick("Headers of Pay"));
  expect(dialog().textContent).toContain("2 of 3 changes, in 2 requests");
  await click(button("Replace 2"));
  await waitFor(() => closed.mock.calls.length > 0, "the dialog to close");
  expect(replace).toHaveBeenCalledWith({
    connId: "c1",
    find: "EUR",
    with: "USD",
    matchCase: true,
    picks: [
      { id: "r1", etag: "e1", places: ["body.text"] },
      { id: "r2", etag: "e2", places: ["path"] },
    ],
  });
  expect(notices[0]?.title).toBe("2 changes made in 1 request");
  notices[0]!.action!.onClick();
  await settle(4);
  expect(save).toHaveBeenCalledWith({ connId: "c1", etag: "e9", request: expect.objectContaining({ id: "r1", name: "Pay" }) });
  expect((save.mock.calls[0]![0] as { request: object }).request).not.toHaveProperty("position");
});

test("a request saved meanwhile stays, is said and listed again alone", async () => {
  const { preview, closed } = await mount([{ id: "r2", why: "changed" }]);
  await ask("EUR", "USD");
  await waitFor(() => Boolean(button("Replace 3")), "the changes");
  const before = preview.mock.calls.length;
  await click(button("Replace 3"));
  await waitFor(() => Boolean(button("Replace 1")), "the one left");
  expect(preview.mock.calls.length).toBe(before + 1);
  expect(closed).not.toHaveBeenCalled();
  expect(dialog().textContent).toContain("1 request was not changed");
  expect(dialog().textContent).toContain("Last payment was saved somewhere else");
  expect(tick("Body of Pay")).toBeNull();
});

test("says when nothing holds the word", async () => {
  await mount();
  await ask("GBP", "");
  await waitFor(() => dialog().textContent!.includes("No request holds GBP"), "nothing found");
  expect(button("Replace").disabled).toBe(true);
});

test("the word is marked only where the change is", () => {
  expect(pieces("a EUR b eur", "a USD b USD", "eur", "USD", false)).toEqual({ kept: ["a ", " b ", ""], found: ["EUR", "eur"] });
  expect(pieces("a.b", "a-b", ".", "-", true)).toEqual({ kept: ["a", "b"], found: ["."] });
  // The name beside the value holds the word too, and stays.
  expect(pieces("cur: cur", "cur: x", "cur", "x", true)).toEqual({ kept: ["cur: cur"], found: [] });
});
