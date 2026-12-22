import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { historyApi, type HistoryEntry } from "./api";
import "./snippets.css";

interface Props {
  /** History scope of the active pane. */
  scope: string;
  /** Puts the command on the command line; `run` also presses Enter. */
  onPick: (command: string, run: boolean) => void;
  onClose: () => void;
}

type Load =
  | { state: "loading" }
  | { state: "ok"; entries: HistoryEntry[] }
  | { state: "error"; message: string };

/** Searches the command history of this session or of all sessions. */
export function HistoryPalette({ scope, onPick, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [index, setIndex] = useState(0);
  const [tick, setTick] = useState(0);
  const [load, setLoad] = useState<Load & { key: string }>({ state: "loading", key: "" });
  const titleId = useId();
  const key = `${all}|${query}|${tick}`;

  useEffect(() => {
    let live = true;
    const handle = window.setTimeout(() => {
      historyApi
        .search(all ? null : scope, query)
        .then((entries) => live && setLoad({ state: "ok", entries, key }))
        .catch((e: unknown) => {
          if (!live) return;
          const code = (e as { code?: string })?.code;
          const message =
            code === "vault_locked" || code === "vault_missing"
              ? t("history.locked")
              : describeError(t, e);
          setLoad({ state: "error", message, key });
        });
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(handle);
    };
  }, [all, query, scope, key, t]);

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

  const entries = load.state === "ok" ? load.entries : [];
  const selected = entries[Math.min(index, entries.length - 1)];
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" });

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog palette" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{t("history.title")}</h2>
        <input
          className="palette-search"
          autoFocus
          value={query}
          placeholder={t("history.search")}
          aria-label={t("history.search")}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIndex((i) => Math.min(i + 1, entries.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setIndex((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter" && selected) {
              e.preventDefault();
              onPick(selected.command, e.ctrlKey);
            }
          }}
        />
        <div className="palette-tools">
          <label className="vault-check">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            {t("history.allSessions")}
          </label>
          <span className="spacer" style={{ flex: 1 }} />
          <span>{t("history.keys")}</span>
        </div>
        <ul className="palette-list" role="listbox" aria-label={t("history.title")}>
          {load.state === "error" && <li className="palette-empty">{load.message}</li>}
          {load.state === "ok" && entries.length === 0 && (
            <li className="palette-empty">{t("history.empty")}</li>
          )}
          {entries.map((entry, i) => (
            <li
              key={`${entry.scope}\n${entry.command}`}
              role="option"
              aria-selected={entry === selected}
              className={`history${entry === selected ? " selected" : ""}`}
              onPointerEnter={() => setIndex(i)}
              onDoubleClick={() => onPick(entry.command, false)}
            >
              <span className="palette-command">{entry.command}</span>
              <span className="palette-when">{when.format(entry.at * 1000)}</span>
              <span className="palette-actions">
                <button type="button" onClick={() => onPick(entry.command, true)}>
                  {t("history.run")}
                </button>
                <button
                  type="button"
                  title={t("history.remove")}
                  aria-label={t("history.remove")}
                  onClick={() =>
                    void historyApi
                      .remove(entry.scope, entry.command)
                      .then(() => setTick((n) => n + 1))
                      .catch(() => {})
                  }
                >
                  ×
                </button>
              </span>
            </li>
          ))}
        </ul>
        <div className="dialog-buttons">
          <button
            type="button"
            disabled={entries.length === 0}
            onClick={() =>
              void historyApi
                .clear(all ? null : scope)
                .then(() => setTick((n) => n + 1))
                .catch(() => {})
            }
          >
            {all ? t("history.clearAll") : t("history.clearThis")}
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            {t("snippets.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
