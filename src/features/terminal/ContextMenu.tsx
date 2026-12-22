import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

interface Props {
  x: number;
  y: number;
  canCopy: boolean;
  /** Current shortcut for each item, shown next to it. */
  chords: { copy: string | null; paste: string | null; search: string | null };
  onCopy: () => void;
  onPaste: () => void;
  onSearch: () => void;
  onClose: () => void;
  /** More actions after a separator (snippets, forwards ...). */
  extra?: { label: string; chord: string | null; onClick: () => void }[];
}

export function ContextMenu({
  x,
  y,
  canCopy,
  chords,
  onCopy,
  onPaste,
  onSearch,
  onClose,
  extra = [],
}: Props) {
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
  const top = Math.min(y, window.innerHeight - 120 - extra.length * 30);

  return (
    <div ref={ref} className="context-menu" role="menu" style={{ left, top }}>
      <button type="button" role="menuitem" disabled={!canCopy} onClick={run(onCopy)}>
        <span>{t("terminal.menu.copy")}</span>
        {chords.copy && <kbd>{chords.copy}</kbd>}
      </button>
      <button type="button" role="menuitem" onClick={run(onPaste)}>
        <span>{t("terminal.menu.paste")}</span>
        {chords.paste && <kbd>{chords.paste}</kbd>}
      </button>
      <button type="button" role="menuitem" onClick={run(onSearch)}>
        <span>{t("terminal.menu.search")}</span>
        {chords.search && <kbd>{chords.search}</kbd>}
      </button>
      {extra.length > 0 && <hr />}
      {extra.map((item) => (
        <button key={item.label} type="button" role="menuitem" onClick={run(item.onClick)}>
          <span>{item.label}</span>
          {item.chord && <kbd>{item.chord}</kbd>}
        </button>
      ))}
    </div>
  );
}
