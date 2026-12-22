import { useId, useState, type FormEvent } from "react";
import { useDialogDrag } from "../../components/useDialogDrag";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import type { SshAuth, SshTarget } from "./api";
import { validateTarget, type AuthKind } from "./validate";
import "./ssh.css";

interface Props {
  /** Values to start from, e.g. the last connection. */
  initial?: SshTarget;
  onConnect: (target: SshTarget) => void;
  onCancel: () => void;
}

export function SshConnectDialog({ initial, onConnect, onCancel }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? 22));
  const [user, setUser] = useState(initial?.user ?? "");
  const [auth, setAuth] = useState<AuthKind>(initial?.auth.kind ?? "password");
  const [keyPath, setKeyPath] = useState(initial?.auth.kind === "key" ? initial.auth.path : "");
  const [error, setError] = useState<ReturnType<typeof validateTarget>>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const problem = validateTarget(host, port, user, auth, keyPath);
    setError(problem);
    if (problem) return;
    const a: SshAuth =
      auth === "key" ? { kind: "key", path: keyPath.trim() } : ({ kind: auth } as SshAuth);
    onConnect({ host: host.trim(), port: Number(port), user, auth: a });
  };

  const browse = async () => {
    const picked = await open({ multiple: false, directory: false, title: t("ssh.keyFile") });
    if (typeof picked === "string") setKeyPath(picked);
  };

  const drag = useDialogDrag();
  const invalid = (field: string) => (error?.field === field ? true : undefined);

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <form
        className="dialog ssh-connect"
        style={drag.style}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      >
        <h2 id={`${id}-title`} {...drag.handle}>
          {t("ssh.connectTitle")}
        </h2>
        <div className="ssh-row">
          <label className="ssh-field grow">
            <span>{t("ssh.host")}</span>
            <input
              autoFocus
              value={host}
              onChange={(e) => setHost(e.target.value)}
              aria-invalid={invalid("host")}
              placeholder="example.com"
              spellCheck={false}
            />
          </label>
          <label className="ssh-field port">
            <span>{t("ssh.port")}</span>
            <input
              value={port}
              inputMode="numeric"
              onChange={(e) => setPort(e.target.value)}
              aria-invalid={invalid("port")}
            />
          </label>
        </div>
        <label className="ssh-field">
          <span>{t("ssh.user")}</span>
          <input
            value={user}
            onChange={(e) => setUser(e.target.value)}
            aria-invalid={invalid("user")}
            spellCheck={false}
          />
        </label>
        <fieldset className="ssh-auth">
          <legend>{t("ssh.auth")}</legend>
          {(["password", "key", "agent", "keyboardInteractive"] as const).map((k) => (
            <label key={k}>
              <input
                type="radio"
                name={`${id}-auth`}
                checked={auth === k}
                onChange={() => setAuth(k)}
              />
              {t(`ssh.authKinds.${k}`)}
            </label>
          ))}
        </fieldset>
        {auth === "key" && (
          <div className="ssh-row">
            <label className="ssh-field grow">
              <span>{t("ssh.keyFile")}</span>
              <input
                value={keyPath}
                onChange={(e) => setKeyPath(e.target.value)}
                aria-invalid={invalid("keyPath")}
                placeholder="C:\Users\...\.ssh\id_ed25519"
                spellCheck={false}
              />
            </label>
            <button type="button" className="ssh-browse" onClick={() => void browse()}>
              {t("ssh.browse")}
            </button>
          </div>
        )}
        <p className="ssh-hint">{t("ssh.secretHint")}</p>
        {error && (
          <p className="ssh-error" role="alert">
            {t(error.message)}
          </p>
        )}
        <div className="dialog-buttons">
          <button type="button" onClick={onCancel}>
            {t("ssh.cancel")}
          </button>
          <button type="submit" className="primary safe">
            {t("ssh.connect")}
          </button>
        </div>
      </form>
    </div>
  );
}
