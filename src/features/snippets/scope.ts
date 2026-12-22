import { telnetLabel } from "../line/api";
import { targetLabel } from "../ssh/api";
import type { SessionTarget } from "../workspace/model";

/** Where history entries of a target go: its saved session, or what it connects to. */
export function historyScope(target: Exclude<SessionTarget, { kind: "ftp" }>): string {
  if (target.kind !== "local" && target.sessionId) return target.sessionId;
  switch (target.kind) {
    case "local":
      return `local:${target.shellId}`;
    case "ssh":
      return `ssh:${targetLabel(target)}`;
    case "telnet":
      return `telnet:${telnetLabel(target)}`;
    case "serial":
      return `serial:${target.port}`;
  }
}
