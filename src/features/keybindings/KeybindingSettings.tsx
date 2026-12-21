import { useState } from "react";
import "./keybindings.css";
import { useTranslation } from "react-i18next";
import {
  chordOf,
  COMMANDS,
  conflicts,
  isBindable,
  resetBindings,
  setBinding,
  useBindings,
  type Command,
} from "./keybindings";

export function KeybindingSettings() {
  const { t } = useTranslation();
  const bindings = useBindings();
  const [recording, setRecording] = useState<Command | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const clashes = conflicts(bindings);

  return (
    <div className="keybindings">
      <ul>
        {COMMANDS.map((cmd) => {
          const chord = bindings[cmd];
          const clash = chord ? clashes.get(chord) : undefined;
          return (
            <li key={cmd} className={clash ? "conflict" : undefined}>
              <span className="keybinding-name">{t(`keybindings.commands.${cmd}`)}</span>
              <button
                type="button"
                className={`keybinding-chord${recording === cmd ? " recording" : ""}`}
                aria-label={t("keybindings.change", { command: t(`keybindings.commands.${cmd}`) })}
                onClick={() => {
                  setHint(null);
                  setRecording(recording === cmd ? null : cmd);
                }}
                onBlur={() => recording === cmd && setRecording(null)}
                onKeyDown={(e) => {
                  if (recording !== cmd) return;
                  // Keep the key from reaching the terminal or the shortcut handler.
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key === "Escape") {
                    setRecording(null);
                    return;
                  }
                  const next = chordOf(e.nativeEvent);
                  if (!next) return; // lone modifier: keep listening
                  if (!isBindable(next)) {
                    setHint(t("keybindings.needsModifier"));
                    return;
                  }
                  setBinding(cmd, next);
                  setRecording(null);
                }}
              >
                {recording === cmd ? t("keybindings.pressKeys") : (chord ?? t("keybindings.none"))}
              </button>
              <button
                type="button"
                className="keybinding-clear"
                aria-label={t("keybindings.clear", { command: t(`keybindings.commands.${cmd}`) })}
                disabled={chord === null}
                onClick={() => setBinding(cmd, null)}
              >
                ×
              </button>
              {clash && (
                <span className="keybinding-warning" role="alert">
                  {t("keybindings.conflict", {
                    commands: clash
                      .filter((c) => c !== cmd)
                      .map((c) => t(`keybindings.commands.${c}`))
                      .join(", "),
                  })}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {hint && <p className="keybinding-hint">{hint}</p>}
      <div className="field field-end">
        <button type="button" onClick={resetBindings}>
          {t("keybindings.reset")}
        </button>
      </div>
    </div>
  );
}
