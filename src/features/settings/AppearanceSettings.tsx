import { useTranslation } from "react-i18next";
import { ACCENTS, setAppearance, useAppearance, type AccentId, type ThemeMode } from "./appearance";

/** Light or dark, and the accent color. */
export function AppearanceSettings() {
  const { t } = useTranslation();
  const a = useAppearance();
  return (
    <>
      <div className="field">
        <span id="appearance-mode">{t("appearance.mode")}</span>
        <div className="segmented" role="radiogroup" aria-labelledby="appearance-mode">
          {(["light", "dark"] as ThemeMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={a.mode === mode}
              onClick={() => setAppearance({ mode })}
            >
              {t(`appearance.${mode}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span id="appearance-accent">{t("appearance.accent")}</span>
        <div className="swatches" role="radiogroup" aria-labelledby="appearance-accent">
          {(Object.keys(ACCENTS) as AccentId[]).map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              className="swatch"
              aria-checked={a.accent === id}
              aria-label={t(`appearance.colors.${id}`)}
              title={t(`appearance.colors.${id}`)}
              style={{ background: ACCENTS[id][a.mode] }}
              onClick={() => setAppearance({ accent: id })}
            />
          ))}
        </div>
      </div>
    </>
  );
}
