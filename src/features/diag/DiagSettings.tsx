import { useState } from "react";
import { useTranslation } from "react-i18next";
import { save } from "@tauri-apps/plugin-dialog";
import { describeError } from "../terminal/errors";
import { diagApi } from "./diag";

/** Saves the diagnostic log to a file the user picks. */
export function DiagSettings() {
  const { t } = useTranslation();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <>
      <p className="settings-note">{t("diag.hint")}</p>
      <div className="field">
        <button
          type="button"
          onClick={async () => {
            setNote(null);
            try {
              const day = new Date().toISOString().slice(0, 10);
              const path = await save({
                defaultPath: `tac-diagnostic-${day}.log`,
                filters: [{ name: "Log", extensions: ["log", "txt"] }],
              });
              if (!path) return;
              await diagApi.exportTo(path);
              setNote({ ok: true, text: t("diag.saved", { path }) });
            } catch (e) {
              setNote({ ok: false, text: describeError(t, e) });
            }
          }}
        >
          {t("diag.export")}
        </button>
      </div>
      {note && (
        <p className={note.ok ? undefined : "ssh-error"} role={note.ok ? "status" : "alert"}>
          {note.text}
        </p>
      )}
    </>
  );
}
