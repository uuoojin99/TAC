import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import { commandFor, getBindings, useBindings, type Command } from "../keybindings/keybindings";
import { emitOutput, getPane, parseOsc7, removePane, updatePane } from "../files/bridge";
import { getHistorySettings, historyApi, snippetText, type Snippet } from "../snippets/api";
import { CommandLine } from "../snippets/line";
import { historyScope } from "../snippets/scope";
import { forwardInput } from "../workspace/broadcast";
import { lineApi, serialLabel, telnetLabel } from "../line/api";
import { sshApi, targetLabel, type PromptRequest } from "../ssh/api";
import { SshPromptView } from "../ssh/SshPromptView";
import type { SessionTarget } from "../workspace/model";
import { terminalApi, type SessionEvent } from "./api";
import { ContextMenu } from "./ContextMenu";
import { startLog, stopLog } from "./sessionLog";
import { parseOsc52 } from "./osc52";
import { describeError } from "./errors";
import { AckBatcher, InputQueue } from "./flow";
import { CTRL_V, isLiteralCtrlV } from "./keys";
import { SearchBar } from "./SearchBar";
import { getTerminalSettings, updateTerminalSettings, useTerminalSettings } from "./settings";
import { themeFor } from "./themes";
import "./terminal.css";

type Status =
  | { kind: "connecting" }
  | { kind: "running" }
  | { kind: "exited"; code: number | null }
  | { kind: "disconnected" }
  | { kind: "failed"; message: string }
  /** Telnet: waiting for the user to accept an unencrypted connection. */
  | { kind: "plainWarning" };

interface Props {
  /** The pane this terminal fills; the file panel finds it by this id. */
  paneId: string;
  target: Exclude<SessionTarget, { kind: "ftp" }>;
  windowsBuild: number | null;
  /** The focused pane of the visible tab. */
  active: boolean;
  /** Whether the pane's tab is shown. Hidden panes keep running. */
  visible: boolean;
  onFocus: () => void;
  /** `true` while a shell process is starting or running. */
  onRunningChange: (running: boolean) => void;
  /** A shortcut for the workspace (tabs, splits) was pressed in this terminal. */
  onCommand: (command: Command) => void;
  /** Changes when the active terminal should take keyboard focus again. */
  focusRequest: number;
  /** Typing here also goes to the other broadcast targets. */
  broadcast?: boolean;
  /** Snippets offered as inline suggestions. */
  snippets?: Snippet[];
}

interface Ghost {
  base: string;
  rest: string;
}

const encoder = new TextEncoder();

/** Bytes from xterm's onBinary (each char code is one byte). */
function binaryToBytes(data: string): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data.charCodeAt(i) & 0xff;
  return out;
}

export function TerminalView({
  paneId,
  target,
  windowsBuild,
  active,
  visible,
  onFocus,
  onRunningChange,
  onCommand,
  focusRequest,
  broadcast,
  snippets,
}: Props) {
  const { t } = useTranslation();
  const settings = useTerminalSettings();
  const bindings = useBindings();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  // The light on the tab: green when connected, red when not.
  useEffect(() => {
    updatePane(paneId, {
      state:
        status.kind === "running"
          ? "connected"
          : status.kind === "connecting" || status.kind === "plainWarning"
            ? "connecting"
            : "disconnected",
    });
  }, [paneId, status.kind]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  // The target object only changes identity when the pane is recreated, but
  // compare by value so an equal target never restarts the session.
  const targetKey = JSON.stringify(target);
  const targetRef = useRef(target);
  const [menu, setMenu] = useState<{ x: number; y: number; canCopy: boolean } | null>(null);
  const [generation, setGeneration] = useState(0);
  // Latest settings for a new terminal, without restarting the shell on change.
  const settingsSnapshot = useRef(settings);
  // Latest callbacks, so the terminal effect does not re-run when they change.
  const callbacks = useRef({ onFocus, onRunningChange, onCommand });
  // Answers the question on screen (`null` cancels it); set by the session effect.
  const answerRef = useRef<
    ((accept: boolean | null, values: string[], remember?: boolean) => void) | null
  >(null);
  // Starts a Telnet connection once the user accepts the plaintext warning.
  const startRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    settingsSnapshot.current = settings;
    callbacks.current = { onFocus, onRunningChange, onCommand };
    targetRef.current = target;
    liveRef.current = { broadcast: Boolean(broadcast), snippets: snippets ?? [] };
  });
  const liveRef = useRef({ broadcast: Boolean(broadcast), snippets: snippets ?? [] });
  const [ghost, setGhost] = useState<(Ghost & { left: number; top: number }) | null>(null);
  const ghostRef = useRef<Ghost | null>(null);

  /**
   * The last text selected with the mouse. Programs that redraw all the
   * time (Claude Code) or take the mouse can drop the terminal's selection
   * right after it is made; copying still works from this.
   */
  const selectionRef = useRef("");
  const copySelection = useCallback(async () => {
    const term = termRef.current;
    const text = term?.hasSelection() ? term.getSelection() : selectionRef.current;
    if (text) await navigator.clipboard.writeText(text);
  }, []);

  const pasteClipboard = useCallback(async () => {
    const text = await navigator.clipboard.readText();
    if (text) termRef.current?.paste(text);
  }, []);

  // Create the terminal and its session. Re-runs on restart or shell change.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const initial = settingsSnapshot.current;

    const term = new Terminal({
      allowProposedApi: true, // needed by the unicode11 addon
      fontFamily: initial.fontFamily,
      fontSize: initial.fontSize,
      theme: themeFor(initial.theme, targetRef.current.background ?? initial.background),
      cursorBlink: true,
      scrollback: 10_000,
      windowsPty: { backend: "conpty", buildNumber: windowsBuild ?? undefined },
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11"; // Korean and other wide characters
    term.open(host);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    let disposed = false;
    let sessionId: number | null = null;
    const ack = new AckBatcher((bytes) => {
      if (sessionId !== null) void terminalApi.ack(sessionId, bytes).catch(() => {});
    });
    const input = new InputQueue(
      async (data) => {
        if (sessionId !== null) await terminalApi.write(sessionId, data);
      },
      () => {},
    );
    const current = targetRef.current;
    const scope = historyScope(current);
    const line = new CommandLine(term);
    const recording = () => getHistorySettings().record && !current.noHistory;

    // Inline suggestion: the newest history entry (or snippet) that starts
    // with what is typed, drawn after the cursor; Right arrow takes it.
    let suggestTimer = 0;
    let suggestSeq = 0;
    const placeGhost = (g: Ghost | null) => {
      ghostRef.current = g;
      const screen = host.querySelector(".xterm-screen");
      if (!g || !screen) {
        setGhost(null);
        return;
      }
      const buf = term.buffer.active;
      const w = screen.clientWidth / term.cols;
      const h = screen.clientHeight / term.rows;
      const offset = screen.getBoundingClientRect();
      const root = host.getBoundingClientRect();
      setGhost({
        ...g,
        left: offset.left - root.left + buf.cursorX * w,
        top: offset.top - root.top + buf.cursorY * h,
      });
    };
    const scheduleSuggest = () => {
      window.clearTimeout(suggestTimer);
      if (ghostRef.current) placeGhost(null);
      if (!getHistorySettings().suggest) return;
      suggestTimer = window.setTimeout(() => {
        const text = line.current();
        if (!text || text.length < 2 || !line.atEnd()) return;
        const seq = ++suggestSeq;
        const fromSnippet = liveRef.current.snippets
          .map(snippetText)
          .find((x) => x.startsWith(text) && x.length > text.length && !x.includes("\n"));
        void historyApi
          .suggest(scope, text)
          .catch(() => null)
          .then((found) => {
            const pick = found ?? fromSnippet;
            if (seq !== suggestSeq || !pick) return;
            if (line.current() !== text || !line.atEnd()) return;
            placeGhost({ base: text, rest: pick.slice(text.length) });
          });
      }, 150);
    };
    // Output may move the cursor: keep the suggestion only while it still fits.
    let checkFrame = 0;
    const recheckGhost = () => {
      if (!ghostRef.current) return;
      cancelAnimationFrame(checkFrame);
      checkFrame = requestAnimationFrame(() => {
        const g = ghostRef.current;
        if (!g) return;
        if (line.current() === g.base && line.atEnd()) placeGhost(g);
        else placeGhost(null);
      });
    };

    /** Everything the user types goes through here. */
    const userInput = (d: string) => {
      const done = line.input(d);
      if (done && recording()) void historyApi.add(scope, done).catch(() => {});
      input.push(encoder.encode(d));
      if (liveRef.current.broadcast) forwardInput(paneId, d);
      scheduleSuggest();
    };

    updatePane(paneId, {
      cols: term.cols,
      rows: term.rows,
      kind: current.kind,
      sessionId: null,
      cwd: null,
      label: current.kind === "ssh" ? targetLabel(current) : undefined,
      savedId: current.kind !== "local" ? current.sessionId : undefined,
      encoding: current.kind !== "local" ? current.encoding : undefined,
      send: (text) => {
        line.reset();
        input.push(encoder.encode(text));
      },
    });
    // OSC 52: a server program (Claude Code, tmux, vim) copies to the clipboard.
    const osc52 = term.parser.registerOscHandler(52, (data) => {
      if (!getTerminalSettings().serverCopy) return true;
      const text = parseOsc52(data);
      if (text) void navigator.clipboard.writeText(text).catch(() => {});
      return true;
    });
    // OSC 7: the shell reports its folder (`file://host/path`).
    const osc7 = term.parser.registerOscHandler(7, (data) => {
      const cwd = parseOsc7(data);
      if (cwd) updatePane(paneId, { cwd });
      return true;
    });

    term.attachCustomKeyEventHandler((e) => {
      const command = commandFor(getBindings(), e);
      if (command) {
        // preventDefault also tells the window-level shortcut handler that
        // this key was already handled.
        e.preventDefault();
        if (e.type !== "keydown") return false;
        if (command === "copy") void copySelection();
        else if (command === "paste") void pasteClipboard();
        else if (command === "search") setSearchOpen(true);
        else callbacks.current.onCommand(command);
        return false;
      }
      if (isLiteralCtrlV(e)) {
        e.preventDefault();
        if (e.type === "keydown") userInput(CTRL_V);
        return false;
      }
      const g = ghostRef.current;
      if (g && e.code === "ArrowRight" && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        e.preventDefault();
        if (e.type === "keydown") userInput(g.rest);
        return false;
      }
      return true;
    });

    const onTextareaFocus = () => callbacks.current.onFocus();
    term.textarea?.addEventListener("focus", onTextareaFocus);

    // Mouse selection: remember it, copy it when the button is released
    // (setting), and keep right-click for TAC's menu even when the program
    // on the server takes the mouse, so the selection is not lost.
    selectionRef.current = "";
    const onSelection = term.onSelectionChange(() => {
      const text = term.getSelection();
      if (text) selectionRef.current = text;
    });
    let selecting = false;
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 2) {
        e.stopPropagation();
        return;
      }
      if (e.button === 0) {
        selectionRef.current = "";
        selecting = true;
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 2) {
        if (host.contains(e.target as Node)) e.stopPropagation();
        return;
      }
      if (e.button !== 0 || !selecting) return;
      selecting = false;
      const text = selectionRef.current;
      if (text && getTerminalSettings().copyOnSelect) {
        void navigator.clipboard.writeText(text).catch(() => {});
      }
    };
    host.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);

    const subs = [
      onSelection,
      term.onData((d) => {
        // Typing (not a mouse report) ends the remembered selection.
        if (!d.startsWith("\x1b[<") && !d.startsWith("\x1b[M")) selectionRef.current = "";
        userInput(d);
      }),
      term.onBinary((d) => input.push(binaryToBytes(d))),
      term.onResize(({ cols, rows }) => {
        updatePane(paneId, { cols, rows });
        if (sessionId !== null) void terminalApi.resize(sessionId, cols, rows).catch(() => {});
      }),
    ];

    const onEvent = (ev: SessionEvent) => {
      if (disposed) return;
      if (ev.type === "connected") {
        setStatus({ kind: "running" });
        return;
      }
      sessionId = null;
      updatePane(paneId, { sessionId: null });
      callbacks.current.onRunningChange(false);
      if (ev.type === "exited") setStatus({ kind: "exited", code: ev.code });
      else if (ev.type === "disconnected") setStatus({ kind: "disconnected" });
      else setStatus({ kind: "failed", message: ev.detail });
    };
    const onData = (bytes: Uint8Array) => {
      if (disposed) return;
      term.write(bytes, () => {
        ack.add(bytes.length);
        recheckGhost();
      });
      emitOutput(paneId, bytes);
    };
    // A question the SSH connection is waiting on; cancelled if the pane goes away.
    let pendingPrompt: number | null = null;
    const onPrompt = (request: PromptRequest) => {
      if (disposed) {
        void sshApi.cancel(request.id).catch(() => {});
        return;
      }
      pendingPrompt = request.id;
      setPrompt(request);
    };
    answerRef.current = (accept, values, remember = false) => {
      const id = pendingPrompt;
      if (id === null) return;
      pendingPrompt = null;
      setPrompt(null);
      const sent =
        accept === null ? sshApi.cancel(id) : sshApi.answer(id, accept, values, remember);
      void sent.catch(() => {});
      term.focus();
    };

    const target = targetRef.current;
    const logLabel =
      target.name ??
      (target.kind === "ssh"
        ? targetLabel(target)
        : target.kind === "telnet"
          ? target.host
          : target.kind === "serial"
            ? target.port
            : target.kind === "local"
              ? target.shellId
              : "session");
    const start = () => {
      setStatus({ kind: "connecting" });
      setPrompt(null);
      callbacks.current.onRunningChange(true);
      // The encoding picked in the status bar wins over the saved one.
      const encoding = getPane(paneId)?.encoding;
      const opened =
        target.kind === "local"
          ? terminalApi.open(target.shellId, term.cols, term.rows, onData, onEvent)
          : target.kind === "ssh"
            ? sshApi.open({ ...target, encoding }, term.cols, term.rows, onData, onEvent, onPrompt)
            : target.kind === "telnet"
              ? lineApi.telnetOpen({ ...target, encoding }, term.cols, term.rows, onData, onEvent)
              : lineApi.serialOpen({ ...target, encoding }, onData, onEvent);
      opened
        .then((id) => {
          if (disposed) {
            void terminalApi.close(id).catch(() => {});
            return;
          }
          sessionId = id;
          const wasLogging = Boolean(getPane(paneId)?.logging);
          updatePane(paneId, { sessionId: id, logging: undefined });
          // Keep logging after a reconnect, or start if the session asks for it.
          if (wasLogging || target.logOutput) {
            startLog(paneId, logLabel).catch((e: unknown) => setLogError(describeError(t, e)));
          }
        })
        .catch((e: unknown) => {
          if (disposed) return;
          pendingPrompt = null;
          setPrompt(null);
          callbacks.current.onRunningChange(false);
          setStatus({ kind: "failed", message: describeError(t, e) });
        });
    };
    // Telnet is not encrypted: ask every time before connecting.
    if (target.kind === "telnet") {
      setStatus({ kind: "plainWarning" });
      callbacks.current.onRunningChange(false);
      startRef.current = () => {
        startRef.current = null;
        if (!disposed) start();
      };
    } else {
      start();
    }

    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // A hidden pane has no size; fitting it would shrink the shell.
        if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit();
      });
    });
    observer.observe(host);

    return () => {
      disposed = true;
      if (pendingPrompt !== null) void sshApi.cancel(pendingPrompt).catch(() => {});
      answerRef.current = null;
      startRef.current = null;
      osc7.dispose();
      osc52.dispose();
      window.clearTimeout(suggestTimer);
      cancelAnimationFrame(checkFrame);
      removePane(paneId);
      observer.disconnect();
      cancelAnimationFrame(frame);
      subs.forEach((s) => s.dispose());
      term.textarea?.removeEventListener("focus", onTextareaFocus);
      host.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      ack.dispose();
      input.dispose();
      if (sessionId !== null) void terminalApi.close(sessionId).catch(() => {});
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
    // `t` only formats an error message; a language change must not restart the shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, windowsBuild, generation, copySelection, pasteClipboard, paneId]);

  // WebGL only while the pane is on screen: the web view allows about 16
  // WebGL contexts, so with many tabs the hidden ones use the DOM renderer.
  useEffect(() => {
    const term = termRef.current;
    if (!term || !visible) return;
    let webgl: WebglAddon | null = null;
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        addon.dispose();
        if (webgl === addon) webgl = null;
      });
      term.loadAddon(addon);
      webgl = addon;
      term.refresh(0, term.rows - 1);
    } catch {
      // No WebGL: xterm keeps its DOM renderer.
    }
    return () => {
      // The terminal itself may already be gone (restart, close).
      if (webgl && termRef.current === term) webgl.dispose();
    };
  }, [visible, generation, targetKey]);

  // Ctrl+wheel changes the font size (for every terminal, and remembered).
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const size = getTerminalSettings().fontSize + (e.deltaY < 0 ? 1 : -1);
      updateTerminalSettings({ fontSize: size });
    };
    // Capture and not passive: xterm would scroll, the web view would zoom.
    host.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => host.removeEventListener("wheel", onWheel, { capture: true });
  }, []);

  // Take keyboard focus when this pane becomes the active one.
  useEffect(() => {
    if (active && visible) termRef.current?.focus();
  }, [active, visible, generation, focusRequest]);

  // This session's own color wins over the default one.
  const background = target.background ?? settings.background;

  // Apply font and theme changes to the running terminal.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = settings.fontFamily;
    term.options.fontSize = settings.fontSize;
    term.options.theme = themeFor(settings.theme, background);
    fitRef.current?.fit();
  }, [settings, background]);

  const isRemote = target.kind !== "local";
  const remoteLabel =
    target.kind === "ssh"
      ? targetLabel(target)
      : target.kind === "telnet"
        ? telnetLabel(target)
        : target.kind === "serial"
          ? serialLabel(target)
          : "";
  const overlay =
    status.kind === "exited"
      ? t("terminal.exited", { code: status.code ?? "?" })
      : status.kind === "disconnected"
        ? t("terminal.disconnected")
        : status.kind === "failed"
          ? t("terminal.failed", { message: status.message })
          : null;

  return (
    <div
      className={`terminal-view theme-${settings.theme}`}
      style={background ? { background } : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({
          x: e.clientX,
          y: e.clientY,
          canCopy: (termRef.current?.hasSelection() ?? false) || selectionRef.current !== "",
        });
      }}
    >
      {searchOpen && (
        <SearchBar
          searchRef={searchRef}
          onClose={() => {
            setSearchOpen(false);
            termRef.current?.focus();
          }}
        />
      )}
      <div className="terminal-host" ref={hostRef} />
      {ghost && (
        <div
          className="terminal-ghost"
          aria-hidden="true"
          style={{
            left: ghost.left,
            top: ghost.top,
            fontFamily: settings.fontFamily,
            fontSize: settings.fontSize,
          }}
        >
          {ghost.rest}
        </div>
      )}
      {overlay && (
        <div className="terminal-overlay" role="status">
          <p>{overlay}</p>
          <button type="button" onClick={() => setGeneration((g) => g + 1)}>
            {isRemote ? t("terminal.reconnect") : t("terminal.restart")}
          </button>
        </div>
      )}
      {isRemote && status.kind === "connecting" && !prompt && (
        <div className="terminal-overlay" role="status">
          <p>{t("ssh.connecting", { target: remoteLabel })}</p>
        </div>
      )}
      {status.kind === "plainWarning" && (
        <div
          className="terminal-overlay plain-warning"
          role="alertdialog"
          aria-label={t("line.plainTitle")}
        >
          <p>
            <strong>{t("line.plainTitle")}</strong>
          </p>
          <p>{t("line.plainMessage", { target: remoteLabel })}</p>
          <div className="dialog-buttons">
            <button
              type="button"
              className="primary"
              autoFocus
              onClick={() => startRef.current?.()}
            >
              {t("line.plainConnect")}
            </button>
          </div>
        </div>
      )}
      {logError && (
        <div className="terminal-overlay" role="alert">
          <p>{logError}</p>
          <button type="button" onClick={() => setLogError(null)}>
            {t("sessions.dismiss")}
          </button>
        </div>
      )}
      {prompt && (
        <SshPromptView
          key={prompt.id}
          prompt={prompt.prompt}
          canRemember={target.kind === "ssh" && Boolean(target.sessionId)}
          onAnswer={(accept, values, remember) => answerRef.current?.(accept, values, remember)}
          onCancel={() => answerRef.current?.(null, [])}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          canCopy={menu.canCopy}
          chords={{ copy: bindings.copy, paste: bindings.paste, search: bindings.search }}
          onCopy={() => void copySelection()}
          onPaste={() => void pasteClipboard()}
          onSearch={() => setSearchOpen(true)}
          extra={[
            ...(["splitRight", "splitDown", "snippets", "history"] as const).map((c) => ({
              label: t(`keybindings.commands.${c}`),
              chord: bindings[c],
              onClick: () => onCommand(c),
            })),
            {
              label: getPane(paneId)?.logging ? t("sessionLog.stop") : t("sessionLog.start"),
              chord: null,
              onClick: () => {
                const run = getPane(paneId)?.logging
                  ? stopLog(paneId)
                  : startLog(paneId, target.name ?? (remoteLabel || target.kind));
                run.catch((e: unknown) => setLogError(describeError(t, e)));
              },
            },
            ...(target.kind === "ssh"
              ? (["forwards", "sshKeys"] as const).map((c) => ({
                  label: t(`keybindings.commands.${c}`),
                  chord: bindings[c],
                  onClick: () => onCommand(c),
                }))
              : []),
          ]}
          onClose={() => {
            setMenu(null);
            termRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
