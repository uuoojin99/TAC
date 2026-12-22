import { Channel, invoke } from "@tauri-apps/api/core";
import type { PromptRequest } from "../ssh/api";

export type FtpSecurity = "none" | "explicit" | "implicit";

/** An FTP or FTPS server. The password never comes here: Rust asks for it. */
export interface FtpTarget {
  host: string;
  port: number;
  user: string;
  security: FtpSecurity;
  active: boolean;
}

export const FTP_DEFAULT_PORT: Record<FtpSecurity, number> = {
  none: 21,
  explicit: 21,
  implicit: 990,
};

export function ftpLabel(t: FtpTarget): string {
  const scheme = t.security === "none" ? "ftp" : "ftps";
  const port = t.port === FTP_DEFAULT_PORT[t.security] ? "" : `:${t.port}`;
  return `${scheme}://${t.user}@${t.host}${port}`;
}

export type EntryKind = "file" | "dir" | "link" | "other";

export interface Entry {
  name: string;
  path: string;
  kind: EntryKind;
  size: number;
  modified?: number;
  mode?: number;
  link: boolean;
}

export interface Capabilities {
  rename: boolean;
  chmod: boolean;
  mkdir: boolean;
  delete: boolean;
  resume: boolean;
}

export interface Opened {
  id: number;
  protocol: string;
  home: string;
  capabilities: Capabilities;
}

export interface Progress {
  done: number;
  total: number;
}

let nextTransfer = 0;
export const newTransferId = () => ++nextTransfer;

export const filesApi = {
  openSftp: (sessionId: number) => invoke<Opened>("files_open_sftp", { sessionId }),
  openFtp: (
    target: FtpTarget & { sessionId?: string },
    onPrompt: (request: PromptRequest) => void,
  ) =>
    invoke<Opened>("files_open_ftp", {
      sessionId: target.sessionId ?? null,
      target: {
        host: target.host,
        port: target.port,
        user: target.user,
        security: target.security,
        active: target.active,
      },
      onPrompt: new Channel<PromptRequest>(onPrompt),
    }),
  close: (id: number) => invoke<void>("files_close", { id }),
  list: (id: number, path: string) => invoke<Entry[]>("files_list", { id, path }),
  mkdir: (id: number, dir: string, name: string) => invoke<void>("files_mkdir", { id, dir, name }),
  rename: (id: number, path: string, name: string) =>
    invoke<string>("files_rename", { id, path, name }),
  chmod: (id: number, path: string, mode: number) =>
    invoke<void>("files_chmod", { id, path, mode }),
  remove: (id: number, path: string, isDir: boolean) =>
    invoke<number>("files_delete", { id, path, isDir }),
  download: (
    id: number,
    transferId: number,
    path: string,
    localDir: string,
    opts: { overwrite: boolean; resume: boolean },
    onProgress: (p: Progress) => void,
  ) =>
    invoke<string>("files_download", {
      id,
      transferId,
      path,
      localDir,
      overwrite: opts.overwrite,
      resume: opts.resume,
      onProgress: new Channel<Progress>(onProgress),
    }),
  upload: (
    id: number,
    transferId: number,
    local: string,
    dir: string,
    opts: { overwrite: boolean; resume: boolean },
    onProgress: (p: Progress) => void,
  ) =>
    invoke<string>("files_upload", {
      id,
      transferId,
      local,
      dir,
      overwrite: opts.overwrite,
      resume: opts.resume,
      onProgress: new Channel<Progress>(onProgress),
    }),
  cancel: (transferId: number) => invoke<void>("files_cancel", { transferId }),
};

export function parentPath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const i = trimmed.lastIndexOf("/");
  return i <= 0 ? "/" : trimmed.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function modeString(mode: number): string {
  let s = "";
  for (const shift of [6, 3, 0]) {
    const b = (mode >> shift) & 7;
    s += (b & 4 ? "r" : "-") + (b & 2 ? "w" : "-") + (b & 1 ? "x" : "-");
  }
  return s;
}

export type SortKey = "name" | "size" | "modified";

/** Folders first, then by the key; hidden (dot) files only when asked. */
export function sortEntries(
  entries: Entry[],
  key: SortKey,
  desc: boolean,
  showHidden: boolean,
): Entry[] {
  const list = showHidden ? entries.slice() : entries.filter((e) => !e.name.startsWith("."));
  const dir = (e: Entry) => (e.kind === "dir" ? 0 : 1);
  list.sort((a, b) => {
    if (dir(a) !== dir(b)) return dir(a) - dir(b);
    let c =
      key === "size"
        ? a.size - b.size
        : key === "modified"
          ? (a.modified ?? 0) - (b.modified ?? 0)
          : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    if (c === 0) c = a.name.localeCompare(b.name);
    return desc ? -c : c;
  });
  return list;
}
