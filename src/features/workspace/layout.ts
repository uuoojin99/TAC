/**
 * Split layout of one tab: a binary tree whose leaves are panes.
 *
 * "row" splits place children side by side (a vertical divider);
 * "column" splits stack them (a horizontal divider). `ratio` is the share
 * of the first child. All functions are pure and return a new tree.
 */

export type PaneId = string;
export type SplitDirection = "row" | "column";
export type Direction = "left" | "right" | "up" | "down";

export type LayoutNode =
  | { type: "pane"; id: PaneId }
  | {
      type: "split";
      id: string;
      direction: SplitDirection;
      ratio: number;
      children: [LayoutNode, LayoutNode];
    };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DividerRect {
  splitId: string;
  direction: SplitDirection;
  /** The area of the whole split, to turn a pointer position into a ratio. */
  area: Rect;
  /** Where the divider line sits (zero width or height). */
  line: Rect;
}

export const MIN_RATIO = 0.1;
export const MAX_RATIO = 0.9;

export const clampRatio = (r: number) =>
  Number.isFinite(r) ? Math.min(MAX_RATIO, Math.max(MIN_RATIO, r)) : 0.5;

export function pane(id: PaneId): LayoutNode {
  return { type: "pane", id };
}

export function paneIds(node: LayoutNode): PaneId[] {
  return node.type === "pane" ? [node.id] : node.children.flatMap(paneIds);
}

/** Replaces pane `target` with a split holding it and a new pane after it. */
export function splitPane(
  root: LayoutNode,
  target: PaneId,
  direction: SplitDirection,
  newPane: PaneId,
  splitId: string,
): LayoutNode {
  if (root.type === "pane") {
    if (root.id !== target) return root;
    return { type: "split", id: splitId, direction, ratio: 0.5, children: [root, pane(newPane)] };
  }
  const [a, b] = root.children;
  const na = splitPane(a, target, direction, newPane, splitId);
  const nb = na === a ? splitPane(b, target, direction, newPane, splitId) : b;
  return na === a && nb === b ? root : { ...root, children: [na, nb] };
}

export type DockSide = "left" | "right" | "top" | "bottom";

/** Puts `other` next to the whole of `root`, taking half of it. */
export function dock(
  root: LayoutNode,
  other: LayoutNode,
  side: DockSide,
  splitId: string,
): LayoutNode {
  const direction: SplitDirection = side === "left" || side === "right" ? "row" : "column";
  const first = side === "left" || side === "top";
  return {
    type: "split",
    id: splitId,
    direction,
    ratio: 0.5,
    children: first ? [other, root] : [root, other],
  };
}

/**
 * Which side of an area a dragged tab would dock to, for a pointer at
 * (`x`, `y`) given as fractions of the area. `null` in the middle.
 */
export function dropSide(x: number, y: number, edge = 0.34): DockSide | null {
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const near: [DockSide, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  near.sort((a, b) => a[1] - b[1]);
  const [side, distance] = near[0]!;
  return distance < edge ? side : null;
}

/** The half of the area a tab docked to `side` would take. */
export function dockRect(side: DockSide): Rect {
  switch (side) {
    case "left":
      return { x: 0, y: 0, w: 0.5, h: 1 };
    case "right":
      return { x: 0.5, y: 0, w: 0.5, h: 1 };
    case "top":
      return { x: 0, y: 0, w: 1, h: 0.5 };
    case "bottom":
      return { x: 0, y: 0.5, w: 1, h: 0.5 };
  }
}

/** Removes a pane; its sibling takes the parent's place. `null` if none left. */
export function removePane(root: LayoutNode, target: PaneId): LayoutNode | null {
  if (root.type === "pane") return root.id === target ? null : root;
  const [a, b] = root.children;
  const na = removePane(a, target);
  if (na === null) return b;
  const nb = removePane(b, target);
  if (nb === null) return a;
  return na === a && nb === b ? root : { ...root, children: [na, nb] };
}

export function setRatio(root: LayoutNode, splitId: string, ratio: number): LayoutNode {
  if (root.type === "pane") return root;
  if (root.id === splitId) return { ...root, ratio: clampRatio(ratio) };
  const [a, b] = root.children;
  const na = setRatio(a, splitId, ratio);
  const nb = setRatio(b, splitId, ratio);
  return na === a && nb === b ? root : { ...root, children: [na, nb] };
}

/** Pane and divider positions as fractions of the tab area. */
export function computeRects(
  root: LayoutNode,
  area: Rect = { x: 0, y: 0, w: 1, h: 1 },
): { panes: Map<PaneId, Rect>; dividers: DividerRect[] } {
  const panes = new Map<PaneId, Rect>();
  const dividers: DividerRect[] = [];
  const walk = (node: LayoutNode, r: Rect) => {
    if (node.type === "pane") {
      panes.set(node.id, r);
      return;
    }
    const [a, b] = node.children;
    if (node.direction === "row") {
      const wa = r.w * node.ratio;
      walk(a, { x: r.x, y: r.y, w: wa, h: r.h });
      walk(b, { x: r.x + wa, y: r.y, w: r.w - wa, h: r.h });
      dividers.push({
        splitId: node.id,
        direction: "row",
        area: r,
        line: { x: r.x + wa, y: r.y, w: 0, h: r.h },
      });
    } else {
      const ha = r.h * node.ratio;
      walk(a, { x: r.x, y: r.y, w: r.w, h: ha });
      walk(b, { x: r.x, y: r.y + ha, w: r.w, h: r.h - ha });
      dividers.push({
        splitId: node.id,
        direction: "column",
        area: r,
        line: { x: r.x, y: r.y + ha, w: r.w, h: 0 },
      });
    }
  };
  walk(root, area);
  return { panes, dividers };
}

const EPS = 1e-9;

/** The pane next to `from` in `dir`, preferring the most overlap. */
export function neighbor(root: LayoutNode, from: PaneId, dir: Direction): PaneId | null {
  const { panes } = computeRects(root);
  const src = panes.get(from);
  if (!src) return null;
  let best: { id: PaneId; overlap: number; dist: number } | null = null;
  for (const [id, r] of panes) {
    if (id === from) continue;
    let touches: boolean;
    let overlap: number;
    if (dir === "left" || dir === "right") {
      touches =
        dir === "left" ? Math.abs(r.x + r.w - src.x) < EPS : Math.abs(src.x + src.w - r.x) < EPS;
      overlap = Math.min(src.y + src.h, r.y + r.h) - Math.max(src.y, r.y);
    } else {
      touches =
        dir === "up" ? Math.abs(r.y + r.h - src.y) < EPS : Math.abs(src.y + src.h - r.y) < EPS;
      overlap = Math.min(src.x + src.w, r.x + r.w) - Math.max(src.x, r.x);
    }
    if (!touches || overlap <= EPS) continue;
    const dist =
      dir === "left" || dir === "right"
        ? Math.abs(r.y + r.h / 2 - (src.y + src.h / 2))
        : Math.abs(r.x + r.w / 2 - (src.x + src.w / 2));
    if (
      !best ||
      overlap > best.overlap + EPS ||
      (Math.abs(overlap - best.overlap) < EPS && dist < best.dist)
    ) {
      best = { id, overlap, dist };
    }
  }
  return best?.id ?? null;
}

/**
 * Moves the nearest divider around pane `target` that runs across `dir`
 * by `step` (a fraction of that split's size), in the direction of `dir`.
 */
export function resizePane(
  root: LayoutNode,
  target: PaneId,
  dir: Direction,
  step = 0.05,
): LayoutNode {
  const direction: SplitDirection = dir === "left" || dir === "right" ? "row" : "column";
  const delta = dir === "right" || dir === "down" ? step : -step;

  // Splits from the root down to the pane.
  const path: Extract<LayoutNode, { type: "split" }>[] = [];
  const find = (node: LayoutNode): boolean => {
    if (node.type === "pane") return node.id === target;
    path.push(node);
    if (find(node.children[0]) || find(node.children[1])) return true;
    path.pop();
    return false;
  };
  if (!find(root)) return root;

  for (let i = path.length - 1; i >= 0; i--) {
    const split = path[i]!;
    if (split.direction === direction) return setRatio(root, split.id, split.ratio + delta);
  }
  return root;
}
