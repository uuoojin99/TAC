import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { sshApi, type PromptRequest } from "../ssh/api";
import { SshPromptView } from "../ssh/SshPromptView";
import { describeError } from "../terminal/errors";
import { filesApi, ftpLabel, type FtpTarget } from "./api";
import { FileBrowser, type Conn } from "./FileBrowser";
import "./files.css";

interface Props {
  target: FtpTarget & { sessionId?: string };
  onFocus: () => void;
}

type Status =
  | { kind: "plainWarning" }
  | { kind: "connecting" }
  | { kind: "open"; conn: Conn }
  | { kind: "failed"; message: string };

/**
 * A pane for an FTP or FTPS server: a file browser instead of a terminal.
 * Plain FTP asks before every connection, like Telnet.
 */
export function FtpView({ target, onFocus }: Props) {
  const { t } = useTranslation();
  const plain = target.security === "none";
  const [status, setStatus] = useState<Status>(
    plain ? { kind: "plainWarning" } : { kind: "connecting" },
  );
  const [attempt, setAttempt] = useState(plain ? 0 : 1);
  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const pending = useRef<number | null>(null);
  const label = ftpLabel(target);

  useEffect(() => {
    if (attempt === 0) return;
    let disposed = false;
    let opened: number | null = null;
    filesApi
      .openFtp(target, (request) => {
        if (disposed) {
          void sshApi.cancel(request.id).catch(() => {});
          return;
        }
        pending.current = request.id;
        setPrompt(request);
      })
      .then((conn) => {
        if (disposed) {
          void filesApi.close(conn.id).catch(() => {});
          return;
        }
        opened = conn.id;
        setStatus({ kind: "open", conn });
      })
      .catch((e: unknown) => {
        if (disposed) return;
        setPrompt(null);
        setStatus({ kind: "failed", message: describeError(t, e) });
      });
    return () => {
      disposed = true;
      if (pending.current !== null) void sshApi.cancel(pending.current).catch(() => {});
      pending.current = null;
      if (opened !== null) void filesApi.close(opened).catch(() => {});
    };
    // A new attempt reconnects; the target of a pane does not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const answer = (accept: boolean | null, values: string[], remember = false) => {
    const id = pending.current;
    if (id === null) return;
    pending.current = null;
    setPrompt(null);
    const sent = accept === null ? sshApi.cancel(id) : sshApi.answer(id, accept, values, remember);
    void sent.catch(() => {});
  };

  const connect = () => {
    setStatus({ kind: "connecting" });
    setAttempt((n) => n + 1);
  };

  return (
    <div className="ftp-view" onPointerDown={onFocus}>
      {status.kind === "open" ? (
        <FileBrowser conn={status.conn} pane={null} title={label} full />
      ) : (
        <div className="terminal-overlay" role="status">
          {status.kind === "plainWarning" && (
            <div className="plain-warning" role="alertdialog" aria-label={t("files.ftpPlainTitle")}>
              <p>
                <strong>{t("files.ftpPlainTitle")}</strong>
              </p>
              <p>{t("files.ftpPlainMessage", { target: label })}</p>
              <div className="dialog-buttons">
                <button type="button" className="primary" autoFocus onClick={connect}>
                  {t("line.plainConnect")}
                </button>
              </div>
            </div>
          )}
          {status.kind === "connecting" && !prompt && (
            <p>{t("ssh.connecting", { target: label })}</p>
          )}
          {status.kind === "failed" && (
            <>
              <p>{status.message}</p>
              <button
                type="button"
                onClick={() => (plain ? setStatus({ kind: "plainWarning" }) : connect())}
              >
                {t("terminal.reconnect")}
              </button>
            </>
          )}
        </div>
      )}
      {prompt && (
        <SshPromptView
          key={prompt.id}
          prompt={prompt.prompt}
          canRemember={Boolean(target.sessionId)}
          onAnswer={(accept, values, remember) => answer(accept, values, remember)}
          onCancel={() => answer(null, [])}
        />
      )}
    </div>
  );
}
