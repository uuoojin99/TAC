import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "./features/settings/LanguageSelect";
import "./App.css";

export function App() {
  const { t } = useTranslation();

  useEffect(() => {
    document.title = t("app.title");
  }, [t]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>{t("app.welcome")}</h1>
      </header>
      <main className="app-main">
        <p className="placeholder">{t("app.placeholder")}</p>
        <section className="settings" aria-labelledby="settings-title">
          <h2 id="settings-title">{t("settings.title")}</h2>
          <LanguageSelect />
        </section>
      </main>
    </div>
  );
}
