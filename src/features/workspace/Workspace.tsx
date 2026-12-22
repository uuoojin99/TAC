import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { commandFor, getBindings, type Command } from "../keybindings/keybindings";
import type { ShellInfo } from "../terminal/api";
import { TerminalView } from "../terminal/TerminalView";
import {
  computeRects,
  dockRect,
  dropSide,
  paneIds,
  type Direction,
  type DockSide,
  type PaneId,
} from "./layout";
import { NewTabPage } from "./NewTabPage";
import {
  BroadcastIcon,
  DuplicateIcon,
  FolderIcon,
  SidebarIcon,
  SplitDownIcon,
  SplitRightIcon,
} from "../../components/icons";
import { PanelHead } from "../../components/PanelHead";
import { targetLabel, type SshTarget } from "../ssh/api";
import { SshConnectDialog } from "../ssh/SshConnectDialog";
import { serialLabel, telnetLabel } from "../line/api";
import { SessionSidebar } from "../sessions/SessionSidebar";
import { FilePanel } from "../files/FilePanel";
import { FtpView } from "../files/FtpView";
import { TransferConflict } from "../files/TransferList";
import { getPane, usePanesVersion } from "../files/bridge";
import { SnippetPalette } from "../snippets/SnippetPalette";
import { HistoryPalette } from "../snippets/HistoryPalette";
import { snippetsFor, useSnippets, type Snippet } from "../snippets/api";
import { MacroError, runSteps } from "../snippets/run";
import { historyScope } from "../snippets/scope";
import { BroadcastDialog } from "./BroadcastDialog";
import { ForwardsDialog } from "../ssh/ForwardsDialog";
import { KeyDialog } from "../ssh/KeyManager";
import { pruneBroadcast, setBroadcast, useBroadcast } from "./broadcast";
import "../snippets/snippets.css";
import { TabBar, type TabView } from "./TabBar";
import { StatusBar } from "./StatusBar";
import { useCloseGuard } from "./useCloseGuard";
import {
  activeTabOf,
  emptyWorkspace,
  workspaceReducer,
  type SessionTarget,
  type WorkspaceAction,
  type WorkspaceState,
} from "./model";
import "./workspace.css";
import "../sessions/sessions.css";

const SIDEBAR_KEY = "tac.sessions.sidebar";
const FILES_KEY = "tac.files.panel";
const WIDTHS_KEY = "tac.workspace.widths";

interface Widths {
  sidebar: number;
  files: number;
}
const DEFAULT_WIDTHS: Widths = { sidebar: 260, files: 360 };
const WIDTH_LIMITS = { sidebar: [180, 600], files: [240, 900] } as const;

function readWidths(): Widths {
  try {
    const raw = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}") as Partial<Widths>;
    const pick = (k: keyof Widths) => {
      const v = raw[k];
      const [min, max] = WIDTH_LIMITS[k];
      return typeof v === "number" && v >= min && v <= max ? v : DEFAULT_WIDTHS[k];
    };
    return { sidebar: pick("sidebar"), files: pick("files") };
  } catch {
    return DEFAULT_WIDTHS;
  }
}

function readSidebar(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "0";
  } catch {
    return true;
  }
}

interface Props {
  shells: ShellInfo[];
  windowsBuild: number | null;
  defaultShellId: string;
  shellLabel: (s: ShellInfo) => string;
  /** Extra controls at the end of the tab bar (the settings button). */
  toolbarEnd?: ReactNode;
}

let idCounter = 0;
const newId = (prefix: string) => `${prefix}${++idCounter}-${Date.now().toString(36)}`;

interface Confirm {
  message: string;
  onConfirm: () => void;
}

const FOCUS: Partial<Record<Command, Direction>> = {
  focusLeft: "left",
  focusRight: "right",
  focusUp: "up",
  focusDown: "down",
};
const RESIZE: Partial<Record<Command, Direction>> = {
  resizeLeft: "left",
  resizeRight: "right",
  resizeUp: "up",
  resizeDown: "down",
};

export function Workspace({ shells, windowsBuild, defaultShellId, shellLabel, toolbarEnd }: Props) {
  const { t } = useTranslation();
  const [state, dispatch] = useReducer(workspaceReducer, null, (): WorkspaceState =>
    workspaceReducer(emptyWorkspace, {
      type: "newTab",
      tabId: newId("t"),
      paneId: newId("p"),
      target: null,
    }),
  );
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [sshDialog, setSshDialog] = useState(false);
  const [sshInitial, setSshInitial] = useState<SshTarget | undefined>(undefined);
  // The new-tab page the SSH dialog was opened from: the connection goes there.
  const [sshFor, setSshFor] = useState<PaneId | null>(null);
  const [widths, setWidths] = useState(readWidths);
  const [paneGhost, setPaneGhost] = useState<{ paneId: PaneId; x: number; y: number } | null>(null);
  // Where a dragged tab or pane would land, shown over the work area.
  const [dock, setDock] = useState<{ label: string; side: DockSide } | null>(null);
  const [sidebar, setSidebar] = useState(readSidebar);
  const toggleSidebar = () =>
    setSidebar((open) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, open ? "0" : "1");
      } catch {
        // Not remembered this time.
      }
      return !open;
    });
  const openTarget = useCallback(
    (target: SessionTarget) =>
      dispatch({ type: "newTab", tabId: newId("t"), paneId: newId("p"), target }),
    [],
  );
  // The last SSH connection, to prefill the dialog. Kept only while the app runs.
  const [lastSsh, setLastSsh] = useState<SshTarget | undefined>(undefined);
  // Bumped to give keyboard focus back to the active terminal (after a
  // rename or a dialog), since those take focus away from it.
  const [focusRequest, setFocusRequest] = useState(0);
  const [palette, setPalette] = useState<
    "snippets" | "history" | "broadcast" | "forwards" | "sshKeys" | null
  >(null);
  const [macro, setMacro] = useState<
    | { state: "running"; name: string; abort: AbortController }
    | {
        state: "failed";
        name: string;
        reason: Exclude<MacroError["reason"], "cancelled">;
        step: number;
      }
    | null
  >(null);
  const broadcast = useBroadcast();
  const snippets = useSnippets();
  const refocus = useCallback(() => setFocusRequest((n) => n + 1), []);
  const areaRef = useRef<HTMLDivElement>(null);

  // Which panes have a live shell; read when deciding whether to ask.
  const running = useRef(new Set<PaneId>());
  const setRunning = useCallback((paneId: PaneId, value: boolean) => {
    if (value) running.current.add(paneId);
    else running.current.delete(paneId);
  }, []);
  const anyRunning = useCallback((ids: PaneId[]) => ids.some((id) => running.current.has(id)), []);

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
    // Forget panes that were closed.
    for (const id of running.current) if (!(id in state.panes)) running.current.delete(id);
  });

  /** Runs `action` now, or after confirmation if a shell in `panes` is still running. */
  const guarded = useCallback(
    (panes: PaneId[], message: string, action: WorkspaceAction) => {
      if (!anyRunning(panes)) {
        dispatch(action);
        return;
      }
      setConfirm({ message, onConfirm: () => dispatch(action) });
    },
    [anyRunning],
  );

  const closeTab = useCallback(
    (tabId: string) => {
      const tab = stateRef.current.tabs.find((x) => x.id === tabId);
      if (!tab) return;
      guarded(paneIds(tab.root), t("confirm.closeTab"), { type: "closeTab", tabId });
    },
    [guarded, t],
  );

  /** A tab with that shell, or the new-tab page to choose what to open. */
  const newTab = useCallback(
    (shellId?: string) =>
      dispatch({
        type: "newTab",
        tabId: newId("t"),
        paneId: newId("p"),
        target: shellId ? { kind: "local", shellId } : null,
      }),
    [],
  );

  const runCommand = useCallback(
    (command: Command) => {
      const tab = activeTabOf(stateRef.current);
      const focus = FOCUS[command];
      const resize = RESIZE[command];
      if (focus) return dispatch({ type: "focusDirection", direction: focus });
      if (resize) return dispatch({ type: "resizePane", direction: resize });
      switch (command) {
        case "newTab":
          return newTab();
        case "closePane":
          if (tab)
            guarded([tab.activePane], t("confirm.closePane"), {
              type: "closePane",
              paneId: tab.activePane,
            });
          return;
        case "duplicateTab":
          return dispatch({ type: "duplicateTab", tabId: newId("t"), paneId: newId("p") });
        case "renameTab":
          if (tab) setRenaming(tab.id);
          return;
        case "nextTab":
          return dispatch({ type: "cycleTab", offset: 1 });
        case "prevTab":
          return dispatch({ type: "cycleTab", offset: -1 });
        case "snippets":
        case "history":
        case "broadcast":
        case "forwards":
        case "sshKeys": {
          const pane = tab && stateRef.current.panes[tab.activePane];
          if (command === "forwards" && pane?.target?.kind !== "ssh") return;
          if (
            (command === "snippets" || command === "history") &&
            (!pane?.target || pane.target.kind === "ftp")
          )
            return;
          setPalette(command);
          return;
        }
        case "splitRight":
        case "splitDown":
          return dispatch({
            type: "split",
            direction: command === "splitRight" ? "row" : "column",
            paneId: newId("p"),
            splitId: newId("s"),
          });
        default:
          // copy / paste / search only make sense inside a terminal.
          return;
      }
    },
    [guarded, newTab, t],
  );

  // Shortcuts pressed outside a terminal (tab bar, empty area). Keys a
  // terminal already handled arrive with defaultPrevented set.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || confirm || sshDialog || palette) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, select, textarea:not(.xterm-helper-textarea)")) return;
      const command = commandFor(getBindings(), e);
      if (!command) return;
      e.preventDefault();
      runCommand(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runCommand, confirm, sshDialog, palette]);

  useCloseGuard(
    () => running.current.size > 0,
    (proceed) => setConfirm({ message: t("confirm.closeWindow"), onConfirm: proceed }),
  );

  const shellById = useMemo(() => new Map(shells.map((s) => [s.id, s])), [shells]);
  const autoTitle = (paneId: PaneId) => {
    const info = state.panes[paneId];
    if (info && info.target === null) return t("newTab.title");
    const target = info?.target;
    if (target?.name) return target.name;
    if (target?.kind === "ssh") return targetLabel(target);
    if (target?.kind === "telnet") return telnetLabel(target);
    if (target?.kind === "serial") return serialLabel(target);
    if (target?.kind === "ftp") return target.host;
    const shell = target && shellById.get(target.shellId);
    return shell ? shellLabel(shell) : t("tabs.untitled");
  };

  const activeTab = activeTabOf(state);
  usePanesVersion();
  const tabViews: TabView[] = state.tabs.map((tab) => {
    const target = state.panes[tab.activePane]?.target ?? null;
    const ids = paneIds(tab.root);
    // Red if any pane of the tab lost its connection, else the active pane's
    // (or another pane's when the active one is a new-tab page).
    const states = ids.map((id) => getPane(id)?.state);
    const lit = states.includes("disconnected")
      ? "disconnected"
      : (getPane(tab.activePane)?.state ?? states.find(Boolean));
    return {
      id: tab.id,
      title: tab.title ?? autoTitle(tab.activePane),
      active: tab.id === state.activeTab,
      kind: target ? target.kind : "new",
      state: target?.kind === "ftp" ? undefined : lit,
    };
  });

  // Every pane of every tab, in creation order, so a pane's terminal is never
  // re-parented (that would restart its shell) when layouts change.
  const placements = useMemo(() => {
    const out = new Map<
      PaneId,
      { tabId: string; rect: { x: number; y: number; w: number; h: number } }
    >();
    for (const tab of state.tabs) {
      for (const [id, rect] of computeRects(tab.root).panes) out.set(id, { tabId: tab.id, rect });
    }
    return out;
  }, [state.tabs]);
  const dividers = useMemo(
    () => (activeTab ? computeRects(activeTab.root).dividers : []),
    [activeTab],
  );

  const startDrag =
    (
      splitId: string,
      direction: "row" | "column",
      area: { x: number; y: number; w: number; h: number },
    ) =>
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const box = areaRef.current?.getBoundingClientRect();
      if (!box || !activeTab) return;
      e.preventDefault();
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const tabId = activeTab.id;
      const move = (ev: PointerEvent) => {
        const ratio =
          direction === "row"
            ? (ev.clientX - box.left - area.x * box.width) / (area.w * box.width)
            : (ev.clientY - box.top - area.y * box.height) / (area.h * box.height);
        dispatch({ type: "setRatio", tabId, splitId, ratio });
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    };

  const pct = (n: number) => `${n * 100}%`;
  const [filePanel, setFilePanel] = useState(() => {
    try {
      return localStorage.getItem(FILES_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleFiles = () =>
    setFilePanel((open) => {
      try {
        localStorage.setItem(FILES_KEY, open ? "0" : "1");
      } catch {
        // Not remembered this time.
      }
      return !open;
    });
  const multiPane = activeTab ? paneIds(activeTab.root).length > 1 : false;

  // Panes that closed leave the broadcast.
  const alivePanes = Object.keys(state.panes).join("\n");
  useEffect(() => {
    pruneBroadcast(alivePanes.split("\n"));
  }, [alivePanes]);

  const terminalPanes = state.tabs.flatMap((tab) =>
    paneIds(tab.root)
      .filter((id) => {
        const target = state.panes[id]?.target;
        return target && target.kind !== "ftp";
      })
      .map((id) => ({
        paneId: id,
        label: autoTitle(id),
        tab: tab.title ?? autoTitle(tab.activePane),
      })),
  );
  const activePaneId = activeTab?.activePane ?? null;
  const activeTarget = (activePaneId && state.panes[activePaneId]?.target) || undefined;
  const activeTerminal = activeTarget && activeTarget.kind !== "ftp" ? activeTarget : undefined;
  const activeSaved =
    activeTerminal && activeTerminal.kind !== "local" ? activeTerminal.sessionId : undefined;
  /** Where a snippet or history pick goes: every broadcast target, or the active pane. */
  const sendTargets = (): string[] =>
    activePaneId && broadcast?.includes(activePaneId)
      ? broadcast
      : activePaneId
        ? [activePaneId]
        : [];

  const closePalette = () => {
    setPalette(null);
    refocus();
  };

  const runSnippet = (snippet: Snippet, values: Record<string, string>) => {
    closePalette();
    if (macro?.state === "running") macro.abort.abort();
    const abort = new AbortController();
    const name = snippet.name;
    const long = snippet.steps.length > 1;
    if (long) setMacro({ state: "running", name, abort });
    runSteps(sendTargets(), snippet.steps, values, abort.signal)
      .then(() => setMacro((m) => (m?.state === "running" && m.abort === abort ? null : m)))
      .catch((e: unknown) => {
        if (!(e instanceof MacroError) || e.reason === "cancelled") {
          setMacro((m) => (m?.state === "running" && m.abort === abort ? null : m));
          return;
        }
        setMacro({ state: "failed", name, reason: e.reason, step: e.step + 1 });
      });
  };

  const pickHistory = (command: string, run: boolean) => {
    closePalette();
    for (const id of sendTargets()) {
      // Ctrl+U clears what is already typed on the line first.
      getPane(id)?.send?.("\x15" + command + (run ? "\r" : ""));
    }
  };

  const tabTitle = (tabId: string) => {
    const tab = state.tabs.find((x) => x.id === tabId);
    return tab ? (tab.title ?? autoTitle(tab.activePane)) : "";
  };

  /** The side of the work area under (x, y), if it is near an edge. */
  const sideAt = (x: number, y: number): DockSide | null => {
    const box = areaRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return null;
    return dropSide((x - box.left) / box.width, (y - box.top) / box.height);
  };

  /** Where tab `tabId` would dock if dropped at (x, y) over the active tab. */
  const dockAt = (tabId: string, x: number, y: number) => {
    if (!state.activeTab || state.activeTab === tabId) return null;
    const side = sideAt(x, y);
    return side ? { label: tabTitle(tabId), side } : null;
  };

  const setWidth = (key: keyof Widths, width: number) =>
    setWidths((w) => {
      const next = { ...w, [key]: width };
      try {
        localStorage.setItem(WIDTHS_KEY, JSON.stringify(next));
      } catch {
        // Not remembered this time.
      }
      return next;
    });

  /**
   * Dragging a pane's title bar works like dragging a tab: near an edge of
   * the work area it moves there (with a preview), on the tab bar it gets
   * a tab of its own.
   */
  const startPaneDrag = (e: ReactPointerEvent, paneId: PaneId) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX, y: e.clientY };
    const label = autoTitle(paneId);
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 5) moved = true;
      if (!moved) return;
      setPaneGhost({ paneId, x: ev.clientX, y: ev.clientY });
      const side = sideAt(ev.clientX, ev.clientY);
      setDock(side ? { label, side } : null);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setPaneGhost(null);
      setDock(null);
      if (!moved) return;
      const over = document.elementFromPoint(ev.clientX, ev.clientY);
      if (over?.closest(".tab-bar")) {
        dispatch({ type: "detachPane", paneId, tabId: newId("t") });
        return;
      }
      const side = sideAt(ev.clientX, ev.clientY);
      if (side) dispatch({ type: "movePane", paneId, side, splitId: newId("s") });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <div className="workspace">
      <div className="workspace-bar">
        <button
          type="button"
          className="toolbar-button icon-button sidebar-toggle"
          aria-pressed={sidebar}
          aria-label={t("sessions.toggle")}
          title={t("sessions.toggle")}
          onClick={toggleSidebar}
        >
          <SidebarIcon />
        </button>
        <TabBar
          tabs={tabViews}
          shells={shells}
          shellLabel={shellLabel}
          renaming={renaming}
          onRenamingChange={(tabId) => {
            setRenaming(tabId);
            if (tabId === null) refocus();
          }}
          onSelect={(tabId) => dispatch({ type: "selectTab", tabId })}
          onClose={closeTab}
          onRename={(tabId, title) => dispatch({ type: "renameTab", tabId, title })}
          onDuplicate={(tabId) => {
            dispatch({ type: "selectTab", tabId });
            dispatch({ type: "duplicateTab", tabId: newId("t"), paneId: newId("p") });
          }}
          onMove={(tabId, toIndex) => dispatch({ type: "moveTab", tabId, toIndex })}
          onNewTab={newTab}
          onSshConnect={() => {
            setSshInitial(undefined);
            setSshFor(null);
            setSshDialog(true);
          }}
          onDragMove={(tabId, x, y) => setDock(dockAt(tabId, x, y))}
          onDragEnd={(tabId, x, y) => {
            setDock(null);
            const target = dockAt(tabId, x, y);
            if (!target) return false;
            dispatch({
              type: "mergeTab",
              tabId,
              into: state.activeTab!,
              side: target.side,
              splitId: newId("s"),
            });
            return true;
          }}
        />
        <div className="toolbar-group">
          {(
            [
              ["duplicateTab", t("toolbar.duplicate"), <DuplicateIcon key="i" />],
              ["splitRight", t("keybindings.commands.splitRight"), <SplitRightIcon key="i" />],
              ["splitDown", t("keybindings.commands.splitDown"), <SplitDownIcon key="i" />],
            ] as const
          ).map(([command, label, icon]) => (
            <button
              key={command}
              type="button"
              className="toolbar-button icon-button"
              aria-label={label}
              title={label}
              disabled={!activeTab}
              onClick={() => runCommand(command)}
            >
              {icon}
            </button>
          ))}
        </div>
        <span className="toolbar-sep" aria-hidden="true" />
        <button
          type="button"
          className="toolbar-button icon-button"
          aria-pressed={filePanel}
          aria-label={t("files.toggle")}
          title={t("files.toggle")}
          onClick={toggleFiles}
        >
          <FolderIcon />
        </button>
        <button
          type="button"
          className="toolbar-button icon-button"
          aria-pressed={Boolean(broadcast)}
          aria-label={t("broadcast.toggle")}
          title={t("broadcast.toggle")}
          onClick={() => setPalette("broadcast")}
        >
          <BroadcastIcon />
        </button>
        {toolbarEnd}
      </div>
      {broadcast && (
        <div className="broadcast-banner" role="status">
          <span>{t("broadcast.on", { count: broadcast.length })}</span>
          <span className="targets">
            {broadcast
              .map((id) => terminalPanes.find((p) => p.paneId === id)?.label ?? id)
              .join(", ")}
          </span>
          <button type="button" onClick={() => setBroadcast(null)}>
            {t("broadcast.stop")}
          </button>
        </div>
      )}
      <div className="workspace-body">
        {sidebar && (
          <div className="side-slot" style={{ width: widths.sidebar }}>
            <div className="side-col">
              <SessionSidebar
                shells={shells}
                shellLabel={shellLabel}
                onOpen={openTarget}
                onClose={toggleSidebar}
              />
            </div>
            <Resizer
              side="right"
              label={t("workspace.resizeSidebar")}
              width={widths.sidebar}
              limits={WIDTH_LIMITS.sidebar}
              onChange={(w) => setWidth("sidebar", w)}
            />
          </div>
        )}
        <div className="workspace-area" ref={areaRef}>
          {state.tabs.length === 0 && (
            <div className="workspace-empty">
              <p>{t("tabs.none")}</p>
              <button type="button" onClick={() => newTab()}>
                {t("tabs.new")}
              </button>
            </div>
          )}
          {Object.keys(state.panes).map((paneId) => {
            const place = placements.get(paneId);
            if (!place) return null;
            const visible = place.tabId === state.activeTab;
            const active = visible && activeTab?.activePane === paneId;
            const target = state.panes[paneId]!.target;
            return (
              <div
                key={paneId}
                className={`pane${active && multiPane ? " pane-active" : ""}${
                  broadcast?.includes(paneId) ? " pane-broadcast" : ""
                }`}
                style={{
                  left: pct(place.rect.x),
                  top: pct(place.rect.y),
                  width: pct(place.rect.w),
                  height: pct(place.rect.h),
                  visibility: visible ? "visible" : "hidden",
                }}
                aria-hidden={!visible}
              >
                {visible && multiPane && (
                  <div
                    className={`pane-header${active ? " active" : ""}`}
                    onPointerDown={(e) => {
                      if ((e.target as HTMLElement).closest("button")) return;
                      dispatch({ type: "focusPane", paneId });
                      startPaneDrag(e, paneId);
                    }}
                    title={t("workspace.paneHeaderHint")}
                  >
                    <span className="pane-title">{autoTitle(paneId)}</span>
                    <button
                      type="button"
                      className="pane-button"
                      aria-label={t("workspace.detach")}
                      title={t("workspace.detach")}
                      onClick={() => dispatch({ type: "detachPane", paneId, tabId: newId("t") })}
                    >
                      ⧉
                    </button>
                    <button
                      type="button"
                      className="pane-button"
                      aria-label={t("workspace.closePane")}
                      title={t("workspace.closePane")}
                      onClick={() =>
                        guarded([paneId], t("confirm.closePane"), { type: "closePane", paneId })
                      }
                    >
                      ×
                    </button>
                  </div>
                )}
                <div className="pane-body">
                  {target === null ? (
                    <NewTabPage
                      shells={shells}
                      shellLabel={shellLabel}
                      defaultShellId={defaultShellId}
                      active={active && !sshDialog && !confirm && !palette}
                      onFocus={() => dispatch({ type: "focusPane", paneId })}
                      onPick={(picked) => dispatch({ type: "setTarget", paneId, target: picked })}
                      onSshDialog={(initial) => {
                        setSshInitial(initial);
                        setSshFor(paneId);
                        setSshDialog(true);
                      }}
                    />
                  ) : target.kind === "ftp" ? (
                    <FtpView
                      target={target}
                      onFocus={() => dispatch({ type: "focusPane", paneId })}
                    />
                  ) : (
                    <TerminalView
                      paneId={paneId}
                      target={target}
                      windowsBuild={windowsBuild}
                      active={active}
                      visible={visible}
                      onFocus={() => dispatch({ type: "focusPane", paneId })}
                      onRunningChange={(r) => setRunning(paneId, r)}
                      onCommand={runCommand}
                      focusRequest={focusRequest}
                      broadcast={broadcast?.includes(paneId) ?? false}
                      snippets={snippetsFor(
                        snippets,
                        target.kind !== "local" ? target.sessionId : undefined,
                      )}
                    />
                  )}
                </div>
              </div>
            );
          })}
          {dividers.map((d) => (
            <div
              key={d.splitId}
              className={`divider divider-${d.direction}`}
              role="separator"
              aria-orientation={d.direction === "row" ? "vertical" : "horizontal"}
              style={
                d.direction === "row"
                  ? { left: pct(d.line.x), top: pct(d.line.y), height: pct(d.line.h) }
                  : { left: pct(d.line.x), top: pct(d.line.y), width: pct(d.line.w) }
              }
              onPointerDown={startDrag(d.splitId, d.direction, d.area)}
            />
          ))}
          {dock && (
            <div
              className="dock-preview"
              style={{
                left: pct(dockRect(dock.side).x),
                top: pct(dockRect(dock.side).y),
                width: pct(dockRect(dock.side).w),
                height: pct(dockRect(dock.side).h),
              }}
            >
              <span>{dock.label}</span>
            </div>
          )}
        </div>
        {filePanel && (
          <div className="side-slot" style={{ width: widths.files }}>
            <Resizer
              side="left"
              label={t("workspace.resizeFiles")}
              width={widths.files}
              limits={WIDTH_LIMITS.files}
              onChange={(w) => setWidth("files", w)}
            />
            <div className="side-col">
              <PanelHead title={t("files.title")} onClose={toggleFiles} />
              <FilePanel paneId={activeTab?.activePane ?? null} />
            </div>
          </div>
        )}
      </div>
      <StatusBar
        paneId={activeTab?.activePane ?? null}
        target={activeTab ? (state.panes[activeTab.activePane]?.target ?? null) : null}
        shellName={(id) => {
          const shell = shellById.get(id);
          return shell ? shellLabel(shell) : id;
        }}
      />
      {paneGhost && (
        <div
          className="tab-ghost"
          style={{
            left: Math.min(paneGhost.x + 12, window.innerWidth - 270),
            top: paneGhost.y + 8,
          }}
          aria-hidden
        >
          {autoTitle(paneGhost.paneId)} · {t("workspace.dropOnTabs")}
        </div>
      )}
      <TransferConflict />
      {macro && (
        <div className={`macro-status${macro.state === "failed" ? " failed" : ""}`} role="status">
          <span>
            {macro.state === "running"
              ? t("snippets.running", { name: macro.name })
              : t(`snippets.failed.${macro.reason}`, { name: macro.name, step: macro.step })}
          </span>
          <button
            type="button"
            onClick={() => {
              if (macro.state === "running") macro.abort.abort();
              setMacro(null);
            }}
          >
            {macro.state === "running" ? t("snippets.stop") : t("snippets.close")}
          </button>
        </div>
      )}
      {palette === "snippets" && (
        <SnippetPalette
          savedId={activeSaved}
          savedName={activeTerminal?.name}
          targets={sendTargets().length}
          onRun={runSnippet}
          onClose={closePalette}
        />
      )}
      {palette === "history" && activeTerminal && (
        <HistoryPalette
          scope={historyScope(activeTerminal)}
          onPick={pickHistory}
          onClose={closePalette}
        />
      )}
      {palette === "forwards" && activePaneId && (
        <ForwardsDialog
          session={getPane(activePaneId)?.sessionId ?? null}
          title={autoTitle(activePaneId)}
          onClose={closePalette}
        />
      )}
      {palette === "sshKeys" && (
        <KeyDialog
          install={(() => {
            const session = activePaneId ? getPane(activePaneId)?.sessionId : null;
            return activeTerminal?.kind === "ssh" && activePaneId && session != null
              ? { session, title: autoTitle(activePaneId) }
              : null;
          })()}
          onClose={closePalette}
        />
      )}
      {palette === "broadcast" && (
        <BroadcastDialog
          panes={terminalPanes}
          current={broadcast}
          activePane={activePaneId}
          onStart={(ids) => {
            setBroadcast(ids);
            closePalette();
          }}
          onStop={() => {
            setBroadcast(null);
            closePalette();
          }}
          onClose={closePalette}
        />
      )}
      {sshDialog && (
        <SshConnectDialog
          initial={sshInitial ?? lastSsh}
          onCancel={() => {
            setSshDialog(false);
            setSshFor(null);
            refocus();
          }}
          onConnect={(target) => {
            setSshDialog(false);
            setSshInitial(undefined);
            setLastSsh(target);
            const into = sshFor && state.panes[sshFor]?.target === null ? sshFor : null;
            setSshFor(null);
            if (into) {
              dispatch({ type: "setTarget", paneId: into, target: { kind: "ssh", ...target } });
              return;
            }
            dispatch({
              type: "newTab",
              tabId: newId("t"),
              paneId: newId("p"),
              target: { kind: "ssh", ...target },
            });
          }}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={t("confirm.title")}
          message={confirm.message}
          confirmLabel={t("confirm.close")}
          cancelLabel={t("confirm.cancel")}
          onCancel={() => {
            setConfirm(null);
            refocus();
          }}
          onConfirm={() => {
            setConfirm(null);
            confirm.onConfirm();
            refocus();
          }}
        />
      )}
    </div>
  );
}

/** A handle on the edge of a side panel that changes its width. */
function Resizer({
  side,
  label,
  width,
  limits,
  onChange,
}: {
  /** Which edge of the panel the handle is on. */
  side: "left" | "right";
  label: string;
  width: number;
  limits: readonly [number, number];
  onChange: (width: number) => void;
}) {
  const clamp = (w: number) => Math.round(Math.min(limits[1], Math.max(limits[0], w)));
  return (
    <div
      className={`side-resizer side-resizer-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={limits[0]}
      aria-valuemax={limits[1]}
      tabIndex={0}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
        if (!step) return;
        e.preventDefault();
        onChange(clamp(width + (side === "right" ? step : -step)));
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const handle = e.currentTarget;
        handle.setPointerCapture(e.pointerId);
        const startX = e.clientX;
        const startWidth = width;
        document.body.classList.add("resizing");
        const move = (ev: PointerEvent) => {
          const dx = ev.clientX - startX;
          onChange(clamp(startWidth + (side === "right" ? dx : -dx)));
        };
        const up = () => {
          document.body.classList.remove("resizing");
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", up);
          handle.removeEventListener("pointercancel", up);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up);
        handle.addEventListener("pointercancel", up);
      }}
    />
  );
}
