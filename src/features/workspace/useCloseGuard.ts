import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Asks before the app window closes while `shouldAsk()` is true.
 * `ask(proceed)` shows the question; calling `proceed` closes the window.
 */
export function useCloseGuard(shouldAsk: () => boolean, ask: (proceed: () => void) => void) {
  const latest = useRef({ shouldAsk, ask });
  useEffect(() => {
    latest.current = { shouldAsk, ask };
  });

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    let win: ReturnType<typeof getCurrentWindow>;
    try {
      win = getCurrentWindow();
    } catch {
      return; // Not running inside Tauri (tests, plain browser).
    }
    win
      .onCloseRequested((event) => {
        if (!latest.current.shouldAsk()) return;
        event.preventDefault();
        latest.current.ask(() => void win.destroy());
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
