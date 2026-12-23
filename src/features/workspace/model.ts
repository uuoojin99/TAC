/**
 * Tabs and their split layouts. A pure reducer: ids are created by the
 * caller and passed in actions, so every transition is deterministic.
 */
import {
  dock,
  neighbor,
  pane,
  paneIds,
  removePane,
  resizePane,
  setRatio,
  splitPane,
  type Direction,
  type DockSide,
  type LayoutNode,
  type PaneId,
  type SplitDirection,
} from "./layout";
import type { SerialSettings, TelnetTarget } from "../line/api";
import type { SshTarget } from "../ssh/api";
import type { FtpTarget } from "../files/api";

/**
 * What a pane connects to. Secrets are never part of it. An SSH target from
 * a saved session carries its id (so Rust can use a saved password) and name.
 */
export type SessionTarget =
  | {
      kind: "local";
      shellId: string;
      name?: string;
      noHistory?: boolean;
      background?: string;
      logOutput?: boolean;
    }
  | ({ kind: "ssh" } & Saved & SshTarget)
  | ({ kind: "telnet" } & Saved & TelnetTarget)
  | ({ kind: "serial" } & Saved & SerialSettings)
  | ({ kind: "ftp" } & Saved & FtpTarget);

/** What a target from a saved session carries besides the connection. */
interface Saved {
  sessionId?: string;
  name?: string;
  /** Don't keep a command history for it. */
  noHistory?: boolean;
  /** Terminal background chosen for this session. */
  background?: string;
  /** Server character set when it is not UTF-8, such as "euc-kr". */
  encoding?: string;
  /** Save the output to a file once connected. */
  logOutput?: boolean;
}

export interface PaneInfo {
  /** `null` while the pane shows the "new tab" page to pick what to open. */
  target: SessionTarget | null;
}

export interface Tab {
  id: string;
  /** Set by the user; `null` means "use the active pane's shell name". */
  title: string | null;
  root: LayoutNode;
  activePane: PaneId;
}

export interface WorkspaceState {
  tabs: Tab[];
  activeTab: string | null;
  panes: Record<PaneId, PaneInfo>;
}

export const emptyWorkspace: WorkspaceState = { tabs: [], activeTab: null, panes: {} };

export type WorkspaceAction =
  | { type: "newTab"; tabId: string; paneId: PaneId; target: SessionTarget | null }
  | { type: "setTarget"; paneId: PaneId; target: SessionTarget }
  /** Moves every pane of tab `tabId` into tab `into`, on one side of it. */
  | { type: "mergeTab"; tabId: string; into: string; side: DockSide; splitId: string }
  /** Moves a pane of a split to one side of the rest of its tab. */
  | { type: "movePane"; paneId: PaneId; side: DockSide; splitId: string }
  /** Takes a pane out of its split into a tab of its own. */
  | { type: "detachPane"; paneId: PaneId; tabId: string }
  | { type: "duplicateTab"; tabId: string; paneId: PaneId }
  | { type: "closeTab"; tabId: string }
  | { type: "closePane"; paneId: PaneId }
  | { type: "selectTab"; tabId: string }
  | { type: "cycleTab"; offset: 1 | -1 }
  | { type: "moveTab"; tabId: string; toIndex: number }
  | { type: "renameTab"; tabId: string; title: string | null }
  | {
      type: "split";
      direction: SplitDirection;
      paneId: PaneId;
      splitId: string;
    }
  | { type: "focusPane"; paneId: PaneId }
  | { type: "focusDirection"; direction: Direction }
  | { type: "resizePane"; direction: Direction }
  | { type: "setRatio"; tabId: string; splitId: string; ratio: number };

export function activeTabOf(state: WorkspaceState): Tab | null {
  return state.tabs.find((t) => t.id === state.activeTab) ?? null;
}

export function tabOfPane(state: WorkspaceState, paneId: PaneId): Tab | null {
  return state.tabs.find((t) => paneIds(t.root).includes(paneId)) ?? null;
}

const MAX_TITLE = 100;

/** First pane of the subtree next to `target` in its parent split. */
function siblingPane(root: LayoutNode, target: PaneId): PaneId | null {
  if (root.type === "pane") return null;
  const [a, b] = root.children;
  if (a.type === "pane" && a.id === target) return paneIds(b)[0] ?? null;
  if (b.type === "pane" && b.id === target) return paneIds(a).at(-1) ?? null;
  return siblingPane(a, target) ?? siblingPane(b, target);
}

function updateTab(state: WorkspaceState, tabId: string, fn: (t: Tab) => Tab): WorkspaceState {
  let changed = false;
  const tabs = state.tabs.map((t) => {
    if (t.id !== tabId) return t;
    const next = fn(t);
    changed ||= next !== t;
    return next;
  });
  return changed ? { ...state, tabs } : state;
}

function withoutPanes(panes: Record<PaneId, PaneInfo>, ids: PaneId[]): Record<PaneId, PaneInfo> {
  const next = { ...panes };
  for (const id of ids) delete next[id];
  return next;
}

function closeTab(state: WorkspaceState, tabId: string): WorkspaceState {
  const index = state.tabs.findIndex((t) => t.id === tabId);
  if (index < 0) return state;
  const tab = state.tabs[index]!;
  const tabs = state.tabs.filter((t) => t.id !== tabId);
  let activeTab = state.activeTab;
  if (activeTab === tabId) {
    // Like a browser: the tab to the right, else the one to the left.
    activeTab = (tabs[index] ?? tabs[index - 1])?.id ?? null;
  }
  return { tabs, activeTab, panes: withoutPanes(state.panes, paneIds(tab.root)) };
}

export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case "newTab": {
      const tab: Tab = {
        id: action.tabId,
        title: null,
        root: pane(action.paneId),
        activePane: action.paneId,
      };
      const index = state.tabs.findIndex((t) => t.id === state.activeTab);
      const tabs = [...state.tabs];
      tabs.splice(index < 0 ? tabs.length : index + 1, 0, tab);
      return {
        tabs,
        activeTab: tab.id,
        panes: { ...state.panes, [action.paneId]: { target: action.target } },
      };
    }

    case "duplicateTab": {
      const tab = activeTabOf(state);
      const info = tab && state.panes[tab.activePane];
      if (!tab || !info) return state;
      const next = workspaceReducer(state, {
        type: "newTab",
        tabId: action.tabId,
        paneId: action.paneId,
        target: info.target,
      });
      return tab.title === null
        ? next
        : updateTab(next, action.tabId, (t) => ({ ...t, title: tab.title }));
    }

    case "closeTab":
      return closeTab(state, action.tabId);

    case "setTarget":
      return action.paneId in state.panes
        ? { ...state, panes: { ...state.panes, [action.paneId]: { target: action.target } } }
        : state;

    case "mergeTab": {
      if (action.tabId === action.into) return state;
      const source = state.tabs.find((t) => t.id === action.tabId);
      const into = state.tabs.find((t) => t.id === action.into);
      if (!source || !into) return state;
      const tabs = state.tabs
        .filter((t) => t.id !== source.id)
        .map((t) =>
          t.id === into.id
            ? {
                ...t,
                root: dock(t.root, source.root, action.side, action.splitId),
                activePane: source.activePane,
              }
            : t,
        );
      return { ...state, tabs, activeTab: into.id };
    }

    case "movePane": {
      const tab = tabOfPane(state, action.paneId);
      if (!tab || tab.root.type === "pane") return state;
      const rest = removePane(tab.root, action.paneId)!;
      return updateTab(state, tab.id, (t) => ({
        ...t,
        root: dock(rest, pane(action.paneId), action.side, action.splitId),
        activePane: action.paneId,
      }));
    }

    case "detachPane": {
      const tab = tabOfPane(state, action.paneId);
      if (!tab || tab.root.type === "pane") return state;
      const root = removePane(tab.root, action.paneId)!;
      const remaining = paneIds(root);
      const newTab: Tab = {
        id: action.tabId,
        title: null,
        root: pane(action.paneId),
        activePane: action.paneId,
      };
      const tabs = state.tabs.flatMap((t) =>
        t.id === tab.id
          ? [
              {
                ...t,
                root,
                activePane: remaining.includes(t.activePane) ? t.activePane : remaining[0]!,
              },
              newTab,
            ]
          : [t],
      );
      return { ...state, tabs, activeTab: newTab.id };
    }

    case "closePane": {
      const tab = tabOfPane(state, action.paneId);
      if (!tab) return state;
      const root = removePane(tab.root, action.paneId);
      if (root === null) return closeTab(state, tab.id);
      const remaining = paneIds(root);
      // The pane that takes over the closed pane's space gets the focus.
      const activePane =
        tab.activePane === action.paneId
          ? (siblingPane(tab.root, action.paneId) ?? remaining[0]!)
          : tab.activePane;
      const next = updateTab(state, tab.id, (t) => ({
        ...t,
        root,
        activePane: remaining.includes(activePane) ? activePane : remaining[0]!,
      }));
      return { ...next, panes: withoutPanes(next.panes, [action.paneId]) };
    }

    case "selectTab":
      return state.tabs.some((t) => t.id === action.tabId) && state.activeTab !== action.tabId
        ? { ...state, activeTab: action.tabId }
        : state;

    case "cycleTab": {
      if (state.tabs.length < 2) return state;
      const index = state.tabs.findIndex((t) => t.id === state.activeTab);
      const n = state.tabs.length;
      return { ...state, activeTab: state.tabs[(index + action.offset + n) % n]!.id };
    }

    case "moveTab": {
      const from = state.tabs.findIndex((t) => t.id === action.tabId);
      if (from < 0) return state;
      const to = Math.max(0, Math.min(state.tabs.length - 1, action.toIndex));
      if (from === to) return state;
      const tabs = [...state.tabs];
      const [tab] = tabs.splice(from, 1);
      tabs.splice(to, 0, tab!);
      return { ...state, tabs };
    }

    case "renameTab": {
      const title = action.title?.trim().slice(0, MAX_TITLE) || null;
      return updateTab(state, action.tabId, (t) => (t.title === title ? t : { ...t, title }));
    }

    case "split": {
      // The new pane starts on the "new tab" page, so any session can go there.
      const tab = activeTabOf(state);
      if (!tab) return state;
      const next = updateTab(state, tab.id, (t) => ({
        ...t,
        root: splitPane(t.root, t.activePane, action.direction, action.paneId, action.splitId),
        activePane: action.paneId,
      }));
      return { ...next, panes: { ...next.panes, [action.paneId]: { target: null } } };
    }

    case "focusPane": {
      const tab = tabOfPane(state, action.paneId);
      if (!tab) return state;
      const next = updateTab(state, tab.id, (t) =>
        t.activePane === action.paneId ? t : { ...t, activePane: action.paneId },
      );
      return next.activeTab === tab.id ? next : { ...next, activeTab: tab.id };
    }

    case "focusDirection": {
      const tab = activeTabOf(state);
      if (!tab) return state;
      const target = neighbor(tab.root, tab.activePane, action.direction);
      return target ? workspaceReducer(state, { type: "focusPane", paneId: target }) : state;
    }

    case "resizePane": {
      const tab = activeTabOf(state);
      if (!tab) return state;
      return updateTab(state, tab.id, (t) => {
        const root = resizePane(t.root, t.activePane, action.direction);
        return root === t.root ? t : { ...t, root };
      });
    }

    case "setRatio":
      return updateTab(state, action.tabId, (t) => {
        const root = setRatio(t.root, action.splitId, action.ratio);
        return root === t.root ? t : { ...t, root };
      });
  }
}
