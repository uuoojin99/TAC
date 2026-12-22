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
import { computeRects, paneIds, type Direction, type PaneId } from "./layout";
import { targetLabel, type SshTarget } from "../ssh/api";
import { SshConnectDialog } from "../ssh/SshConnectDialog";
import { serialLabel, telnetLabel } from "../line/api";
import { SessionSidebar } from "../sessions/SessionSidebar";
import { FilePanel } from "../files/FilePanel";
import { FtpView } from "../files/FtpView";
import { TransferConflict } from "../files/TransferList";
import { TabBar } from "./TabBar";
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
  const [state, dispatch] = useReducer(
    workspaceReducer,
    defaultShellId,
    (shellId): WorkspaceState =>
      workspaceReducer(emptyWorkspace, {
        type: "newTab",
        tabId: newId("t"),
        paneId: newId("p"),
        target: { kind: "local", shellId },
      }),
  );
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [sshDialog, setSshDialog] = useState(false);
  const [sshInitial, setSshInitial] = useState<SshTarget | undefined>(undefined);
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

  const newTab = useCallback(
    (shellId?: string) =>
      dispatch({
        type: "newTab",
        tabId: newId("t"),
        paneId: newId("p"),
        target: { kind: "local", shellId: shellId ?? defaultShellId },
      }),
    [defaultShellId],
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
      if (e.defaultPrevented || confirm || sshDialog) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, select, textarea:not(.xterm-helper-textarea)")) return;
      const command = commandFor(getBindings(), e);
      if (!command) return;
      e.preventDefault();
      runCommand(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runCommand, confirm, sshDialog]);

  useCloseGuard(
    () => running.current.size > 0,
    (proceed) => setConfirm({ message: t("confirm.closeWindow"), onConfirm: proceed }),
  );

  const shellById = useMemo(() => new Map(shells.map((s) => [s.id, s])), [shells]);
  const autoTitle = (paneId: PaneId) => {
    const target = state.panes[paneId]?.target;
    if (target?.name) return target.name;
    if (target?.kind === "ssh") return targetLabel(target);
    if (target?.kind === "telnet") return telnetLabel(target);
    if (target?.kind === "serial") return serialLabel(target);
    if (target?.kind === "ftp") return target.host;
    const shell = target && shellById.get(target.shellId);
    return shell ? shellLabel(shell) : t("tabs.untitled");
  };

  const activeTab = activeTabOf(state);
  const tabViews = state.tabs.map((tab) => ({
    id: tab.id,
    title: tab.title ?? autoTitle(tab.activePane),
    active: tab.id === state.activeTab,
  }));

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

  return (
    <div className="workspace">
      <div className="workspace-bar">
        <button
          type="button"
          className="toolbar-button sidebar-toggle"
          aria-pressed={sidebar}
          title={t("sessions.toggle")}
          onClick={toggleSidebar}
        >
          {t("sessions.title")}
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
            setSshDialog(true);
          }}
        />
        <button
          type="button"
          className="toolbar-button"
          aria-pressed={filePanel}
          title={t("files.toggle")}
          onClick={toggleFiles}
        >
          {t("files.title")}
        </button>
        {toolbarEnd}
      </div>
      <div className="workspace-body">
        {sidebar && (
          <SessionSidebar
            shells={shells}
            shellLabel={shellLabel}
            onOpen={openTarget}
            onSshDialog={(initial) => {
              setSshInitial(initial);
              setSshDialog(true);
            }}
          />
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
            return (
              <div
                key={paneId}
                className={`pane${active && multiPane ? " pane-active" : ""}`}
                style={{
                  left: pct(place.rect.x),
                  top: pct(place.rect.y),
                  width: pct(place.rect.w),
                  height: pct(place.rect.h),
                  visibility: visible ? "visible" : "hidden",
                }}
                aria-hidden={!visible}
              >
                {(() => {
                  const target = state.panes[paneId]!.target;
                  return target.kind === "ftp" ? (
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
                    />
                  );
                })()}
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
        </div>
        {filePanel && <FilePanel paneId={activeTab?.activePane ?? null} />}
      </div>
      <TransferConflict />
      {sshDialog && (
        <SshConnectDialog
          initial={sshInitial ?? lastSsh}
          onCancel={() => {
            setSshDialog(false);
            refocus();
          }}
          onConnect={(target) => {
            setSshDialog(false);
            setSshInitial(undefined);
            setLastSsh(target);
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
