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

  it("splits the active pane with the same shell and focuses the new pane", () => {
    const s = split();
    const tab = activeTabOf(s)!;
    expect(paneIds(tab.root)).toEqual(["p1", "p2", "p3"]);
    expect(tab.activePane).toBe("p3");
    expect(s.panes.p3).toEqual({ target: local("powershell") });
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
