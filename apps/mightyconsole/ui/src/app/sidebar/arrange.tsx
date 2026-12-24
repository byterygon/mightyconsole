// Choosing several rows of the tree and dragging them (mockup t-multi; DOC-30 §3.16), for a tool
// that has `arrange`. Space, or Select in the row's menu, starts choosing; then a click ticks a row
// and Shift + click a run of them. (Ctrl and Shift + click open a tab until then, as everywhere.)
import { type DragEvent, type PointerEvent, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { type TreeDrop, type TreeNode, type TreeSelectDetails, filterNodes, flattenTree } from "@/components/ui/tree";
import { Dismiss } from "@/lib/icons";
import type { ResourceAction, ResourceNode, ToolModule, TreeContext } from "@/tools/types";
import { describeError } from "../messages";
import { NoticeContext } from "../page";

/** The items the tree still draws, each once. */
function itemsOf(nodes: readonly ResourceNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (list: readonly ResourceNode[]) => {
    for (const n of list) {
      if (n.item) out.add(n.item);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export interface Chosen {
  profileId: string;
  items: ReadonlySet<string>;
}

interface Row extends TreeContext {
  node: ResourceNode;
}

export function useArrange({ tool, contextOf, rowOf, pick }: { tool: ToolModule; /** A profile while it is connected. */ contextOf: (profileId: string) => TreeContext | undefined; /** The resource a tree id names. */ rowOf: (nodeId: string) => Row | undefined; pick: (profileId: string, action: ResourceAction) => void }) {
  const { t } = useTranslation("shell");
  const notify = useContext(NoticeContext);
  const [asked, setAsked] = useState<{ profileId: string; items: readonly string[]; /** The row a Shift + click starts from. */ from: string } | null>(null);
  const [drop, setDrop] = useState<TreeDrop | null>(null);
  const dragged = useRef<{ profileId: string; items: string[] } | null>(null);
  // One that was deleted or moved out of the tree meanwhile is not chosen any more.
  const context = asked ? contextOf(asked.profileId) : undefined;
  const drawn = context ? itemsOf(tool.sidebarTree(context)) : null;
  const items = asked?.items.filter((id) => drawn?.has(id)) ?? [];
  const chosen: Chosen | null = asked && items.length > 0 ? { profileId: asked.profileId, items: new Set(items) } : null;
  const actions = chosen && context ? (tool.arrange?.actions(context, items) ?? []) : [];

  // All of them gone ends choosing: an Undo brings the rows back, not the ticks.
  const over = asked !== null && items.length === 0;
  useEffect(() => {
    if (over) setAsked(null);
  }, [over]);

  const toggle = (nodeId: string) => {
    const row = rowOf(nodeId);
    if (!tool.arrange || !row?.node.item) return;
    const id = row.node.item;
    const mine = chosen?.profileId === row.profile.id ? items : [];
    setAsked({ profileId: row.profile.id, items: mine.includes(id) ? mine.filter((x) => x !== id) : [...mine, id], from: nodeId });
  };
  /** Takes a click or Space that chooses rows; false leaves it to open the row. */
  const select = (nodeId: string, details: TreeSelectDetails, nodes: readonly TreeNode[], expanded: readonly string[], filter: string): boolean => {
    const row = rowOf(nodeId);
    if (!tool.arrange || !row?.node.item) return false;
    if (details.reason !== "space" && !(details.reason === "click" && chosen)) return false;
    if (!details.modifiers?.shiftKey || !asked || chosen?.profileId !== row.profile.id) return (toggle(nodeId), true);
    const shown = filterNodes(nodes, filter);
    const rows = flattenTree(shown.nodes, new Set([...expanded, ...shown.open])).map((r) => r.key);
    const [a, b] = [rows.indexOf(asked.from), rows.indexOf(nodeId)].sort((x, y) => x - y) as [number, number];
    const run = a < 0 ? [nodeId] : rows.slice(a, b + 1);
    const more = run.flatMap((id) => {
      const r = rowOf(id);
      return r?.node.item && r.profile.id === row.profile.id ? [r.node.item] : [];
    });
    setAsked({ ...asked, items: [...new Set([...items, ...more])] });
    return true;
  };

  const nodeAt = (e: { target: EventTarget }) => (e.target as Element).closest?.<HTMLElement>("[role=treeitem][data-node]") ?? null;
  /** The row a drag is over and where on it the things would land. */
  const landing = (e: DragEvent) => {
    const el = nodeAt(e);
    const row = el ? rowOf(el.dataset["node"]!) : undefined;
    const held = dragged.current;
    if (!el || !row || !held || row.profile.id !== held.profileId) return null;
    const box = el.getBoundingClientRect();
    const at = tool.arrange?.dropAt(row, held.items, row.node, (e.clientY - box.top) / (box.height || 1)) ?? null;
    return at ? { id: el.dataset["node"]!, at, row, items: held.items } : null;
  };
  /** Each answers whether the drag is one of these rows. */
  const drag = {
    down: (e: PointerEvent) => {
      const el = nodeAt(e);
      if (tool.arrange && el && rowOf(el.dataset["node"]!)?.node.item) el.setAttribute("draggable", "true");
    },
    start: (e: DragEvent): boolean => {
      const row = tool.arrange ? rowOf(nodeAt(e)?.dataset["node"] ?? "") : undefined;
      if (!row?.node.item) return false;
      const with_ = chosen?.profileId === row.profile.id && chosen.items.has(row.node.item) ? items : [row.node.item];
      dragged.current = { profileId: row.profile.id, items: with_ };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", row.node.label);
      return true;
    },
    over: (e: DragEvent): boolean => {
      if (!dragged.current) return false;
      const to = landing(e);
      if (to) e.preventDefault();
      setDrop((d) => (d?.id === to?.id && d?.at === to?.at ? d : to && { id: to.id, at: to.at }));
      return true;
    },
    drop: (e: DragEvent): boolean => {
      if (!dragged.current) return false;
      const to = landing(e);
      drag.end();
      e.preventDefault();
      if (to) tool.arrange!.drop(to.row, to.items, to.row.node, to.at).catch((err: unknown) => notify({ type: "warning", title: t(($) => $.sidebar.notMoved), description: describeError(err).title }));
      return true;
    },
    end: () => {
      dragged.current = null;
      setDrop(null);
    },
  };

  const clear = () => setAsked(null);
  const bar: ReactNode = chosen ? (
    <div role="toolbar" aria-label={t(($) => $.sidebar.chosen, { n: items.length })} className="flex min-h-control-md items-center gap-inline-xs">
      <span role="status" className="min-w-0 flex-1 truncate text-body-1-strong">
        {t(($) => $.sidebar.chosen, { n: items.length })}
      </span>
      {actions.map((a) => (
        // An icon with its name in a tooltip: the pane is narrow.
        <IconButton key={a.label} size="small" appearance="subtle" aria-label={a.label} title={a.label} onClick={() => pick(chosen.profileId, a)}>
          <Icon icon={a.icon} />
        </IconButton>
      ))}
      <IconButton size="small" appearance="subtle" aria-label={t(($) => $.sidebar.clearChosen)} title={t(($) => $.sidebar.clearChosen)} onClick={clear}>
        <Icon icon={Dismiss} />
      </IconButton>
    </div>
  ) : null;
  return { chosen, actions, toggle, select, clear, bar, drag, drop };
}
