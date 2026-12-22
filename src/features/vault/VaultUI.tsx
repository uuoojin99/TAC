import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { useVault, vaultApi } from "./vault";
import "./vault.css";

interface FormProps {
  /** Called after the store was opened. */
  onDone?: () => void;
  autoFocus?: boolean;
}

/**
 * Only for a store made by an older version with a master password: that
 * password is typed once, then the store opens by itself on this PC.
 */
export function VaultForm({ onDone, autoFocus }: FormProps) {
  const { t } = useTranslation();
  const id = useId();
  const status = useVault();
  const password = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const el = password.current;
    const pw = el?.value ?? "";
    if (el) el.value = "";
    setError(null);
    setBusy(true);
    try {
      await vaultApi.unlockOnce(pw);
      onDone?.();
    } catch (err) {
      setError(describeError(t, err));
      password.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <p className="vault-note">{t("app.loading")}</p>;
  if (!status.exists) {
    // Creating the store failed (the credential store refused, say).
    return (
      <div className="vault-form">
        <p className="vault-error">{t("vault.createFailed")}</p>
        <button type="button" onClick={() => void vaultApi.openAuto().catch(() => {})}>
          {t("vault.retry")}
        </button>
      </div>
    );
  }
  return (
    <form className="vault-form" onSubmit={(e) => void submit(e)}>
      <p className="vault-note">{t("vault.legacyIntro")}</p>
      <label className="vault-field">
        <span>{t("vault.password")}</span>
        <input
          ref={password}
          type="password"
          autoComplete="current-password"
          autoFocus={autoFocus}
          aria-describedby={error ? `${id}-error` : undefined}
        />
      </label>
      {error && (
        <p id={`${id}-error`} className="vault-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="vault-primary" disabled={busy}>
        {busy ? t("vault.working") : t("vault.unlock")}
      </button>
    </form>
  );
}

/** Settings: where saved passwords are kept. */
export function VaultSettings() {
  const { t } = useTranslation();
  const status = useVault();
  if (!status || !status.unlocked) return <VaultForm />;
  return (
    <p className="vault-state">
      <span className="vault-dot open" aria-hidden="true" />
      {t("vault.kept")}
    </p>
  );
}

/** A modal for the one-time password of an older store. */
export function UnlockDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const titleId = useId();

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
        <h2 id={titleId}>{t("vault.unlockTitle")}</h2>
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
