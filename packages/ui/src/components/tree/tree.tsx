import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import { Icon } from "@/components/icon/icon";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { Checkmark, ChevronRight } from "@/lib/icons";
import { tokenPx } from "@/lib/theme-scope";
import { useUiStrings } from "@/lib/ui-strings";

// A virtualized, keyboard-navigable tree (DBee's schema browser) following the ARIA treeview
// pattern; Base UI has no tree, so it is built here. Data-driven: `nodes` with `children`, or
// `hasChildren` for children the app loads when the node expands (`onExpandedChange`), shown with
// a per-node loading row or an error row with Retry. Only the visible rows are rendered: the
// tree is a scroll container of fixed-height rows (size.control.sm, or size.control.md with
// size="medium", Fluent's medium tree item; density applies to both), and
// focus stays on the tree with aria-activedescendant naming the active row. Indent guides (one
// line per ancestor level, color.border.subtle, ending in an L at a node's last child; the active
// row's parent's in color.border.strong) show which rows belong to which open node.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const treeVariants = {
  /** Row height: `small` (the default) is size.control.sm, `medium` size.control.md (Fluent 2's medium tree item). */
  size: {
    small: "h-control-sm",
    medium: "h-control-md",
  },
} as const;

export type TreeSize = keyof typeof treeVariants.size;

/** The token each size's row height is read from (the virtualizer needs it in px). */
const ROW_TOKEN: Record<TreeSize, [`--by-${string}`, number]> = { small: ["--by-size-control-sm", 28], medium: ["--by-size-control-md", 32] };

export interface TreeNode {
  /** Unique in the tree. */
  id: string;
  /** The node's name, shown and matched by type-ahead and `filter`. */
  label: string;
  /** More text `filter` matches, not shown (an endpoint's summary and operation id). */
  keywords?: string;
  /** A leading icon (aria-hidden). */
  icon?: ReactNode;
  /** Trailing content: a type, a badge, a status. */
  meta?: ReactNode;
  /** The meta is text that gives way to the label: it is cut with an ellipsis first (a column's long type). Give it a title. */
  metaShrinks?: boolean;
  /** Loaded children; leave undefined with hasChildren for children loaded on expand. */
  children?: readonly TreeNode[];
  /** The node can expand although its children are not loaded yet. */
  hasChildren?: boolean;
  /** Its children are loading (shows a loading row while expanded). */
  loading?: boolean;
  /** Loading its children failed: the message, shown in an error row with Retry. */
  error?: ReactNode;
  /** Shown but cannot be selected or activated. */
  disabled?: boolean;
  /**
   * A button at the row's end, shown while the pointer is on the row or the row is active or
   * selected (Mightyconsole's Open in new tab). Give it tabIndex -1: the keyboard reaches the
   * same action from the row. A click on it neither selects the row nor runs onAction.
   */
  action?: ReactNode;
  /** Shows a tick, on or off: the app is choosing several rows for one action. Undefined: no tick. */
  checked?: boolean;
}

/** Where something dragged would land: beside a node, or in it. */
export interface TreeDrop {
  id: string;
  at: "before" | "after" | "into";
}

/** A visible row: a node, or the loading or error row under an expanded node. */
interface Row {
  key: string;
  kind: "node" | "loading" | "error";
  node: TreeNode;
  level: number;
  setSize: number;
  posInSet: number;
  parentId: string | null;
  /** The row's path from the top level to itself: each node's id and whether it is the last of its siblings (the guides read it). */
  lineage: readonly { id: string; last: boolean }[];
}

const classes = {
  root: [
    "relative overflow-auto overscroll-contain font-sans text-body-1 text-fg",
    focusRing,
  ],
  row: [
    "absolute inset-x-inset-xs flex cursor-default select-none items-center gap-inline-sm pe-inline-md whitespace-nowrap",
    "rounded-md hover:bg-hover active:bg-pressed data-selected:bg-selected data-selected:hover:bg-selected-hover",
    "data-active:outline-none in-focus-visible:data-active:outline-solid in-focus-visible:data-active:outline-[length:var(--by-ring-width)] in-focus-visible:data-active:-outline-offset-[var(--by-ring-width)] in-focus-visible:data-active:outline-ring in-focus-visible:data-active:ring-inset in-focus-visible:data-active:ring-[length:var(--by-ring-inner-width)] in-focus-visible:data-active:ring-ring-inner",
    "data-disabled:text-fg-disabled data-[drop=into]:bg-selected",
    "[&_svg]:size-icon-md [&_svg]:shrink-0",
  ],
  chevron: "flex size-icon-md shrink-0 items-center justify-center text-fg-muted transition-transform duration-[var(--by-motion-duration-faster)] ease-easy-ease motion-reduce:transition-none data-expanded:rotate-90",
  icon: "flex shrink-0 text-fg-muted",
  // The look of a small Checkbox; the row itself is what one presses, and says aria-checked.
  tick: "flex size-icon-sm shrink-0 items-center justify-center rounded-xs border border-border-strong bg-layer-alt text-accent-compound-fg data-checked:border-transparent data-checked:bg-accent-compound [&_svg]:size-icon-xs",
  drop: "pointer-events-none absolute inset-x-0 border-t-2 border-accent-solid data-[at=after]:bottom-0 data-[at=before]:top-0",
  label: "min-w-0 flex-1 truncate",
  // Its own width, so the meta beside it shrinks first.
  labelFirst: "min-w-0 grow truncate",
  meta: "ms-auto shrink-0 ps-inline-sm text-caption-1 text-fg-muted",
  metaShrinks: "ms-auto min-w-control-lg shrink-1000 truncate ps-inline-sm text-caption-1 text-fg-muted",
  action: "flex shrink-0 ps-inline-xs opacity-0 in-[[data-slot=tree-item]:hover]:opacity-100 in-[[data-slot=tree]:focus-visible_[data-active]]:opacity-100 focus-within:opacity-100",
  guide: "pointer-events-none absolute top-0 bottom-0 border-s border-border-subtle data-end:bottom-1/2 data-end:rounded-es-md data-end:border-b data-strong:border-border-strong",
  status: "text-fg-muted",
  error: "min-w-0 truncate text-danger-fg",
  retry: "shrink-0 rounded-md px-inline-xs text-body-1 text-fg-link underline underline-offset-4 hover:text-fg",
} as const;

const expandable = (node: TreeNode) => (node.children !== undefined && node.children.length > 0) || node.hasChildren === true || node.loading === true || node.error !== undefined;

/** The nodes that match `query`, with their ancestors (and the ids of those ancestors). */
export function filterNodes(nodes: readonly TreeNode[], query: string): { nodes: TreeNode[]; open: Set<string> } {
  const open = new Set<string>();
  const needle = query.trim().toLowerCase();
  const walk = (list: readonly TreeNode[]): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const node of list) {
      const children = node.children ? walk(node.children) : [];
      if (node.label.toLowerCase().includes(needle) || node.keywords?.toLowerCase().includes(needle)) out.push(node);
      else if (children.length > 0) {
        open.add(node.id);
        out.push({ ...node, children });
      }
    }
    return out;
  };
  return { nodes: needle ? walk(nodes) : [...nodes], open };
}

/** The visible rows, in order, for the expanded set. */
export function flattenTree(nodes: readonly TreeNode[], expanded: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const walk = (list: readonly TreeNode[], level: number, parentId: string | null, lineage: Row["lineage"]) => {
    list.forEach((node, index) => {
      const own = [...lineage, { id: node.id, last: index === list.length - 1 }];
      rows.push({ key: node.id, kind: "node", node, level, setSize: list.length, posInSet: index + 1, parentId, lineage: own });
      if (!expanded.has(node.id) || !expandable(node)) return;
      // A loading or error row is its node's only, so last, child.
      const status = (kind: "loading" | "error"): Row => ({ key: `${node.id}:${kind}`, kind, node, level: level + 1, setSize: 1, posInSet: 1, parentId: node.id, lineage: [...own, { id: `${node.id}:${kind}`, last: true }] });
      if (node.loading) rows.push(status("loading"));
      else if (node.error !== undefined) rows.push(status("error"));
      else if (node.children) walk(node.children, level + 1, node.id, own);
    });
  };
  walk(nodes, 1, null, []);
  return rows;
}

/** One indent guide of a row: `end` on the last child's row (the line stops half-way and turns to it), `strong` for the active node's parent. */
export interface TreeGuide {
  end: boolean;
  strong: boolean;
}

/**
 * A row's guides, one per ancestor level (`null` where there is none): the level-k ancestor's guide
 * runs while it has children below this row, ends in an L on its last child's row, and is absent
 * past it. `strong` is the id of the node whose guide is drawn stronger (the active row's parent).
 */
export function guidesFor(lineage: Row["lineage"], strong: string | null): (TreeGuide | null)[] {
  return lineage.slice(1).map((child, k) => (child.last && k < lineage.length - 2 ? null : { end: child.last, strong: lineage[k]!.id === strong }));
}

/**
 * Draws a row's guides, each under its ancestor's chevron. Each row draws its own segments (rows are
 * virtualized), so the segments of adjacent rows join into one line per open node.
 */
function TreeGuides({ guides }: { guides: readonly (TreeGuide | null)[] }) {
  return guides.map((guide, k) =>
    guide ? (
      <span
        key={k}
        aria-hidden="true"
        data-slot="tree-guide"
        data-end={guide.end ? "" : undefined}
        data-strong={guide.strong ? "" : undefined}
        className={classes.guide}
        style={{ insetInlineStart: `calc(var(--by-space-inline-sm) + ${k + 0.5} * var(--by-size-icon-md))`, width: guide.end ? "calc(var(--by-size-icon-md) / 2)" : undefined }}
      />
    ) : null,
  );
}

export interface TreeItemProps {
  /** The element id aria-activedescendant names. */
  id: string;
  node: TreeNode;
  /** aria-level, aria-setsize and aria-posinset (the tree is flat in the DOM). */
  level: number;
  setSize: number;
  posInSet: number;
  /** The row's offset in the scroll content, in px. */
  top: number;
  /** Open or closed for a parent; undefined for a leaf. */
  expanded: boolean | undefined;
  selected: boolean;
  /** The row the keyboard is on. */
  active: boolean;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void;
  /** A right click (or the context-menu key) on the row; it selects the row first. */
  onContextMenu?: () => void;
  /** Row height, from the tree's `size`. */
  size?: TreeSize;
  /** The indent guides (`guidesFor`); a straight line per ancestor level when omitted. */
  guides?: readonly (TreeGuide | null)[];
  /** Something dragged would land here. */
  drop?: TreeDrop["at"] | undefined;
}

/** One node's row (role="treeitem"): chevron, icon, label and meta, indented by level. Tree renders one per visible node. */
export function TreeItem({ id, node, level, setSize, posInSet, top, expanded, selected, active, onClick, onDoubleClick, onContextMenu, size = "small", guides, drop }: TreeItemProps) {
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={level}
      aria-setsize={setSize}
      aria-posinset={posInSet}
      aria-expanded={expanded}
      aria-selected={selected}
      aria-checked={node.checked}
      aria-disabled={node.disabled || undefined}
      aria-busy={node.loading || undefined}
      data-slot="tree-item"
      data-node={node.id}
      data-drop={drop}
      data-size={size}
      data-active={active ? "" : undefined}
      data-selected={selected ? "" : undefined}
      data-disabled={node.disabled ? "" : undefined}
      style={{ top, paddingInlineStart: `calc(var(--by-space-inline-sm) + ${level - 1} * var(--by-size-icon-md))` }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={cn(classes.row, treeVariants.size[size])}
    >
      <TreeGuides guides={guides ?? Array.from({ length: level - 1 }, () => ({ end: false, strong: false }))} />
      {expanded !== undefined ? (
        <span data-slot="tree-chevron" data-expanded={expanded ? "" : undefined} className={cn(classes.chevron)}>
          <Icon icon={ChevronRight} />
        </span>
      ) : (
        <span className="size-icon-md shrink-0" />
      )}
      {node.checked !== undefined ? (
        <span aria-hidden="true" data-slot="tree-tick" data-checked={node.checked ? "" : undefined} className={classes.tick}>
          {node.checked ? <Icon icon={Checkmark} /> : null}
        </span>
      ) : null}
      {node.icon ? (
        <span aria-hidden="true" className={classes.icon}>
          {node.icon}
        </span>
      ) : null}
      <span title={node.label} className={node.meta && node.metaShrinks ? classes.labelFirst : classes.label}>{node.label}</span>
      {node.meta ? (
        <span data-slot="tree-meta" className={node.metaShrinks ? classes.metaShrinks : classes.meta}>
          {node.meta}
        </span>
      ) : null}
      {node.action ? (
        <span data-slot="tree-action" className={cn(classes.action, node.meta ? null : "ms-auto")}>
          {node.action}
        </span>
      ) : null}
      {drop === "before" || drop === "after" ? <span aria-hidden="true" data-slot="tree-drop" data-at={drop} className={classes.drop} /> : null}
    </div>
  );
}

/** The row indices to render: the visible window, plus the active row so aria-activedescendant always names an element. */
function renderedIndices(first: number, last: number, active: number, count: number): number[] {
  const indices = Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i);
  if (active < count && (active < first || active >= last)) indices.push(active);
  return indices;
}

/** The keys held during a click, a double-click or Enter. */
export interface TreeModifiers {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** How a node came to be selected. */
export interface TreeSelectDetails {
  reason: "click" | "space" | "enter" | "contextmenu";
  /** The keys held during a click or Enter (Ctrl or Cmd + Enter opens a new tab in Mightyconsole). */
  modifiers?: TreeModifiers;
}

/** How a node was activated: the keys held during Enter or the double-click. */
export interface TreeActionDetails {
  modifiers: TreeModifiers;
}

const modifiersOf = (event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): TreeModifiers => ({ ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey });

export interface TreeProps {
  /** The top-level nodes. */
  nodes: readonly TreeNode[];
  /** Expanded node ids (controlled); `defaultExpanded` when uncontrolled. */
  expanded?: readonly string[];
  defaultExpanded?: readonly string[];
  /** Called with the new expanded ids, and the node that changed (load its children if needed). */
  onExpandedChange?: (expanded: string[], node: TreeNode, isExpanded: boolean) => void;
  /** The selected node id (controlled); `defaultSelected` when uncontrolled. */
  selected?: string | null;
  defaultSelected?: string | null;
  /**
   * A node was selected: `details.reason` says how (a click, Space, Enter or the context menu) and,
   * for a click or Enter, `details.modifiers` the keys held, so an app can open a plain click in
   * place and Ctrl or Cmd + click in a new tab (Mightyconsole).
   */
  onSelectedChange?: (id: string, node: TreeNode, details: TreeSelectDetails) => void;
  /** Enter or a double-click on a node (open a table), with the keys held. */
  onAction?: (node: TreeNode, details: TreeActionDetails) => void;
  /** Retry loading a node's children after an error (Enter on the error row, or its Retry button). */
  onRetry?: (node: TreeNode) => void;
  /** Shows only nodes whose label contains this text, with their ancestors expanded. */
  filter?: string;
  /** The tree's accessible name. */
  "aria-label"?: string;
  /** Row height: `small` (size.control.sm, the default) or `medium` (size.control.md, Fluent's medium tree item). */
  size?: TreeSize;
  /** Rows rendered above and below the visible ones. */
  overscan?: number;
  /** Text of the loading row. */
  loadingText?: string;
  /** Text of the Retry button. */
  retryText?: string;
  /** Shown when there are no nodes. */
  emptyText?: ReactNode;
  /**
   * Brings a node into view and makes it the active row, without moving focus (Mightyconsole's tree
   * following the focused tab): each new `seq` scrolls once, as soon as the node is shown (a node
   * whose parent is still loading is scrolled to when it appears).
   */
  scrollTo?: { id: string; seq: number } | null;
  /** Where a drag over the tree would land: a line beside the node, or the node itself filled. The app runs the drag; each row carries its node's id in data-node. */
  drop?: TreeDrop | null;
  /** Extra classes (give the tree a height: h-full in a sized panel), merged after the component's own. */
  className?: string;
  /** Reaches the tree element. */
  ref?: Ref<HTMLDivElement>;
}

/** The tree: a scroll container (role="tree") of virtualized rows (role="treeitem"). */
export function Tree({
  nodes = [],
  expanded: expandedProp,
  defaultExpanded = [],
  onExpandedChange,
  selected: selectedProp,
  defaultSelected = null,
  onSelectedChange,
  onAction,
  onRetry,
  filter = "",
  "aria-label": labelProp,
  size = "small",
  overscan = 8,
  loadingText: loadingTextProp,
  retryText: retryTextProp,
  emptyText: emptyTextProp,
  scrollTo = null,
  drop = null,
  className,
  ref,
}: TreeProps) {
  const { s } = useUiStrings();
  const label = labelProp === undefined ? s.tree : labelProp;
  const loadingText = loadingTextProp === undefined ? s.loadingMore : loadingTextProp;
  const retryText = retryTextProp === undefined ? s.retry : retryTextProp;
  const emptyText = emptyTextProp === undefined ? s.nothingToShow : emptyTextProp;
  const [expandedState, setExpandedState] = useState<readonly string[]>(defaultExpanded);
  const [selectedState, setSelectedState] = useState<string | null>(defaultSelected);
  const expandedList = expandedProp ?? expandedState;
  const selected = selectedProp === undefined ? selectedState : selectedProp;

  const { nodes: shown, open: filterOpen } = useMemo(() => filterNodes(nodes, filter), [nodes, filter]);
  const expandedSet = useMemo(() => new Set([...expandedList, ...filterOpen]), [expandedList, filterOpen]);
  const rows = useMemo(() => flattenTree(shown, expandedSet), [shown, expandedSet]);

  const [activeKey, setActiveKey] = useState<string | null>(null);
  const activeIndex = Math.max(0, rows.findIndex((row) => row.key === activeKey));
  const active = rows[activeIndex];
  // The active row's parent draws its guide stronger, so the active row's siblings read as a group.
  const strongGuide = active?.parentId ?? null;

  const container = useRef<HTMLDivElement | null>(null);
  const [rowToken, rowFallback] = ROW_TOKEN[size];
  const [rowHeight, setRowHeight] = useState(rowFallback);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(0);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      container.current = element;
      if (element) {
        setRowHeight(tokenPx(element, rowToken, rowFallback));
        setViewport(element.clientHeight);
      }
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    [ref, rowToken, rowFallback],
  );
  useEffect(() => {
    const element = container.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      setViewport(element.clientHeight);
      setRowHeight(tokenPx(element, rowToken, rowFallback));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [rowToken, rowFallback]);

  // jsdom and a not-yet-laid-out panel report 0: render a screenful anyway.
  const height = viewport || rowHeight * 30;
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / rowHeight) + overscan);

  const idFor = useCallback((key: string) => `tree-${label.replace(/\W+/g, "-")}-${key.replace(/\W+/g, "-")}`, [label]);

  const scrollIntoView = (index: number) => {
    const element = container.current;
    if (!element) return;
    const top = index * rowHeight;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + rowHeight > element.scrollTop + (element.clientHeight || height)) element.scrollTop = top + rowHeight - (element.clientHeight || height);
    setScrollTop(element.scrollTop);
  };

  // scrollTo: once per seq, when its node is among the rows. Focus stays where it is.
  const scrolled = useRef<number | null>(null);
  useEffect(() => {
    if (!scrollTo || scrolled.current === scrollTo.seq) return;
    const index = rows.findIndex((row) => row.kind === "node" && row.node.id === scrollTo.id);
    if (index < 0) return;
    scrolled.current = scrollTo.seq;
    setActiveKey(rows[index]!.key);
    scrollIntoView(index);
    // scrollIntoView reads the latest rows and height; nothing else should run it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the target or the rows change
  }, [scrollTo?.seq, scrollTo?.id, rows]);

  const moveTo = (index: number) => {
    const row = rows[Math.min(rows.length - 1, Math.max(0, index))];
    if (!row) return;
    setActiveKey(row.key);
    scrollIntoView(rows.indexOf(row));
  };

  const setExpanded = (node: TreeNode, isExpanded: boolean) => {
    const next = isExpanded ? [...new Set([...expandedList, node.id])] : expandedList.filter((id) => id !== node.id);
    if (expandedProp === undefined) setExpandedState(next);
    onExpandedChange?.(next, node, isExpanded);
  };

  const select = (node: TreeNode, details: TreeSelectDetails) => {
    if (node.disabled) return;
    if (selectedProp === undefined) setSelectedState(node.id);
    onSelectedChange?.(node.id, node, details);
  };

  const typeahead = useRef({ text: "", at: 0 });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Alt with an arrow is the app's (Mightyconsole moves the row with it).
    if (!active || (event.altKey && event.key.startsWith("Arrow"))) return;
    const node = active.node;
    const isOpen = expandedSet.has(node.id);
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    switch (event.key) {
      case "ArrowDown":
        handled();
        moveTo(activeIndex + 1);
        return;
      case "ArrowUp":
        handled();
        moveTo(activeIndex - 1);
        return;
      case "Home":
        handled();
        moveTo(0);
        return;
      case "End":
        handled();
        moveTo(rows.length - 1);
        return;
      case "ArrowRight":
        handled();
        if (active.kind !== "node") return;
        if (expandable(node) && !isOpen) setExpanded(node, true);
        else if (isOpen) moveTo(activeIndex + 1);
        return;
      case "ArrowLeft":
        handled();
        if (active.kind === "node" && isOpen && expandable(node)) setExpanded(node, false);
        else if (active.parentId) moveTo(rows.findIndex((row) => row.key === active.parentId));
        return;
      case "Enter":
        handled();
        if (active.kind === "error") onRetry?.(node);
        else if (active.kind === "node" && !node.disabled) {
          select(node, { reason: "enter", modifiers: modifiersOf(event) });
          onAction?.(node, { modifiers: modifiersOf(event) });
        }
        return;
      case " ":
        handled();
        if (active.kind === "node") select(node, { reason: "space" });
        return;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const now = Date.now();
          const state = typeahead.current;
          state.text = now - state.at > 700 ? event.key.toLowerCase() : state.text + event.key.toLowerCase();
          state.at = now;
          const order = [...rows.slice(activeIndex + 1), ...rows.slice(0, activeIndex + 1)];
          const match = order.find((row) => row.kind === "node" && row.node.label.toLowerCase().startsWith(state.text));
          if (match) {
            handled();
            moveTo(rows.indexOf(match));
          }
        }
    }
  };

  const onRowClick = (row: Row, event: MouseEvent) => {
    setActiveKey(row.key);
    if (row.kind !== "node") return;
    const target = event.target as Element;
    if (target.closest('[data-slot="tree-action"]')) return;
    if (target.closest('[data-slot="tree-chevron"]') && expandable(row.node)) {
      setExpanded(row.node, !expandedSet.has(row.node.id));
      return;
    }
    select(row.node, { reason: "click", modifiers: modifiersOf(event) });
  };

  if (rows.length === 0) {
    return (
      <div data-slot="tree" role="tree" aria-label={label} className={cn(classes.root, className)} ref={setRef}>
        <p data-slot="tree-empty" role="none" className="p-inset-sm text-body-1 text-fg-muted">
          {emptyText}
        </p>
      </div>
    );
  }

  return (
    <div
      data-slot="tree"
      role="tree"
      aria-label={label}
      aria-activedescendant={active ? idFor(active.key) : undefined}
      tabIndex={0}
      ref={setRef}
      onKeyDown={onKeyDown}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      className={cn(classes.root, className)}
    >
      <div style={{ height: rows.length * rowHeight, position: "relative" }}>
        {renderedIndices(first, last, activeIndex, rows.length).map((index) => {
          const row = rows[index]!;
          const { node } = row;
          const isOpen = expandedSet.has(node.id);
          const common = {
            id: idFor(row.key),
            role: "treeitem",
            "aria-level": row.level,
            "aria-setsize": row.setSize,
            "aria-posinset": row.posInSet,
            "data-active": row.key === active?.key ? "" : undefined,
            style: { top: index * rowHeight, paddingInlineStart: `calc(var(--by-space-inline-sm) + ${row.level - 1} * var(--by-size-icon-md))` },
          } as const;
          if (row.kind === "loading") {
            return (
              <div key={row.key} {...common} data-slot="tree-loading" aria-disabled="true" aria-busy="true" onClick={() => setActiveKey(row.key)} data-size={size} className={cn(classes.row, treeVariants.size[size], classes.status)}>
                <TreeGuides guides={guidesFor(row.lineage, strongGuide)} />
                <span className="size-icon-md shrink-0" />
                {loadingText}
              </div>
            );
          }
          if (row.kind === "error") {
            return (
              <div key={row.key} {...common} data-slot="tree-error" data-size={size} onClick={() => setActiveKey(row.key)} className={cn(classes.row, treeVariants.size[size])}>
                <TreeGuides guides={guidesFor(row.lineage, strongGuide)} />
                <span className="size-icon-md shrink-0" />
                <span className={classes.error}>{node.error}</span>
                {onRetry ? (
                  <button type="button" tabIndex={-1} data-slot="tree-retry" onClick={() => onRetry(node)} className={cn(classes.retry)}>
                    {retryText}
                  </button>
                ) : null}
              </div>
            );
          }
          return (
            <TreeItem
              key={row.key}
              id={common.id}
              node={node}
              level={row.level}
              setSize={row.setSize}
              posInSet={row.posInSet}
              top={index * rowHeight}
              expanded={expandable(node) ? isOpen : undefined}
              selected={node.id === selected}
              active={row.key === active?.key}
              guides={guidesFor(row.lineage, strongGuide)}
              drop={drop?.id === node.id ? drop.at : undefined}
              onClick={(event) => onRowClick(row, event)}
              onDoubleClick={(event) => {
                if (node.disabled || (event.target as Element).closest('[data-slot="tree-action"]')) return;
                onAction?.(node, { modifiers: modifiersOf(event) });
              }}
              // A context menu (ContextMenu around the tree) acts on the row it was opened on:
              // select it first, as a click would. The event is not stopped, so the menu opens.
              onContextMenu={() => {
                setActiveKey(row.key);
                select(node, { reason: "contextmenu" });
              }}
              size={size}
            />
          );
        })}
      </div>
    </div>
  );
}
