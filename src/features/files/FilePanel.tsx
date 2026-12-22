import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "../terminal/errors";
import { filesApi } from "./api";
import { usePane, type PaneLink } from "./bridge";
import { FileBrowser, type Conn } from "./FileBrowser";
import "./files.css";

interface Props {
  /** The active pane; the panel shows files of its SSH connection. */
  paneId: string | null;
}

/** One file session per terminal session, shared when the panel is reopened. */
const connections = new Map<number, Promise<Conn>>();

function connect(sessionId: number): Promise<Conn> {
  let c = connections.get(sessionId);
  if (!c) {
    c = filesApi.openSftp(sessionId);
    connections.set(sessionId, c);
    c.catch(() => connections.delete(sessionId));
  }
  return c;
}

/** The side panel: files of the active SSH pane (SFTP, or SCP when the server has no SFTP). */
export function FilePanel({ paneId }: Props) {
  const { t } = useTranslation();
  const pane = usePane(paneId);
  if (!paneId || !pane || pane.kind !== "ssh") {
    return (
      <aside className="file-panel" aria-label={t("files.title")}>
        <p className="file-empty">{t("files.sshOnly")}</p>
      </aside>
    );
  }
  if (pane.sessionId === null) {
    return (
      <aside className="file-panel" aria-label={t("files.title")}>
        <p className="file-empty">{t("files.waiting")}</p>
      </aside>
    );
  }
  // A new terminal session (reconnect) starts a fresh browser.
  return <SshFiles key={pane.sessionId} pane={pane} sessionId={pane.sessionId} />;
}

function SshFiles({ pane, sessionId }: { pane: PaneLink; sessionId: number }) {
  const { t } = useTranslation();
  const [conn, setConn] = useState<Conn | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    connect(sessionId)
      .then((c) => !cancelled && setConn(c))
      .catch((e: unknown) => !cancelled && setError(describeError(t, e)));
    return () => {
      cancelled = true;
    };
  }, [sessionId, t]);

  if (!conn) {
    return (
      <aside className="file-panel" aria-label={t("files.title")}>
        {error ? (
          <p className="file-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="file-empty">{t("files.connecting")}</p>
        )}
      </aside>
    );
  }
  return <FileBrowser conn={conn} pane={pane} title={pane.label ?? ""} />;
}
