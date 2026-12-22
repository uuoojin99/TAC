import { describe, expect, it } from "vitest";
import {
  computeRects,
  dock,
  dropSide,
  MAX_RATIO,
  neighbor,
  pane,
  paneIds,
  removePane,
  resizePane,
  setRatio,
  splitPane,
  type LayoutNode,
} from "./layout";

/** a | (b / c) : a on the left, b above c on the right. */
function sample(): LayoutNode {
  let root = pane("a");
  root = splitPane(root, "a", "row", "b", "s1");
  root = splitPane(root, "b", "column", "c", "s2");
  return root;
}

describe("split tree", () => {
  it("splits a pane and lists panes in order", () => {
    expect(paneIds(sample())).toEqual(["a", "b", "c"]);
  });

  it("leaves the tree untouched when the pane is unknown", () => {
    const root = sample();
    expect(splitPane(root, "zzz", "row", "d", "s3")).toBe(root);
    expect(removePane(root, "zzz")).toBe(root);
  });

  it("removing a pane lets its sibling take the parent's place", () => {
    const root = removePane(sample(), "b")!;
    expect(paneIds(root)).toEqual(["a", "c"]);
    expect(root.type === "split" && root.id).toBe("s1");
    expect(removePane(pane("a"), "a")).toBeNull();
  });

  it("computes pane rectangles and dividers", () => {
    const { panes, dividers } = computeRects(sample());
    expect(panes.get("a")).toEqual({ x: 0, y: 0, w: 0.5, h: 1 });
    expect(panes.get("b")).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
    expect(panes.get("c")).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    expect(dividers.map((d) => d.splitId).sort()).toEqual(["s1", "s2"]);
  });

  it("clamps ratios", () => {
    const root = setRatio(sample(), "s1", 5);
    expect(root.type === "split" && root.ratio).toBe(MAX_RATIO);
  });
});

describe("neighbor", () => {
  it("finds panes in each direction", () => {
    const root = sample();
    expect(neighbor(root, "a", "right")).toBe("b");
    expect(neighbor(root, "b", "left")).toBe("a");
    expect(neighbor(root, "c", "left")).toBe("a");
    expect(neighbor(root, "b", "down")).toBe("c");
    expect(neighbor(root, "c", "up")).toBe("b");
    expect(neighbor(root, "a", "left")).toBeNull();
    expect(neighbor(root, "a", "up")).toBeNull();
  });
});

describe("resizePane", () => {
  const ratio = (root: LayoutNode, id: string): number => {
    const find = (n: LayoutNode): number | null =>
      n.type === "pane"
        ? null
        : n.id === id
          ? n.ratio
          : (find(n.children[0]) ?? find(n.children[1]));
    return find(root)!;
  };

  it("moves the nearest divider in the arrow's direction", () => {
    const root = sample();
    expect(ratio(resizePane(root, "a", "right"), "s1")).toBeCloseTo(0.55);
    expect(ratio(resizePane(root, "a", "left"), "s1")).toBeCloseTo(0.45);
    expect(ratio(resizePane(root, "b", "down"), "s2")).toBeCloseTo(0.55);
    expect(ratio(resizePane(root, "c", "up"), "s2")).toBeCloseTo(0.45);
    // c is in the right half: left/right move the outer divider.
    expect(ratio(resizePane(root, "c", "left"), "s1")).toBeCloseTo(0.45);
  });

  it("does nothing when no divider runs that way", () => {
    const root = sample();
    expect(resizePane(root, "a", "up")).toBe(root);
    expect(resizePane(pane("x"), "x", "left")).toEqual(pane("x"));
  });
});

describe("docking", () => {
  it("picks the nearest edge and leaves the middle alone", () => {
    expect(dropSide(0.1, 0.5)).toBe("left");
    expect(dropSide(0.9, 0.4)).toBe("right");
    expect(dropSide(0.5, 0.95)).toBe("bottom");
    expect(dropSide(0.5, 0.05)).toBe("top");
    expect(dropSide(0.5, 0.5)).toBeNull();
    expect(dropSide(1.2, 0.5)).toBeNull();
  });

  it("puts the other layout on the chosen side", () => {
    const d = dock(pane("a"), pane("b"), "left", "s");
    expect(d).toMatchObject({ direction: "row", children: [{ id: "b" }, { id: "a" }] });
    expect(dock(pane("a"), pane("b"), "bottom", "s")).toMatchObject({
      direction: "column",
      children: [{ id: "a" }, { id: "b" }],
    });
  });
});
