import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * The encrypted store's state. Passwords typed here go to Rust once and are
 * not kept: callers read them from uncontrolled inputs and clear the inputs.
 */
export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
  remembered: boolean;
  autoLockMinutes: number;
}

export const MIN_PASSWORD_CHARS = 8;
export const AUTO_LOCK_CHOICES = [0, 5, 15, 30, 60, 240] as const;

let status: VaultStatus | null = null;
const listeners = new Set<() => void>();

function set(next: VaultStatus) {
  status = next;
  listeners.forEach((l) => l());
}

async function call(cmd: string, args?: Record<string, unknown>): Promise<VaultStatus> {
  const next = await invoke<VaultStatus>(cmd, args);
  set(next);
  return next;
}

export const vaultApi = {
  refresh: () => call("vault_status"),
  create: (password: string, remember: boolean) => call("vault_create", { password, remember }),
  unlock: (password: string, remember: boolean) => call("vault_unlock", { password, remember }),
  lock: () => call("vault_lock"),
  forget: () => call("vault_forget"),
  changePassword: (old: string, next: string) => call("vault_change_password", { old, new: next }),
  setAutoLock: (minutes: number) => call("vault_set_auto_lock", { minutes }),
  async unlockRemembered(): Promise<boolean> {
    const ok = await invoke<boolean>("vault_unlock_remembered");
    await vaultApi.refresh();
    return ok;
  },
};

let started = false;
/** Loads the state once, tries the key remembered on this PC, and follows auto-lock. */
export function startVault(): void {
  if (started) return;
  started = true;
  void vaultApi
    .unlockRemembered()
    .catch(() => vaultApi.refresh())
    .catch(() => {});
  void listen("vault-locked", () => {
    void vaultApi.refresh().catch(() => {});
  }).catch(() => {});
}

export function useVault(): VaultStatus | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
  );
}

/** For tests. */
export function setVaultStatusForTest(next: VaultStatus | null) {
  status = next;
  listeners.forEach((l) => l());
}
