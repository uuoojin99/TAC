import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import { commandFor, getBindings, useBindings, type Command } from "../keybindings/keybindings";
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
  | { kind: "failed"; message: string };

interface Props {
  shellId: string;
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
  shellId,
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
  const [menu, setMenu] = useState<{ x: number; y: number; canCopy: boolean } | null>(null);
  const [generation, setGeneration] = useState(0);
  // Latest settings for a new terminal, without restarting the shell on change.
  const settingsSnapshot = useRef(settings);
  // Latest callbacks, so the terminal effect does not re-run when they change.
  const callbacks = useRef({ onFocus, onRunningChange, onCommand });
  useEffect(() => {
    settingsSnapshot.current = settings;
    callbacks.current = { onFocus, onRunningChange, onCommand };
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
      callbacks.current.onRunningChange(false);
      if (ev.type === "exited") setStatus({ kind: "exited", code: ev.code });
      else setStatus({ kind: "failed", message: ev.detail });
    };

    setStatus({ kind: "connecting" });
    callbacks.current.onRunningChange(true);
    terminalApi
      .open(
        shellId,
        term.cols,
        term.rows,
        (bytes) => {
          if (disposed) return;
          term.write(bytes, () => ack.add(bytes.length));
        },
        onEvent,
      )
      .then((id) => {
        if (disposed) {
          void terminalApi.close(id).catch(() => {});
          return;
        }
        sessionId = id;
      })
      .catch((e: unknown) => {
        if (disposed) return;
        callbacks.current.onRunningChange(false);
        setStatus({ kind: "failed", message: describeError(t, e) });
      });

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
  }, [shellId, windowsBuild, generation, copySelection, pasteClipboard]);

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

  const overlay =
    status.kind === "exited"
      ? t("terminal.exited", { code: status.code ?? "?" })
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
            {t("terminal.restart")}
          </button>
        </div>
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
