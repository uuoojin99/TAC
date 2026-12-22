import { Channel, invoke } from "@tauri-apps/api/core";
import { toBytes, type RawOutput, type SessionEvent } from "../terminal/api";

export type SshAuth =
  { kind: "password" } | { kind: "key"; path: string } | { kind: "keyboardInteractive" };

/** Connection details. Passwords and passphrases are asked for while connecting, never stored here. */
export interface SshTarget {
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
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
    target: SshTarget & { sessionId?: string },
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
      cols,
      rows,
      onData: new Channel<RawOutput>((m) => onData(toBytes(m))),
      onEvent: new Channel<SessionEvent>(onEvent),
      onPrompt: new Channel<PromptRequest>(onPrompt),
    });
  },

  /** `values` may hold secrets: the caller must not keep them afterwards. */
  answer: (promptId: number, accept: boolean, values: string[] = []) =>
    invoke<void>("ssh_prompt_answer", { promptId, accept, values }),
  cancel: (promptId: number) => invoke<void>("ssh_prompt_cancel", { promptId }),
};

export function targetLabel(t: SshTarget): string {
  return t.port === 22 ? `${t.user}@${t.host}` : `${t.user}@${t.host}:${t.port}`;
}
