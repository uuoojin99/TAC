import { invoke } from "@tauri-apps/api/core";

const MAX_SETTINGS = 4000;

/** Non-secret settings (everything the app keeps in localStorage), for the report. */
export function settingsSummary(storage: Storage = localStorage): string {
  const parts: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith("tac.")) parts.push(`${key}=${storage.getItem(key) ?? ""}`);
  }
  return parts.sort().join("; ").slice(0, MAX_SETTINGS);
}

export const diagApi = {
  exportTo: (path: string) => invoke<void>("diag_export", { path, settings: settingsSummary() }),
  note: (level: "error" | "warn", message: string) =>
    invoke<void>("diag_note", { level, message: message.slice(0, 2000) }).catch(() => {}),
};

/** Sends unexpected errors in the view to the app log. */
export function watchViewErrors(target: Window = window) {
  target.addEventListener("error", (e) => {
    void diagApi.note("error", `${e.message} at ${e.filename}:${e.lineno}`);
  });
  target.addEventListener("unhandledrejection", (e) => {
    const reason: unknown = e.reason;
    const text =
      reason instanceof Error
        ? `${reason.name}: ${reason.message}`
        : typeof reason === "object" && reason && "code" in reason
          ? `app error ${String((reason as { code: unknown }).code)}`
          : String(reason);
    void diagApi.note("error", `unhandled: ${text}`);
  });
}
