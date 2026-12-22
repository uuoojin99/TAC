import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { keysApi, type KeyInfo } from "./api";

interface Props {
  /** A connected SSH terminal to add keys to, if any. */
  install?: { session: number; title: string } | null;
}

/** Lists and makes SSH key pairs in `~/.ssh`; copies or installs public keys. */
export function KeyManager({ install }: Props) {
  const { t } = useTranslation();
  const [keys, setKeys] = useState<KeyInfo[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("id_ed25519");
  const [kind, setKind] = useState<"ed25519" | "rsa">("ed25519");
  const [comment, setComment] = useState("");
  const passRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(() => {
    keysApi
      .list()
      .then(setKeys)
      .catch((e: unknown) => setError(describeError(t, e)));
  }, [t]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const generate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNote(null);
    // Read the passphrase once and clear the field right away.
    const passphrase = passRef.current?.value ?? "";
    if (passRef.current) passRef.current.value = "";
    setBusy(true);
    try {
      const made = await keysApi.generate(name.trim(), kind, comment.trim(), passphrase || null);
      setNote(t("keys.made", { path: made.path }));
      setMaking(false);
      refresh();
    } catch (err) {
      setError(describeError(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="key-manager">
      {keys === null ? null : keys.length === 0 ? (
        <p>{t("keys.empty")}</p>
      ) : (
        <ul className="key-list">
          {keys.map((k) => (
            <li key={k.path}>
              <div>
                <strong>{k.name}</strong> <span className="key-alg">{k.algorithm}</span>
                {k.comment && <span className="key-comment"> {k.comment}</span>}
                <div className="key-fp">{k.fingerprint}</div>
              </div>
              <div className="key-actions">
                <button
                  type="button"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(k.publicKey)
                      .then(() => setNote(t("keys.copied", { name: k.name })))
                      .catch((e: unknown) => setError(describeError(t, e)))
                  }
                >
                  {t("keys.copy")}
                </button>
                {install && (
                  <button
                    type="button"
                    title={t("keys.installHint", { name: install.title })}
                    onClick={() => {
                      setError(null);
                      void keysApi
                        .install(install.session, k.name)
                        .then((r) =>
                          setNote(
                            r === "added"
                              ? t("keys.installed", { name: install.title })
                              : t("keys.present", { name: install.title }),
                          ),
                        )
                        .catch((e: unknown) => setError(describeError(t, e)));
                    }}
                  >
                    {t("keys.install")}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {making ? (
        <form className="key-form" onSubmit={generate}>
          <label className="ssh-field">
            <span>{t("keys.type")}</span>
            <select
              value={kind}
              onChange={(e) => {
                const next = e.target.value as "ed25519" | "rsa";
                setKind(next);
                if (name === `id_${kind}`) setName(`id_${next}`);
              }}
            >
              <option value="ed25519">{t("keys.ed25519")}</option>
              <option value="rsa">{t("keys.rsa")}</option>
            </select>
          </label>
          <label className="ssh-field">
            <span>{t("keys.fileName")}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
          </label>
          <label className="ssh-field">
            <span>{t("keys.comment")}</span>
            <input
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="me@my-pc"
            />
          </label>
          <label className="ssh-field">
            <span>{t("keys.passphrase")}</span>
            <input ref={passRef} type="password" autoComplete="new-password" />
          </label>
          <div className="dialog-buttons">
            <button type="button" onClick={() => setMaking(false)}>
              {t("confirm.cancel")}
            </button>
            <button type="submit" className="primary safe" disabled={busy}>
              {busy ? t("keys.making") : t("keys.generate")}
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setMaking(true)}>
          {t("keys.new")}
        </button>
      )}
      {note && <p role="status">{note}</p>}
      {error && (
        <p className="ssh-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The key manager in its own dialog, opened from a terminal. */
export function KeyDialog({
  install,
  onClose,
}: {
  install: { session: number; title: string } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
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
      <div className="dialog wide" role="dialog" aria-modal="true" aria-label={t("keys.title")}>
        <h2>{t("keys.title")}</h2>
        <KeyManager install={install} />
        <div className="dialog-buttons">
          <button type="button" onClick={onClose}>
            {t("snippets.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
