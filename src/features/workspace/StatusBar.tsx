import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ENCODINGS, encodingLabel, setPaneEncoding } from "../terminal/encodings";
import { openLogFolder } from "../terminal/sessionLog";
import { usePane } from "../files/bridge";
import { serialLabel, telnetLabel } from "../line/api";
import { targetLabel } from "../ssh/api";
import type { SessionTarget } from "./model";

interface Props {
  paneId: string | null;
  target: SessionTarget | null;
  /** Shell name for a local target. */
  shellName: (shellId: string) => string;
}

/** What the active pane is connected to, its size and encoding. */
export function StatusBar({ paneId, target, shellName }: Props) {
  const { t } = useTranslation();
  const pane = usePane(paneId);
  const state = pane?.state;
  const [picking, setPicking] = useState<{ x: number; y: number } | null>(null);
  const canPick = target?.kind === "ssh" || target?.kind === "telnet" || target?.kind === "serial";

  useEffect(() => {
    if (!picking) return;
    const close = () => setPicking(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
    };
  }, [picking]);

  let kind = "";
  let detail = "";
  if (target?.kind === "local") {
    kind = t("status.kinds.local");
    detail = shellName(target.shellId);
  } else if (target?.kind === "ssh") {
    kind = "SSH";
    detail = targetLabel(target) + (target.port === 22 ? ":22" : "");
  } else if (target?.kind === "telnet") {
    kind = "Telnet";
    detail = telnetLabel(target).replace(/^telnet /, "");
  } else if (target?.kind === "serial") {
    kind = t("status.kinds.serial");
    detail = serialLabel(target);
  } else if (target?.kind === "ftp") {
    kind = target.security === "none" ? "FTP" : "FTPS";
    detail = `${target.user}@${target.host}:${target.port}`;
  }

  return (
    <footer className="status-bar" role="status" aria-live="off">
      <span className="status-left">
        {target ? (
          <>
            {state && <span className={`tab-light ${state}`} aria-hidden="true" />}
            <span>{state ? t(`tabs.state.${state}`) : kind}</span>
            {state && <span className="status-kind">{kind}</span>}
            {target.name && <span className="status-name">{target.name}</span>}
            <span className="status-detail">{detail}</span>
          </>
        ) : (
          <span>{t("status.idle")}</span>
        )}
      </span>
      {target && target.kind !== "ftp" && (
        <span className="status-right">
          {pane?.logging && state === "connected" && (
            <button
              type="button"
              className="status-button status-logging"
              title={t("sessionLog.openFolder", { path: pane.logging })}
              onClick={() => void openLogFolder().catch(() => {})}
            >
              {t("sessionLog.on")}
            </button>
          )}
          {pane?.cols && pane.rows ? <span>{`${pane.cols} × ${pane.rows}`}</span> : null}
          {canPick && paneId ? (
            <button
              type="button"
              className="status-button"
              title={t("encoding.change")}
              aria-haspopup="menu"
              aria-expanded={picking !== null}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setPicking(picking ? null : { x: box.right, y: box.top });
              }}
            >
              {encodingLabel(pane?.encoding)}
            </button>
          ) : (
            <span>UTF-8</span>
          )}
        </span>
      )}
      {picking && paneId && (
        <div
          className="context-menu"
          role="menu"
          aria-label={t("encoding.change")}
          style={{
            right: window.innerWidth - picking.x,
            bottom: window.innerHeight - picking.y + 2,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {ENCODINGS.map((e) => (
            <button
              key={e.id}
              type="button"
              role="menuitemradio"
              aria-checked={(pane?.encoding ?? "utf-8") === e.id}
              onClick={() => {
                setPicking(null);
                void setPaneEncoding(paneId, e.id).catch(() => {});
              }}
            >
              <span>{e.label}</span>
              {(pane?.encoding ?? "utf-8") === e.id && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </footer>
  );
}
