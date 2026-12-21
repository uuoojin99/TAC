import type { SshAuth } from "./api";

export type AuthKind = SshAuth["kind"];

export interface TargetProblem {
  field: "host" | "port" | "user" | "keyPath";
  message: "ssh.invalid.host" | "ssh.invalid.port" | "ssh.invalid.user" | "ssh.invalid.keyPath";
}

/** Checks matching the Rust side, so mistakes show before connecting. */
export function validateTarget(
  host: string,
  port: string,
  user: string,
  auth: AuthKind,
  keyPath: string,
): TargetProblem | null {
  const h = host.trim();
  if (!h || h.length > 253 || h.startsWith("-") || !/^[A-Za-z0-9._:%-]+$/.test(h)) {
    return { field: "host", message: "ssh.invalid.host" as const };
  }
  const p = Number(port);
  if (!/^\d+$/.test(port) || p < 1 || p > 65535)
    return { field: "port", message: "ssh.invalid.port" as const };
  if (!user || user.length > 128 || /[\s\p{Cc}]/u.test(user)) {
    return { field: "user", message: "ssh.invalid.user" as const };
  }
  if (auth === "key" && !/^([A-Za-z]:\\|\\\\)/.test(keyPath.trim())) {
    return { field: "keyPath", message: "ssh.invalid.keyPath" as const };
  }
  return null;
}
