import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { SshPrompt } from "./api";

interface Props {
  prompt: SshPrompt;
  /** Called once; `values` holds what was typed (secrets), in field order. */
  onAnswer: (accept: boolean, values: string[], remember: boolean) => void;
  onCancel: () => void;
  /** Offer "save the password" (a saved session whose secret can be kept). */
  canRemember?: boolean;
}

/**
 * A question shown over the pane while it connects. Secret fields are
 * uncontrolled inputs: their text never enters React state, and the inputs
 * are cleared as soon as the answer is sent.
 */
export function SshPromptView({ prompt, onAnswer, onCancel, canRemember }: Props) {
  const { t } = useTranslation();
  const formRef = useRef<HTMLFormElement>(null);
  const [remember, setRemember] = useState(true);

  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>("input, button.primary")?.focus();
  }, [prompt]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const inputs = Array.from(
      e.currentTarget.querySelectorAll<HTMLInputElement>("input:not([type=checkbox])"),
    );
    const values = inputs.map((i) => i.value);
    inputs.forEach((i) => (i.value = ""));
    onAnswer(true, values, offer && remember);
  };

  const fields =
    prompt.type === "password"
      ? [{ text: t("ssh.prompt.password", { user: prompt.user, host: prompt.host }), echo: false }]
      : prompt.type === "passphrase"
        ? [{ text: t("ssh.prompt.passphrase", { path: prompt.path }), echo: false }]
        : prompt.type === "keyboardInteractive"
          ? prompt.fields
          : [];
  const offer = Boolean(canRemember) && fields.length === 1 && !fields[0]!.echo;

  return (
    <div className="ssh-prompt-backdrop">
      <form
        ref={formRef}
        className="dialog ssh-prompt"
        role="dialog"
        aria-modal="true"
        aria-label={t(`ssh.prompt.title.${prompt.type}`)}
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      >
        <h2>{t(`ssh.prompt.title.${prompt.type}`)}</h2>
        {prompt.type === "hostKeyUnknown" && (
          <>
            <p>{t("ssh.prompt.hostKeyUnknown", { host: prompt.host, port: prompt.port })}</p>
            <dl className="ssh-fingerprint">
              <dt>{t("ssh.prompt.algorithm")}</dt>
              <dd>{prompt.algorithm}</dd>
              <dt>{t("ssh.prompt.fingerprint")}</dt>
              <dd>
                <code>{prompt.fingerprint}</code>
              </dd>
            </dl>
            <p className="ssh-hint">{t("ssh.prompt.hostKeyHint")}</p>
          </>
        )}
        {(prompt.type === "password" || prompt.type === "passphrase") && prompt.retry && (
          <p className="ssh-error" role="alert">
            {t("ssh.prompt.retry")}
          </p>
        )}
        {prompt.type === "keyboardInteractive" && (prompt.name || prompt.instructions) && (
          <p className="ssh-instructions">
            {[prompt.name, prompt.instructions].filter(Boolean).join("\n")}
          </p>
        )}
        {fields.map((f, i) => (
          <label key={i} className="ssh-field">
            <span>{f.text}</span>
            <input
              type={f.echo ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
            />
          </label>
        ))}
        {offer && (
          <label className="vault-check">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            {prompt.type === "passphrase" ? t("ssh.prompt.savePassphrase") : t("ssh.prompt.save")}
          </label>
        )}
        <div className="dialog-buttons">
          <button type="button" onClick={onCancel}>
            {t("ssh.cancel")}
          </button>
          {prompt.type === "hostKeyUnknown" ? (
            <button type="submit" className="primary safe">
              {t("ssh.prompt.trust")}
            </button>
          ) : (
            <button type="submit" className="primary safe">
              {t("ssh.prompt.submit")}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
