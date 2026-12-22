import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError, errorHint } from "../terminal/errors";
import { forwardLabel, forwardsApi, type ForwardInfo } from "./api";
import { FORWARD_KIND_LABEL } from "./labels";
import { ForwardForm } from "./SshExtras";

interface Props {
  /** The terminal session (null when it is not connected). */
  session: number | null;
  title: string;
  onClose: () => void;
}

/** The forwards running on one SSH connection; add or stop them. */
export function ForwardsDialog({ session, title, onClose }: Props) {
  const { t } = useTranslation();
  const titleId = useId();
  const [list, setList] = useState<ForwardInfo[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    if (session === null) return;
    forwardsApi
      .list(session)
      .then(setList)
      .catch((e: unknown) => setError(describeError(t, e)));
  }, [session, t]);

  useEffect(() => {
    refresh();
  }, [refresh]);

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
      <div className="dialog wide" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{t("forwards.title", { name: title })}</h2>
        {session === null ? (
          <p>{t("forwards.notConnected")}</p>
        ) : (
          <>
            {list.length === 0 ? (
              <p>{t("forwards.empty")}</p>
            ) : (
              <ul className="forward-list">
                {list.map((f) => (
                  <li key={f.id} className={f.error ? "failed" : undefined}>
                    <span>
                      {t(FORWARD_KIND_LABEL[f.spec.kind])} · {forwardLabel(f.spec)}
                      {f.error && (
                        <em role="alert">
                          {" "}
                          {t("forwards.failed", { reason: f.error })}
                          {errorHint(f.error) && ` ${t(`errorHints.${errorHint(f.error)!}`)}`}
                        </em>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void forwardsApi
                          .remove(session, f.id)
                          .then(refresh)
                          .catch((e: unknown) => setError(describeError(t, e)))
                      }
                    >
                      {t("forwards.stop")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <ForwardForm
              onAdd={(spec) => {
                setError(null);
                void forwardsApi
                  .add(session, spec)
                  .then(refresh)
                  .catch((e: unknown) => setError(describeError(t, e)));
              }}
            />
          </>
        )}
        {error && (
          <p className="ssh-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-buttons">
          <button type="button" onClick={onClose}>
            {t("snippets.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
