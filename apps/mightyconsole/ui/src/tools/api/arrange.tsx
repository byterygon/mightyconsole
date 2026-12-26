// Several of my requests and folders at once, and dragging them (DOC-30 §3.16; mockup t-multi).
import { describeError } from "@/app/messages";
import { Delete, FolderOpen, type IconDefinition, Play } from "@/lib/icons";
import type { ApiItemSummary } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import type { ResourceAction, TreeArrange, TreeContext } from "../types";
import { MoveDialog } from "./MoveDialog";
import { RunSheet } from "./RunSheet";
import { openRun } from "./runs";
import { clientOf, reloadItems, stateOf } from "./state";

const t = i18n.t;

/** The id of the tree's Folders row. */
export const FOLDERS = (profileId: string) => `${profileId}/folders`;
/** A request made from scratch, for a path the spec never had: it has no endpoint to stand under. */
export const neverInSpec = (r: ApiItemSummary): boolean => !r.endpoint && r.fit.match.state === "notInSpec";

/** `id` and the folders above it, nearest first. */
function up(items: readonly ApiItemSummary[], id: string): string[] {
  const out: string[] = [];
  for (let at = items.find((i) => i.id === id); at && !out.includes(at.id); at = items.find((i) => i.id === at!.parent)) out.push(at.id);
  return out;
}

/** The requests among `ids` and in the folders among them, each once. */
export function requestsAmong(items: readonly ApiItemSummary[], ids: readonly string[]): number {
  return items.filter((i) => i.kind === "request" && up(items, i.id).some((id) => ids.includes(id))).length;
}

/** What `move` sends to put `ids` beside `target`: the whole folder in its new order. */
export function besideOrder(items: readonly ApiItemSummary[], ids: readonly string[], target: ApiItemSummary, at: "before" | "after"): string[] {
  const moved = items.filter((i) => ids.includes(i.id)).map((i) => i.id);
  const rest = items.filter((i) => i.parent === target.parent && !ids.includes(i.id)).map((i) => i.id);
  rest.splice(rest.indexOf(target.id) + (at === "after" ? 1 : 0), 0, ...moved);
  return rest;
}

export async function moveBeside(connId: string, ids: readonly string[], target: ApiItemSummary, at: "before" | "after"): Promise<void> {
  const c = clientOf(connId);
  if (!c) return;
  try {
    await c.api.requests.move({ connId, ids: [...ids], parent: target.parent ?? null, order: besideOrder(stateOf(connId).items, ids, target, at) });
  } finally {
    await reloadItems(c, connId);
  }
}

/** The row before or after `item` in the list the tree draws it in; undefined at its end, or when no order is kept there (under an endpoint). */
export function neighbour(items: readonly ApiItemSummary[], item: ApiItemSummary, by: -1 | 1): ApiItemSummary | undefined {
  if (!placed(item)) return undefined;
  const list = items.filter((i) => i.kind === item.kind && i.parent === item.parent && placed(i));
  return list[list.findIndex((i) => i.id === item.id) + by];
}

/** Whether the item stands under Folders, where the order is the person's own. */
const placed = (i: ApiItemSummary) => i.kind === "folder" || i.parent !== undefined || neverInSpec(i);

/** Deletes to Trash, with Undo in the notice. */
export function deleteAction(connId: string, ids: readonly string[], what: { name: string } | { n: number }, asks?: ResourceAction["confirm"]): ResourceAction & { icon: IconDefinition } {
  const name = "name" in what ? what.name : t(($) => $.tree.many, { ns: "api", n: what.n });
  return {
    label: asks ? t(($) => $.tree.deleteMore, { ns: "api" }) : t(($) => $.tree.delete, { ns: "api" }),
    icon: Delete,
    danger: true,
    separator: true,
    ...(asks ? { confirm: asks } : {}),
    run: async ({ notify }) => {
      const c = clientOf(connId);
      if (!c) return;
      const change = async (work: () => Promise<unknown>) => {
        try {
          await work();
        } finally {
          await reloadItems(c, connId);
        }
      };
      await change(() => c.api.requests.delete({ connId, ids: [...ids] }));
      notify({
        type: "success",
        title: t(($) => $.tree.deleted, { ns: "api", name }),
        action: {
          label: t(($) => $.tree.undo, { ns: "api" }),
          onClick: () => void change(() => c.api.trash.restore({ connId, ids: [...ids] })).catch((e: unknown) => notify({ type: "warning", title: t(($) => $.tree.notUndone, { ns: "api", name }), description: describeError(e).title })),
        },
      });
    },
  };
}

/** Run… of a folder, or of the chosen rows (mockup u-start). */
export function runAction({ profile, connId }: TreeContext, name: string, among: readonly string[], folder?: string): ResourceAction & { icon: IconDefinition } {
  return {
    label: t(($) => $.run.menu, { ns: "api" }),
    icon: Play,
    dialog: ({ onClose, openTab }) => {
      const c = clientOf(connId);
      return c ? <RunSheet client={c} connId={connId} profile={profile} name={name} folder={folder} among={among} onClose={onClose} onStarted={(run) => openTab(openRun(run, name))} /> : null;
    },
    run: () => undefined,
  };
}

export const apiArrange: TreeArrange = {
  actions: ({ profile, connId }, ids) => {
    const { items } = stateOf(connId);
    // One inside a chosen folder goes with its folder: Undo then asks for what the trash holds.
    const moved = items.filter((i) => ids.includes(i.id) && !up(items, i.id).slice(1).some((id) => ids.includes(id)));
    const n = moved.length;
    return [
      ...(requestsAmong(items, ids) > 0 ? [runAction({ profile, connId }, n === 1 ? moved[0]!.name : profile.name, moved.map((i) => i.id), n === 1 && moved[0]!.kind === "folder" ? moved[0]!.id : undefined)] : []),
      {
        label: t(($) => $.tree.moveMore, { ns: "api" }),
        icon: FolderOpen,
        dialog: ({ onClose }) => {
          const c = clientOf(connId);
          return c ? <MoveDialog client={c} connId={connId} moved={moved} onClose={onClose} /> : null;
        },
        run: () => undefined,
      },
      deleteAction(connId, moved.map((i) => i.id), n === 1 ? { name: moved[0]!.name } : { n }, {
        title: n === 1 ? t(($) => $.tree.deleteTitle, { ns: "api", name: moved[0]!.name }) : t(($) => $.tree.deleteManyTitle, { ns: "api", n }),
        description: t(($) => $.tree.deleteManyLine, { ns: "api", requests: requestsAmong(items, ids) }),
        submit: t(($) => $.tree.delete, { ns: "api" }),
      }),
    ];
  },
  dropAt: ({ profile, connId }, ids, on, y) => {
    if (on.id === FOLDERS(profile.id)) return "into";
    const { items } = stateOf(connId);
    const target = items.find((i) => i.id === on.item);
    // Not beside itself, nor a folder into itself.
    if (!target || !placed(target) || up(items, target.id).some((id) => ids.includes(id))) return null;
    // Folders stand before requests, so each is placed among its own kind.
    const alike = items.every((i) => !ids.includes(i.id) || i.kind === target.kind);
    if (target.kind === "request") return !alike ? null : y < 0.5 ? "before" : "after";
    return alike && y < 0.25 ? "before" : alike && y > 0.75 ? "after" : "into";
  },
  drop: async ({ connId }, ids, on, at) => {
    const target = stateOf(connId).items.find((i) => i.id === on.item);
    if (target && at !== "into") return moveBeside(connId, ids, target, at);
    const c = clientOf(connId);
    if (!c) return;
    try {
      await c.api.requests.move({ connId, ids: [...ids], parent: target?.id ?? null });
    } finally {
      await reloadItems(c, connId);
    }
  },
};
