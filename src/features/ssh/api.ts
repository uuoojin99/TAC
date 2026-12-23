import { Channel, invoke } from "@tauri-apps/api/core";
import { toBytes, type RawOutput, type SessionEvent } from "../terminal/api";

export type SshAuth =
  | { kind: "password" }
  | { kind: "key"; path: string }
  | { kind: "keyboardInteractive" }
  | { kind: "agent" };

export type ForwardKind = "local" | "remote" | "dynamic";

/** For local and dynamic, `bind` is on this PC; for remote, on the server. */
export interface ForwardSpec {
  kind: ForwardKind;
  bindHost: string;
  bindPort: number;
  host: string;
  port: number;
}

export interface ForwardInfo {
  id: number;
  spec: ForwardSpec;
  error: string | null;
}

export interface KeyInfo {
  name: string;
  path: string;
  algorithm: string;
  fingerprint: string;
  comment: string;
  publicKey: string;
}

/** Connection details. Passwords and passphrases are asked for while connecting, never stored here. */
export interface SshTarget {
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
  /** Saved SSH sessions to go through first, in order. */
  jumps?: string[];
  /** Forwards started with the connection. */
  forwards?: ForwardSpec[];
  /** Lets the server use this PC's SSH agent. */
  agentForward?: boolean;
}

export interface PromptField {
  text: string;
  echo: boolean;
}

export type SshPrompt =
  | { type: "hostKeyUnknown"; host: string; port: number; algorithm: string; fingerprint: string }
  | { type: "password"; user: string; host: string; retry: boolean }
  | { type: "passphrase"; path: string; retry: boolean }
  | { type: "keyboardInteractive"; name: string; instructions: string; fields: PromptField[] };

export interface PromptRequest {
  id: number;
  prompt: SshPrompt;
}

export const sshApi = {
  open(
    target: SshTarget & { sessionId?: string; encoding?: string },
    cols: number,
    rows: number,
    onData: (bytes: Uint8Array) => void,
    onEvent: (event: SessionEvent) => void,
    onPrompt: (request: PromptRequest) => void,
  ): Promise<number> {
    return invoke<number>("ssh_open", {
      sessionId: target.sessionId ?? null,
      host: target.host,
      port: target.port,
      user: target.user,
      auth: target.auth,
      options: {
        jumps: target.jumps ?? [],
        forwards: target.forwards ?? [],
        agentForward: target.agentForward ?? false,
      },
      cols,
      rows,
      encoding: target.encoding ?? null,
      onData: new Channel<RawOutput>((m) => onData(toBytes(m))),
      onEvent: new Channel<SessionEvent>(onEvent),
      onPrompt: new Channel<PromptRequest>(onPrompt),
    });
  },

  /** `values` may hold secrets: the caller must not keep them afterwards. */
  /** `remember` saves the typed secret for the saved session once it connects. */
  answer: (promptId: number, accept: boolean, values: string[] = [], remember = false) =>
    invoke<void>("ssh_prompt_answer", { promptId, accept, values, remember }),
  cancel: (promptId: number) => invoke<void>("ssh_prompt_cancel", { promptId }),
};

export const forwardsApi = {
  list: (session: number) => invoke<ForwardInfo[]>("ssh_forward_list", { session }),
  add: (session: number, spec: ForwardSpec) =>
    invoke<ForwardInfo>("ssh_forward_add", { session, spec }),
  remove: (session: number, id: number) => invoke<void>("ssh_forward_remove", { session, id }),
};

export const keysApi = {
  list: () => invoke<KeyInfo[]>("keys_list"),
  /** The passphrase is a secret: the caller clears its input right after. */
  generate: (name: string, kind: "ed25519" | "rsa", comment: string, passphrase: string | null) =>
    invoke<KeyInfo>("keys_generate", { name, kind, comment, passphrase }),
  install: (session: number, name: string) =>
    invoke<"added" | "present">("keys_install", { session, name }),
};

/** One line for a forward, like OpenSSH's -L/-R/-D. */
export function forwardLabel(f: ForwardSpec): string {
  const bind = `${f.bindHost}:${f.bindPort}`;
  if (f.kind === "dynamic") return `SOCKS ${bind}`;
  const arrow = f.kind === "local" ? "→" : "←";
  return f.kind === "local"
    ? `${bind} ${arrow} ${f.host}:${f.port}`
    : `${f.host}:${f.port} ${arrow} ${bind}`;
}

export function forwardProblem(f: ForwardSpec): "bindPort" | "destination" | "bindHost" | null {
  const hostOk = (h: string) =>
    /^[A-Za-z0-9._:-]+$/.test(h) && !h.startsWith("-") && h.length <= 253;
  const portOk = (p: number) => Number.isInteger(p) && p >= 1 && p <= 65535;
  if (!hostOk(f.bindHost)) return "bindHost";
  if (!portOk(f.bindPort)) return "bindPort";
  if (f.kind !== "dynamic" && (!hostOk(f.host) || !portOk(f.port))) return "destination";
  return null;
}

export function targetLabel(t: SshTarget): string {
  return t.port === 22 ? `${t.user}@${t.host}` : `${t.user}@${t.host}:${t.port}`;
}
