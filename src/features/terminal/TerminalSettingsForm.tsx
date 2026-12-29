import { useId } from "react";
import { useTranslation } from "react-i18next";
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  resetTerminalSettings,
  updateTerminalSettings,
  useTerminalSettings,
} from "./settings";
import { BackgroundPicker } from "./BackgroundPicker";

export function TerminalSettingsForm() {
  const { t } = useTranslation();
  const settings = useTerminalSettings();
  const ids = {
    font: useId(),
    size: useId(),
    theme: useId(),
    background: useId(),
    serverCopy: useId(),
    copyOnSelect: useId(),
  };

  return (
    <>
      <div className="field">
        <label htmlFor={ids.font}>{t("settings.terminal.fontFamily")}</label>
        <input
          id={ids.font}
          type="text"
          defaultValue={settings.fontFamily}
          key={settings.fontFamily}
          onBlur={(e) => updateTerminalSettings({ fontFamily: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={ids.size}>{t("settings.terminal.fontSize")}</label>
        <input
          id={ids.size}
          type="number"
          min={FONT_SIZE_MIN}
          max={FONT_SIZE_MAX}
          value={settings.fontSize}
          onChange={(e) => {
            const n = e.target.valueAsNumber;
            if (Number.isFinite(n)) updateTerminalSettings({ fontSize: n });
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={ids.theme}>{t("settings.terminal.theme")}</label>
        <select
          id={ids.theme}
          value={settings.theme}
          onChange={(e) =>
            updateTerminalSettings({ theme: e.target.value === "light" ? "light" : "dark" })
          }
        >
          <option value="dark">{t("settings.terminal.themes.dark")}</option>
          <option value="light">{t("settings.terminal.themes.light")}</option>
        </select>
      </div>
      <div className="field">
        <span id={ids.background}>{t("terminalColor.background")}</span>
        <BackgroundPicker
          value={settings.background}
          onChange={(background) => updateTerminalSettings({ background })}
          noneLabel={t("terminalColor.themeDefault")}
          labelledBy={ids.background}
        />
      </div>
      <p className="settings-note">{t("terminalColor.hint")}</p>
      <div className="field field-check">
        <input
          id={ids.copyOnSelect}
          type="checkbox"
          checked={settings.copyOnSelect}
          onChange={(e) => updateTerminalSettings({ copyOnSelect: e.target.checked })}
        />
        <label htmlFor={ids.copyOnSelect}>{t("settings.terminal.copyOnSelect")}</label>
      </div>
      <div className="field field-check">
        <input
          id={ids.serverCopy}
          type="checkbox"
          checked={settings.serverCopy}
          onChange={(e) => updateTerminalSettings({ serverCopy: e.target.checked })}
        />
        <label htmlFor={ids.serverCopy}>{t("settings.terminal.serverCopy")}</label>
      </div>
      <p className="settings-note">{t("settings.terminal.serverCopyHint")}</p>
      <div className="field field-end">
        <button type="button" onClick={resetTerminalSettings}>
          {t("settings.terminal.reset")}
        </button>
      </div>
    </>
  );
}
