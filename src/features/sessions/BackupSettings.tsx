import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { open, save } from "@tauri-apps/plugin-dialog";
import { describeError } from "../terminal/errors";
import { MIN_PASSWORD_CHARS, useVault } from "../vault/vault";
import { sessionsApi } from "./api";

const FILTERS = [{ name: "TAC backup", extensions: ["tacbak"] }];

/** Import from other programs, and encrypted backup files. */
export function BackupSettings() {
  const { t } = useTranslation();
  const vault = useVault();
  const password = useRef<HTMLInputElement>(null);
  const [withSecrets, setWithSecrets] = useState(true);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const unlocked = Boolean(vault?.unlocked);

  const takePassword = () => {
    const v = password.current?.value ?? "";
    if (password.current) password.current.value = "";
    return v;
  };

  const run = async (task: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await task();
      if (text) setMessage({ ok: true, text });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : describeError(t, e) });
    } finally {
      setBusy(false);
    }
  };

  const exportBackup = () =>
    run(async () => {
      const pw = takePassword();
      if ([...pw].length < MIN_PASSWORD_CHARS) {
        throw new Error(t("vault.tooShort", { count: MIN_PASSWORD_CHARS }));
      }
      const path = await save({ defaultPath: "tac-backup.tacbak", filters: FILTERS });
      if (!path) return null;
      await sessionsApi.exportBackup(path, pw, withSecrets && unlocked);
      return t("backup.exported");
    });

  const importBackup = () =>
    run(async () => {
      const pw = takePassword();
      const path = await open({ multiple: false, directory: false, filters: FILTERS });
      if (typeof path !== "string") return null;
      const r = await sessionsApi.importBackup(path, pw);
      return t("backup.imported", { sessions: r.sessions, secrets: r.secrets });
    });

  const runImport = (source: "sshConfig" | "putty") =>
    run(async () => t("sessions.imported", { count: await sessionsApi.import(source) }));

  return (
    <div className="backup-settings">
      <div className="field backup-buttons">
        <button type="button" disabled={busy} onClick={() => void runImport("sshConfig")}>
          {t("sessions.importSshConfig")}
        </button>
        <button type="button" disabled={busy} onClick={() => void runImport("putty")}>
          {t("sessions.importPutty")}
        </button>
      </div>
      <p className="vault-hint">{t("backup.intro")}</p>
      <label className="vault-field">
        <span>{t("backup.password")}</span>
        <input ref={password} type="password" autoComplete="off" />
      </label>
      <label className="vault-check">
        <input
          type="checkbox"
          checked={withSecrets && unlocked}
          disabled={!unlocked}
          onChange={(e) => setWithSecrets(e.target.checked)}
        />
        {t("backup.includeSecrets")}
      </label>
      {!unlocked && <p className="vault-hint">{t("backup.lockedHint")}</p>}
      <div className="field backup-buttons">
        <button type="button" disabled={busy} onClick={() => void exportBackup()}>
          {t("backup.export")}
        </button>
        <button type="button" disabled={busy} onClick={() => void importBackup()}>
          {t("backup.import")}
        </button>
      </div>
      {message && (
        <p className={message.ok ? "vault-note" : "vault-error"} role="status">
          {message.text}
        </p>
      )}
    </div>
  );
}
