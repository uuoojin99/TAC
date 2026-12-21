import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "./features/settings/LanguageSelect";
import { terminalApi, type ShellInfo } from "./features/terminal/api";
import { describeError } from "./features/terminal/errors";
import { TerminalSettingsForm } from "./features/terminal/TerminalSettingsForm";
import { TerminalView } from "./features/terminal/TerminalView";
import "./App.css";

const LAST_SHELL_KEY = "tac.terminal.lastShell";

type Shells =
  | { state: "loading" }
  | { state: "ready"; list: ShellInfo[]; windowsBuild: number | null }
  | { state: "error"; message: string };

function readLastShell(): string | null {
  try {
    return localStorage.getItem(LAST_SHELL_KEY);
  } catch {
    return null;
  }
}

export function App() {
  const { t } = useTranslation();
  const shellSelectId = useId();
  const [shells, setShells] = useState<Shells>({ state: "loading" });
  const [shellId, setShellId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    document.title = t("app.title");
  }, [t]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([terminalApi.listShells(), terminalApi.platformInfo()])
      .then(([list, info]) => {
        if (cancelled) return;
        setShells({ state: "ready", list, windowsBuild: info.windowsBuild });
        const last = readLastShell();
        setShellId(list.find((s) => s.id === last)?.id ?? list[0]?.id ?? null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setShells({ state: "error", message: describeError(t, e) });
      });
    return () => {
      cancelled = true;
    };
    // Load once; `t` only formats an error message.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseShell = (id: string) => {
    setShellId(id);
    try {
      localStorage.setItem(LAST_SHELL_KEY, id);
    } catch {
      // Not remembered this time.
    }
  };

  const shellLabel = (s: ShellInfo) => t(`shells.${s.kind}`, { distro: s.distro ?? "" });

  return (
    <div className="app">
      <header className="app-header">
        <h1>{t("app.welcome")}</h1>
        {shells.state === "ready" && shells.list.length > 0 && (
          <div className="toolbar-field">
            <label htmlFor={shellSelectId}>{t("toolbar.shell")}</label>
            <select
              id={shellSelectId}
              value={shellId ?? ""}
              onChange={(e) => chooseShell(e.target.value)}
            >
              {shells.list.map((s) => (
                <option key={s.id} value={s.id}>
                  {shellLabel(s)}
                </option>
              ))}
            </select>
          </div>
        )}
        <button
          type="button"
          className="toolbar-button"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((o) => !o)}
        >
          {settingsOpen ? t("toolbar.closeSettings") : t("toolbar.settings")}
        </button>
      </header>
      <div className="app-body">
        <main className="app-main">
          {shells.state === "loading" && <p className="placeholder">{t("app.loading")}</p>}
          {shells.state === "error" && <p className="placeholder">{shells.message}</p>}
          {shells.state === "ready" &&
            (shellId ? (
              <TerminalView key={shellId} shellId={shellId} windowsBuild={shells.windowsBuild} />
            ) : (
              <p className="placeholder">{t("app.noShells")}</p>
            ))}
        </main>
        {settingsOpen && (
          <aside className="settings" aria-labelledby="settings-title">
            <h2 id="settings-title">{t("settings.title")}</h2>
            <LanguageSelect />
            <h3>{t("settings.terminal.title")}</h3>
            <TerminalSettingsForm />
          </aside>
        )}
      </div>
    </div>
  );
}
