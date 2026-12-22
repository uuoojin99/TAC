import { useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { historyApi, setHistorySettings, useHistorySettings } from "./api";

/** Turns history recording and inline suggestions on or off. */
export function HistorySettings() {
  const { t } = useTranslation();
  const settings = useHistorySettings();
  const [note, setNote] = useState<string | null>(null);
  return (
    <>
      <label className="vault-check">
        <input
          type="checkbox"
          checked={settings.record}
          onChange={(e) => setHistorySettings({ ...settings, record: e.target.checked })}
        />
        {t("history.record")}
      </label>
      <label className="vault-check">
        <input
          type="checkbox"
          checked={settings.suggest}
          onChange={(e) => setHistorySettings({ ...settings, suggest: e.target.checked })}
        />
        {t("history.suggest")}
      </label>
      <div className="field">
        <button
          type="button"
          onClick={() =>
            void historyApi
              .clear(null)
              .then(() => setNote(t("history.cleared")))
              .catch((e: unknown) => {
                const code = (e as { code?: string })?.code;
                setNote(code === "vault_locked" ? t("history.locked") : describeError(t, e));
              })
          }
        >
          {t("history.clearEverything")}
        </button>
        {note && <span role="status">{note}</span>}
      </div>
    </>
  );
}
