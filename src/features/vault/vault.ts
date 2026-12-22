import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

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
  /** Opens (or creates) the store with no master password. */
  openAuto: () => call("vault_open_auto"),
  /** An older store made with a master password: typed once, then kept on this PC. */
  async unlockOnce(password: string): Promise<VaultStatus> {
    await invoke<VaultStatus>("vault_unlock", { password, remember: true });
    return vaultApi.openAuto();
  },
};

let started = false;
/** Opens the store when the app starts; nobody has to type anything. */
export function startVault(): void {
  if (started) return;
  started = true;
  void vaultApi
    .openAuto()
    .catch(() => vaultApi.refresh())
    .catch(() => {});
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
