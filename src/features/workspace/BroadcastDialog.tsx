import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

export interface BroadcastPane {
  paneId: string;
  label: string;
  tab: string;
}

interface Props {
  panes: BroadcastPane[];
  current: string[] | null;
  activePane: string | null;
  onStart: (paneIds: string[]) => void;
  onStop: () => void;
  onClose: () => void;
}

/** Picks the terminals that typing goes to at the same time. */
export function BroadcastDialog({ panes, current, activePane, onStart, onStop, onClose }: Props) {
  const { t } = useTranslation();
  const titleId = useId();
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(current ?? panes.map((p) => p.paneId)),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{t("broadcast.title")}</h2>
        <p>{t("broadcast.hint")}</p>
        {panes.length < 2 ? (
          <p>{t("broadcast.needTwo")}</p>
        ) : (
          <ul className="broadcast-list">
            {panes.map((p) => (
              <li key={p.paneId}>
                <label className="vault-check">
                  <input
                    type="checkbox"
                    checked={picked.has(p.paneId)}
                    onChange={() => toggle(p.paneId)}
                  />
                  {p.label}
                  {p.tab !== p.label && ` · ${p.tab}`}
                  {p.paneId === activePane && ` (${t("broadcast.current")})`}
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="dialog-buttons">
          {current && (
            <button type="button" onClick={onStop}>
              {t("broadcast.stop")}
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            {t("confirm.cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={picked.size < 2}
            onClick={() => onStart(panes.map((p) => p.paneId).filter((id) => picked.has(id)))}
          >
            {t("broadcast.start", { count: picked.size })}
          </button>
        </div>
      </div>
    </div>
  );
}
