import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

interface Props {
  x: number;
  y: number;
  canCopy: boolean;
  onCopy: () => void;
  onPaste: () => void;
  onSearch: () => void;
  onClose: () => void;
}

export function ContextMenu({ x, y, canCopy, onCopy, onPaste, onSearch, onClose }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  // Keep the menu inside the window.
  const left = Math.min(x, window.innerWidth - 200);
  const top = Math.min(y, window.innerHeight - 120);

  return (
    <div ref={ref} className="context-menu" role="menu" style={{ left, top }}>
      <button type="button" role="menuitem" disabled={!canCopy} onClick={run(onCopy)}>
        <span>{t("terminal.menu.copy")}</span>
        <kbd>Ctrl+Shift+C</kbd>
      </button>
      <button type="button" role="menuitem" onClick={run(onPaste)}>
        <span>{t("terminal.menu.paste")}</span>
        <kbd>Ctrl+Shift+V</kbd>
      </button>
      <button type="button" role="menuitem" onClick={run(onSearch)}>
        <span>{t("terminal.menu.search")}</span>
        <kbd>Ctrl+Shift+F</kbd>
      </button>
    </div>
  );
}
