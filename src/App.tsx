import { useEffect, useId, useRef, useState } from "react";
import { useDialogDrag } from "./components/useDialogDrag";
import { useTranslation } from "react-i18next";
import { KeybindingSettings } from "./features/keybindings/KeybindingSettings";
import { LanguageSelect } from "./features/settings/LanguageSelect";
import { terminalApi, type ShellInfo } from "./features/terminal/api";
import { describeError } from "./features/terminal/errors";
import { TerminalSettingsForm } from "./features/terminal/TerminalSettingsForm";
import { UpdateNotice, UpdateSettings } from "./features/updates/UpdateUI";
import { BackupSettings } from "./features/sessions/BackupSettings";
import { QueueSettings } from "./features/files/QueueSettings";
import { HistorySettings } from "./features/snippets/HistorySettings";
import { KeyManager } from "./features/ssh/KeyManager";
import { DiagSettings } from "./features/diag/DiagSettings";
import { AppearanceSettings } from "./features/settings/AppearanceSettings";
import { toggleTheme, useAppearance } from "./features/settings/appearance";
import { GearIcon, MoonIcon, SunIcon } from "./components/icons";
import { startVault } from "./features/vault/vault";
import { VaultSettings } from "./features/vault/VaultUI";
import { Workspace } from "./features/workspace/Workspace";
import "./App.css";

const DEFAULT_SHELL_KEY = "tac.terminal.defaultShell";

const SECTIONS = [
  "general",
  "terminal",
  "shortcuts",
  "security",
  "files",
  "backup",
  "diag",
] as const;
type Section = (typeof SECTIONS)[number];

type Shells =
  | { state: "loading" }
  | { state: "ready"; list: ShellInfo[]; windowsBuild: number | null }
  | { state: "error"; message: string };

function readDefaultShell(): string | null {
  try {
    return localStorage.getItem(DEFAULT_SHELL_KEY);
  } catch {
    return null;
  }
}

export function App() {
  const { t } = useTranslation();
  const defaultShellSelectId = useId();
  const [shells, setShells] = useState<Shells>({ state: "loading" });
  const [defaultShell, setDefaultShell] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [section, setSection] = useState<Section>("general");
  const settingsRef = useRef<HTMLDivElement>(null);

  // The settings window: focus it when it opens, Escape closes it.
  useEffect(() => {
    if (!settingsOpen) return;
    settingsRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A dialog opened from the settings (unlock, key) closes first.
      if (document.querySelectorAll('[aria-modal="true"]').length > 1) return;
      e.preventDefault();
      setSettingsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen]);

  useEffect(() => {
    document.title = t("app.title");
  }, [t]);

  useEffect(() => startVault(), []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([terminalApi.listShells(), terminalApi.platformInfo()])
      .then(([list, info]) => {
        if (cancelled) return;
        setShells({ state: "ready", list, windowsBuild: info.windowsBuild });
        const saved = readDefaultShell();
        setDefaultShell(list.find((s) => s.id === saved)?.id ?? list[0]?.id ?? null);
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

  const chooseDefaultShell = (id: string) => {
    setDefaultShell(id);
    try {
      localStorage.setItem(DEFAULT_SHELL_KEY, id);
    } catch {
      // Not remembered this time.
    }
  };

  const shellLabel = (s: ShellInfo) => t(`shells.${s.kind}`, { distro: s.distro ?? "" });

  const appearance = useAppearance();
  const settingsDrag = useDialogDrag();
  const themeButton = (
    <button
      type="button"
      className="toolbar-button icon-button"
      aria-label={appearance.mode === "dark" ? t("appearance.toLight") : t("appearance.toDark")}
      title={appearance.mode === "dark" ? t("appearance.toLight") : t("appearance.toDark")}
      onClick={toggleTheme}
    >
      {appearance.mode === "dark" ? <SunIcon /> : <MoonIcon />}
    </button>
  );
  const settingsButton = (
    <button
      type="button"
      className="toolbar-button icon-button"
      aria-haspopup="dialog"
      aria-label={t("toolbar.settings")}
      title={t("toolbar.settings")}
      onClick={() => setSettingsOpen(true)}
    >
      <GearIcon />
    </button>
  );

  return (
    <div className="app">
      <h1 className="visually-hidden">{t("app.welcome")}</h1>
      <UpdateNotice />
      <div className="app-body">
        <main className="app-main">
          {shells.state === "ready" && defaultShell ? (
            <Workspace
              shells={shells.list}
              windowsBuild={shells.windowsBuild}
              defaultShellId={defaultShell}
              shellLabel={shellLabel}
              toolbarEnd={
                <>
                  {themeButton}
                  {settingsButton}
                </>
              }
            />
          ) : (
            <>
              <div className="app-header">{settingsButton}</div>
              <p className="placeholder">
                {shells.state === "loading"
                  ? t("app.loading")
                  : shells.state === "error"
                    ? shells.message
                    : t("app.noShells")}
              </p>
            </>
          )}
        </main>
        {settingsOpen && (
          <div
            className="dialog-backdrop settings-backdrop"
            onPointerDown={(e) => e.target === e.currentTarget && setSettingsOpen(false)}
          >
            <div
              className="settings"
              style={settingsDrag.style}
              role="dialog"
              aria-modal="true"
              aria-labelledby="settings-title"
              ref={settingsRef}
              tabIndex={-1}
            >
              <div
                className="settings-head drag-handle"
                onPointerDown={settingsDrag.handle.onPointerDown}
              >
                <h2 id="settings-title">{t("settings.title")}</h2>
                <button
                  type="button"
                  className="settings-close"
                  aria-label={t("toolbar.closeSettings")}
                  title={t("toolbar.closeSettings")}
                  onClick={() => setSettingsOpen(false)}
                >
                  ×
                </button>
              </div>
              <div className="settings-layout">
                <div
                  className="settings-tabs"
                  role="tablist"
                  aria-orientation="vertical"
                  aria-label={t("settings.title")}
                >
                  {SECTIONS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      id={`settings-tab-${id}`}
                      aria-selected={section === id}
                      aria-controls="settings-section"
                      onClick={() => setSection(id)}
                    >
                      {t(`settings.sections.${id}`)}
                    </button>
                  ))}
                </div>
                <div
                  id="settings-section"
                  role="tabpanel"
                  aria-labelledby={`settings-tab-${section}`}
                >
                  {section === "general" && (
                    <>
                      <LanguageSelect />
                      <h3>{t("appearance.title")}</h3>
                      <AppearanceSettings />
                      <h3>{t("updates.title")}</h3>
                      <UpdateSettings />
                    </>
                  )}
                  {section === "terminal" && (
                    <>
                      <h3>{t("settings.terminal.title")}</h3>
                      {shells.state === "ready" && shells.list.length > 0 && (
                        <div className="field">
                          <label htmlFor={defaultShellSelectId}>
                            {t("settings.terminal.defaultShell")}
                          </label>
                          <select
                            id={defaultShellSelectId}
                            value={defaultShell ?? ""}
                            onChange={(e) => chooseDefaultShell(e.target.value)}
                          >
                            {shells.list.map((s) => (
                              <option key={s.id} value={s.id}>
                                {shellLabel(s)}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <TerminalSettingsForm />
                      <h3>{t("history.settingsTitle")}</h3>
                      <HistorySettings />
                    </>
                  )}
                  {section === "shortcuts" && (
                    <>
                      <h3>{t("keybindings.title")}</h3>
                      <KeybindingSettings />
                    </>
                  )}
                  {section === "security" && (
                    <>
                      <h3>{t("vault.title")}</h3>
                      <VaultSettings />
                      <h3>{t("keys.title")}</h3>
                      <KeyManager />
                    </>
                  )}
                  {section === "files" && (
                    <>
                      <h3>{t("files.queueTitle")}</h3>
                      <QueueSettings />
                    </>
                  )}
                  {section === "backup" && (
                    <>
                      <h3>{t("backup.title")}</h3>
                      <BackupSettings />
                    </>
                  )}
                  {section === "diag" && (
                    <>
                      <h3>{t("diag.title")}</h3>
                      <DiagSettings />
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
