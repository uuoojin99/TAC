import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { AUTO_LOCK_CHOICES, MIN_PASSWORD_CHARS, useVault, vaultApi } from "./vault";
import "./vault.css";

/** Reads a password input and empties it, so the value is not kept around. */
function take(ref: React.RefObject<HTMLInputElement | null>): string {
  const el = ref.current;
  if (!el) return "";
  const v = el.value;
  el.value = "";
  return v;
}

interface FormProps {
  /** Called after the vault was created or unlocked. */
  onDone?: () => void;
  autoFocus?: boolean;
}

/** Create a master password, or unlock with it, depending on the state. */
export function VaultForm({ onDone, autoFocus }: FormProps) {
  const { t } = useTranslation();
  const id = useId();
  const status = useVault();
  const password = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLInputElement>(null);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const creating = status !== null && !status.exists;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const pw = take(password);
    const again = creating ? take(confirm) : pw;
    setError(null);
    if (creating && [...pw].length < MIN_PASSWORD_CHARS) {
      setError(t("vault.tooShort", { count: MIN_PASSWORD_CHARS }));
      return;
    }
    if (pw !== again) {
      setError(t("vault.mismatch"));
      return;
    }
    setBusy(true);
    try {
      await (creating ? vaultApi.create(pw, remember) : vaultApi.unlock(pw, remember));
      onDone?.();
    } catch (err) {
      setError(describeError(t, err));
      password.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <p className="vault-note">{t("app.loading")}</p>;
  return (
    <form className="vault-form" onSubmit={(e) => void submit(e)}>
      <p className="vault-note">{creating ? t("vault.createIntro") : t("vault.unlockIntro")}</p>
      <label className="vault-field">
        <span>{t("vault.password")}</span>
        <input
          ref={password}
          type="password"
          autoComplete={creating ? "new-password" : "current-password"}
          autoFocus={autoFocus}
          aria-describedby={error ? `${id}-error` : undefined}
        />
      </label>
      {creating && (
        <label className="vault-field">
          <span>{t("vault.confirm")}</span>
          <input ref={confirm} type="password" autoComplete="new-password" />
        </label>
      )}
      <label className="vault-check">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        {t("vault.remember")}
      </label>
      <p className="vault-hint">{t("vault.rememberHint")}</p>
      {error && (
        <p id={`${id}-error`} className="vault-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="vault-primary" disabled={busy}>
        {busy ? t("vault.working") : creating ? t("vault.create") : t("vault.unlock")}
      </button>
    </form>
  );
}

function ChangePassword() {
  const { t } = useTranslation();
  const old = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLInputElement>(null);
  const again = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const o = take(old);
    const n = take(next);
    const a = take(again);
    if ([...n].length < MIN_PASSWORD_CHARS) {
      setMessage({ ok: false, text: t("vault.tooShort", { count: MIN_PASSWORD_CHARS }) });
      return;
    }
    if (n !== a) {
      setMessage({ ok: false, text: t("vault.mismatch") });
      return;
    }
    setBusy(true);
    try {
      await vaultApi.changePassword(o, n);
      setMessage({ ok: true, text: t("vault.changed") });
    } catch (err) {
      setMessage({ ok: false, text: describeError(t, err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="vault-details">
      <summary>{t("vault.change")}</summary>
      <form className="vault-form" onSubmit={(e) => void submit(e)}>
        <label className="vault-field">
          <span>{t("vault.oldPassword")}</span>
          <input ref={old} type="password" autoComplete="current-password" />
        </label>
        <label className="vault-field">
          <span>{t("vault.newPassword")}</span>
          <input ref={next} type="password" autoComplete="new-password" />
        </label>
        <label className="vault-field">
          <span>{t("vault.confirm")}</span>
          <input ref={again} type="password" autoComplete="new-password" />
        </label>
        {message && (
          <p className={message.ok ? "vault-note" : "vault-error"} role="status">
            {message.text}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {t("vault.changeButton")}
        </button>
      </form>
    </details>
  );
}

/** Settings section for the encrypted store. */
export function VaultSettings() {
  const { t } = useTranslation();
  const status = useVault();
  const autoId = useId();

  if (!status || !status.unlocked) return <VaultForm />;
  return (
    <div className="vault-settings">
      <p className="vault-state">
        <span className="vault-dot open" aria-hidden="true" />
        {t("vault.isUnlocked")}
        <button type="button" onClick={() => void vaultApi.lock()}>
          {t("vault.lock")}
        </button>
      </p>
      <p className="vault-note">
        {status.remembered ? t("vault.rememberedOn") : t("vault.rememberedOff")}
        {status.remembered && (
          <>
            {" "}
            <button type="button" className="link-button" onClick={() => void vaultApi.forget()}>
              {t("vault.forget")}
            </button>
          </>
        )}
      </p>
      <div className="field">
        <label htmlFor={autoId}>{t("vault.autoLock")}</label>
        <select
          id={autoId}
          value={status.autoLockMinutes}
          onChange={(e) => void vaultApi.setAutoLock(Number(e.target.value))}
        >
          {AUTO_LOCK_CHOICES.map((m) => (
            <option key={m} value={m}>
              {m === 0 ? t("vault.autoLockNever") : t("vault.autoLockMinutes", { count: m })}
            </option>
          ))}
        </select>
      </div>
      <ChangePassword />
    </div>
  );
}

/** A modal asking for the master password (or to create one). */
export function UnlockDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const titleId = useId();
  const status = useVault();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="dialog vault-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <h2 id={titleId}>
          {status && !status.exists ? t("vault.createTitle") : t("vault.unlockTitle")}
        </h2>
        <VaultForm onDone={onClose} autoFocus />
        <div className="dialog-buttons">
          <button type="button" onClick={onClose}>
            {t("ssh.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Toolbar button: shows whether the store is open, locks or asks to unlock. */
export function VaultButton() {
  const { t } = useTranslation();
  const status = useVault();
  const [dialog, setDialog] = useState(false);
  if (!status) return null;
  const open = status.unlocked;
  return (
    <>
      <button
        type="button"
        className={`toolbar-button vault-button${open ? " open" : ""}`}
        title={open ? t("vault.lockHint") : t("vault.unlockHint")}
        onClick={() => (open ? void vaultApi.lock() : setDialog(true))}
      >
        <span className={`vault-dot${open ? " open" : ""}`} aria-hidden="true" />
        {open ? t("vault.unlockedShort") : t("vault.lockedShort")}
      </button>
      {dialog && <UnlockDialog onClose={() => setDialog(false)} />}
    </>
  );
}
