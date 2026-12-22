import { describe, expect, it } from "vitest";
import { paneIds } from "./layout";
import {
  activeTabOf,
  emptyWorkspace,
  workspaceReducer as reduce,
  type SessionTarget,
  type WorkspaceAction,
  type WorkspaceState,
} from "./model";

const local = (shellId: string): SessionTarget => ({ kind: "local", shellId });

const run = (actions: WorkspaceAction[], state: WorkspaceState = emptyWorkspace) =>
  actions.reduce(reduce, state);

const twoTabs = () =>
  run([
    { type: "newTab", tabId: "t1", paneId: "p1", target: local("powershell") },
    { type: "newTab", tabId: "t2", paneId: "p2", target: local("cmd") },
  ]);

describe("tabs", () => {
  it("opens new tabs after the active one and selects them", () => {
    let s = twoTabs();
    s = reduce(s, { type: "selectTab", tabId: "t1" });
    s = reduce(s, { type: "newTab", tabId: "t3", paneId: "p3", target: local("cmd") });
    expect(s.tabs.map((t) => t.id)).toEqual(["t1", "t3", "t2"]);
    expect(s.activeTab).toBe("t3");
    expect(s.panes.p3).toEqual({ target: local("cmd") });
  });

  it("closing the active tab selects its right neighbour, else the left", () => {
    let s = run([{ type: "newTab", tabId: "t3", paneId: "p3", target: local("cmd") }], twoTabs());
    s = reduce(s, { type: "selectTab", tabId: "t2" });
    s = reduce(s, { type: "closeTab", tabId: "t2" });
    expect(s.activeTab).toBe("t3");
    s = reduce(s, { type: "closeTab", tabId: "t3" });
    expect(s.activeTab).toBe("t1");
    s = reduce(s, { type: "closeTab", tabId: "t1" });
    expect(s).toEqual(emptyWorkspace);
  });

  it("cycles through tabs in both directions", () => {
    let s = twoTabs();
    s = reduce(s, { type: "cycleTab", offset: 1 });
    expect(s.activeTab).toBe("t1");
    s = reduce(s, { type: "cycleTab", offset: -1 });
    expect(s.activeTab).toBe("t2");
  });

  it("moves, renames and duplicates tabs", () => {
    let s = twoTabs();
    s = reduce(s, { type: "moveTab", tabId: "t2", toIndex: 0 });
    expect(s.tabs.map((t) => t.id)).toEqual(["t2", "t1"]);

    s = reduce(s, { type: "renameTab", tabId: "t2", title: "  서버 로그  " });
    expect(s.tabs[0]!.title).toBe("서버 로그");
    s = reduce(s, { type: "duplicateTab", tabId: "t3", paneId: "p3" });
    expect(s.tabs.map((t) => t.id)).toEqual(["t2", "t3", "t1"]);
    expect(activeTabOf(s)!.title).toBe("서버 로그");
    expect(s.panes.p3).toEqual({ target: local("cmd") });

    s = reduce(s, { type: "renameTab", tabId: "t2", title: "   " });
    expect(s.tabs[0]!.title).toBeNull();
  });
});

describe("panes", () => {
  const split = () =>
    run([
      { type: "newTab", tabId: "t1", paneId: "p1", target: local("powershell") },
      { type: "split", direction: "row", paneId: "p2", splitId: "s1" },
      { type: "split", direction: "column", paneId: "p3", splitId: "s2" },
    ]);

  it("splits the active pane into a new-tab page and focuses it", () => {
    const s = split();
    const tab = activeTabOf(s)!;
    expect(paneIds(tab.root)).toEqual(["p1", "p2", "p3"]);
    expect(tab.activePane).toBe("p3");
    expect(s.panes.p3).toEqual({ target: null });
    const picked = reduce(s, { type: "setTarget", paneId: "p3", target: local("cmd") });
    expect(picked.panes.p3).toEqual({ target: local("cmd") });
  });

  it("moves focus between panes", () => {
    let s = split();
    s = reduce(s, { type: "focusDirection", direction: "left" });
    expect(activeTabOf(s)!.activePane).toBe("p1");
    s = reduce(s, { type: "focusDirection", direction: "left" });
    expect(activeTabOf(s)!.activePane).toBe("p1");
  });

  it("closing a pane focuses a neighbour; the last pane closes the tab", () => {
    let s = split();
    s = reduce(s, { type: "closePane", paneId: "p3" });
    expect(activeTabOf(s)!.activePane).toBe("p2");
    expect(s.panes.p3).toBeUndefined();
    s = reduce(s, { type: "closePane", paneId: "p2" });
    s = reduce(s, { type: "closePane", paneId: "p1" });
    expect(s.tabs).toHaveLength(0);
    expect(s.panes).toEqual({});
  });

  it("resizes the active pane and sets ratios from dragging", () => {
    let s = split();
    s = reduce(s, { type: "resizePane", direction: "up" });
    const root = activeTabOf(s)!.root;
    expect(
      root.type === "split" && root.children[1].type === "split" && root.children[1].ratio,
    ).toBeCloseTo(0.45);
    s = reduce(s, { type: "setRatio", tabId: "t1", splitId: "s1", ratio: 0.3 });
    const r2 = activeTabOf(s)!.root;
    expect(r2.type === "split" && r2.ratio).toBeCloseTo(0.3);
  });

  it("focusing a pane in another tab selects that tab", () => {
    let s = run([{ type: "newTab", tabId: "t2", paneId: "q1", target: local("cmd") }], split());
    s = reduce(s, { type: "focusPane", paneId: "p1" });
    expect(s.activeTab).toBe("t1");
    expect(activeTabOf(s)!.activePane).toBe("p1");
  });
});

describe("moving panes between tabs", () => {
  it("docks a whole tab next to another and back out", () => {
    let s = twoTabs();
    s = reduce(s, { type: "mergeTab", tabId: "t2", into: "t1", side: "left", splitId: "s9" });
    expect(s.tabs.map((t) => t.id)).toEqual(["t1"]);
    const tab = activeTabOf(s)!;
    expect(tab.root).toMatchObject({ type: "split", direction: "row" });
    expect(paneIds(tab.root)).toEqual(["p2", "p1"]);
    expect(tab.activePane).toBe("p2");
    // Panes (and their sessions) are kept.
    expect(Object.keys(s.panes).sort()).toEqual(["p1", "p2"]);

    s = reduce(s, { type: "detachPane", paneId: "p2", tabId: "t3" });
    expect(s.tabs.map((t) => t.id)).toEqual(["t1", "t3"]);
    expect(s.activeTab).toBe("t3");
    expect(paneIds(s.tabs[0]!.root)).toEqual(["p1"]);
    expect(s.tabs[0]!.activePane).toBe("p1");
    // A pane of a split moves to a side of the rest.
    s = reduce(s, { type: "mergeTab", tabId: "t3", into: "t1", side: "right", splitId: "s8" });
    s = reduce(s, { type: "movePane", paneId: "p1", side: "bottom", splitId: "s7" });
    expect(activeTabOf(s)!.root).toMatchObject({
      type: "split",
      direction: "column",
      children: [{ id: "p2" }, { id: "p1" }],
    });
    s = reduce(s, { type: "detachPane", paneId: "p2", tabId: "t3" });
    // A lone pane can't be detached; a tab can't merge into itself.
    expect(reduce(s, { type: "detachPane", paneId: "p2", tabId: "t4" })).toBe(s);
    expect(
      reduce(s, { type: "mergeTab", tabId: "t1", into: "t1", side: "right", splitId: "x" }),
    ).toBe(s);
  });
});
