import { useId } from "react";
import { useTranslation } from "react-i18next";
import { SUPPORTED_LANGUAGES, changeLanguage, isLanguage } from "../../i18n";

export function LanguageSelect() {
  const { t, i18n } = useTranslation();
  const id = useId();

  return (
    <div className="field">
      <label htmlFor={id}>{t("settings.language")}</label>
      <select
        id={id}
        value={i18n.resolvedLanguage}
        onChange={(e) => {
          if (isLanguage(e.target.value)) void changeLanguage(e.target.value);
        }}
      >
        {SUPPORTED_LANGUAGES.map((lang) => (
          <option key={lang} value={lang}>
            {t(`settings.languages.${lang}`)}
          </option>
        ))}
      </select>
    </div>
  );
}
