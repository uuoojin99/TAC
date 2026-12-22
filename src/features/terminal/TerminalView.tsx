import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import { commandFor, getBindings, useBindings, type Command } from "../keybindings/keybindings";
import { parseOsc7, removePane, updatePane } from "../files/bridge";
import { lineApi, serialLabel, telnetLabel } from "../line/api";
import { sshApi, targetLabel, type PromptRequest } from "../ssh/api";
import { SshPromptView } from "../ssh/SshPromptView";
import type { SessionTarget } from "../workspace/model";
import { terminalApi, type SessionEvent } from "./api";
import { ContextMenu } from "./ContextMenu";
import { describeError } from "./errors";
import { AckBatcher, InputQueue } from "./flow";
import { CTRL_V, isLiteralCtrlV } from "./keys";
import { SearchBar } from "./SearchBar";
import { useTerminalSettings } from "./settings";
import { THEMES } from "./themes";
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
}: Props) {
  const { t } = useTranslation();
  const settings = useTerminalSettings();
  const bindings = useBindings();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "connecting" });
  const [searchOpen, setSearchOpen] = useState(false);
  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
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
  const answerRef = useRef<((accept: boolean | null, values: string[]) => void) | null>(null);
  // Starts a Telnet connection once the user accepts the plaintext warning.
  const startRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    settingsSnapshot.current = settings;
    callbacks.current = { onFocus, onRunningChange, onCommand };
    targetRef.current = target;
  });

  const copySelection = useCallback(async () => {
    const term = termRef.current;
    if (!term?.hasSelection()) return;
    await navigator.clipboard.writeText(term.getSelection());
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
      theme: THEMES[initial.theme],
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
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      // No WebGL: xterm keeps its DOM renderer.
    }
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
    updatePane(paneId, {
      kind: current.kind,
      sessionId: null,
      cwd: null,
      label: current.kind === "ssh" ? targetLabel(current) : undefined,
      send: (text) => input.push(encoder.encode(text)),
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
        if (e.type === "keydown") input.push(encoder.encode(CTRL_V));
        return false;
      }
      return true;
    });

    const onTextareaFocus = () => callbacks.current.onFocus();
    term.textarea?.addEventListener("focus", onTextareaFocus);

    const subs = [
      term.onData((d) => input.push(encoder.encode(d))),
      term.onBinary((d) => input.push(binaryToBytes(d))),
      term.onResize(({ cols, rows }) => {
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
      term.write(bytes, () => ack.add(bytes.length));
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
    answerRef.current = (accept, values) => {
      const id = pendingPrompt;
      if (id === null) return;
      pendingPrompt = null;
      setPrompt(null);
      const sent = accept === null ? sshApi.cancel(id) : sshApi.answer(id, accept, values);
      void sent.catch(() => {});
      term.focus();
    };

    const target = targetRef.current;
    const start = () => {
      setStatus({ kind: "connecting" });
      setPrompt(null);
      callbacks.current.onRunningChange(true);
      const opened =
        target.kind === "local"
          ? terminalApi.open(target.shellId, term.cols, term.rows, onData, onEvent)
          : target.kind === "ssh"
            ? sshApi.open(target, term.cols, term.rows, onData, onEvent, onPrompt)
            : target.kind === "telnet"
              ? lineApi.telnetOpen(target, term.cols, term.rows, onData, onEvent)
              : lineApi.serialOpen(target, onData, onEvent);
      opened
        .then((id) => {
          if (disposed) {
            void terminalApi.close(id).catch(() => {});
            return;
          }
          sessionId = id;
          updatePane(paneId, { sessionId: id });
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
      removePane(paneId);
      observer.disconnect();
      cancelAnimationFrame(frame);
      subs.forEach((s) => s.dispose());
      term.textarea?.removeEventListener("focus", onTextareaFocus);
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

  // Take keyboard focus when this pane becomes the active one.
  useEffect(() => {
    if (active && visible) termRef.current?.focus();
  }, [active, visible, generation, focusRequest]);

  // Apply font and theme changes to the running terminal.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = settings.fontFamily;
    term.options.fontSize = settings.fontSize;
    term.options.theme = THEMES[settings.theme];
    fitRef.current?.fit();
  }, [settings]);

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
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({
          x: e.clientX,
          y: e.clientY,
          canCopy: termRef.current?.hasSelection() ?? false,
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
      {prompt && (
        <SshPromptView
          key={prompt.id}
          prompt={prompt.prompt}
          onAnswer={(accept, values) => answerRef.current?.(accept, values)}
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
          onClose={() => {
            setMenu(null);
            termRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
