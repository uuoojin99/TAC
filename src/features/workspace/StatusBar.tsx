import { useTranslation } from "react-i18next";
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
          {pane?.cols && pane.rows ? <span>{`${pane.cols} × ${pane.rows}`}</span> : null}
          <span>UTF-8</span>
        </span>
      )}
    </footer>
  );
}
