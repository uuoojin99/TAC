import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";

import { terminalApi, type SessionEvent } from "./api";
import { ContextMenu } from "./ContextMenu";
import { describeError } from "./errors";
import { AckBatcher, InputQueue } from "./flow";
import { CTRL_V, keyAction } from "./keys";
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
}

const encoder = new TextEncoder();

/** Bytes from xterm's onBinary (each char code is one byte). */
function binaryToBytes(data: string): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data.charCodeAt(i) & 0xff;
  return out;
}

export function TerminalView({ shellId, windowsBuild }: Props) {
  const { t } = useTranslation();
  const settings = useTerminalSettings();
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
  useEffect(() => {
    settingsSnapshot.current = settings;
  }, [settings]);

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
      const action = keyAction(e);
      if (action === null) return true;
      e.preventDefault();
      if (e.type !== "keydown") return false;
      switch (action) {
        case "copy":
          void copySelection();
          break;
        case "paste":
          void pasteClipboard();
          break;
        case "search":
          setSearchOpen(true);
          break;
        case "literal-ctrl-v":
          input.push(encoder.encode(CTRL_V));
          break;
      }
      return false;
    });

    const subs = [
      term.onData((d) => input.push(encoder.encode(d))),
      term.onBinary((d) => input.push(binaryToBytes(d))),
      term.onResize(({ cols, rows }) => {
        if (sessionId !== null) void terminalApi.resize(sessionId, cols, rows).catch(() => {});
      }),
    ];

    const onEvent = (ev: SessionEvent) => {
      if (disposed) return;
      if (ev.type === "connected") setStatus({ kind: "running" });
      else if (ev.type === "exited") {
        sessionId = null;
        setStatus({ kind: "exited", code: ev.code });
      } else {
        sessionId = null;
        setStatus({ kind: "failed", message: ev.detail });
      }
    };

    setStatus({ kind: "connecting" });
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
        term.focus();
      })
      .catch((e: unknown) => {
        if (!disposed) setStatus({ kind: "failed", message: describeError(t, e) });
      });

    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit.fit());
    });
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      subs.forEach((s) => s.dispose());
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
