import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { SearchAddon } from "@xterm/addon-search";

interface Props {
  /** Read only in handlers and effects, never during render. */
  searchRef: RefObject<SearchAddon | null>;
  onClose: () => void;
}

const DECORATIONS = {
  matchOverviewRuler: "#facc15",
  activeMatchColorOverviewRuler: "#f97316",
  matchBackground: "#854d0e",
  activeMatchBackground: "#c2410c",
};

export function SearchBar({ searchRef, onClose }: Props) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ index: number; count: number } | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const search = searchRef.current;
    if (!search) return;
    const sub = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setResult({ index: resultIndex, count: resultCount }),
    );
    return () => {
      sub.dispose();
      search.clearDecorations();
    };
  }, [searchRef]);

  const find = (backward: boolean) => {
    const search = searchRef.current;
    if (!query || !search) return;
    const opts = { decorations: DECORATIONS };
    if (backward) search.findPrevious(query, opts);
    else search.findNext(query, opts);
  };

  return (
    <div className="terminal-search" role="search">
      <input
        ref={inputRef}
        type="text"
        aria-label={t("terminal.search.label")}
        placeholder={t("terminal.search.placeholder")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          const search = searchRef.current;
          if (!search) return;
          if (e.target.value)
            search.findNext(e.target.value, { decorations: DECORATIONS, incremental: true });
          else {
            search.clearDecorations();
            setResult(null);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            find(e.shiftKey);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className="terminal-search-count" aria-live="polite">
        {query && result
          ? result.count === 0
            ? t("terminal.search.noResults")
            : t("terminal.search.count", { current: result.index + 1, total: result.count })
          : ""}
      </span>
      <button type="button" onClick={() => find(true)} aria-label={t("terminal.search.previous")}>
        ↑
      </button>
      <button type="button" onClick={() => find(false)} aria-label={t("terminal.search.next")}>
        ↓
      </button>
      <button type="button" onClick={onClose} aria-label={t("terminal.search.close")}>
        ✕
      </button>
    </div>
  );
}
