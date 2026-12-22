import type { SavedSession } from "./api";

export interface FolderNode {
  name: string;
  /** Full path, `a/b`. Empty for the root. */
  path: string;
  folders: FolderNode[];
  sessions: SavedSession[];
}

export type SortOrder = "name" | "recent";

function compare(order: SortOrder) {
  return (a: SavedSession, b: SavedSession) =>
    order === "recent" && (a.lastUsed ?? 0) !== (b.lastUsed ?? 0)
      ? (b.lastUsed ?? 0) - (a.lastUsed ?? 0)
      : a.name.localeCompare(b.name);
}

/** Folders first (by name), then sessions in the chosen order. */
export function buildTree(sessions: SavedSession[], order: SortOrder = "name"): FolderNode {
  const root: FolderNode = { name: "", path: "", folders: [], sessions: [] };
  for (const s of sessions) {
    let node = root;
    for (const part of s.folder ? s.folder.split("/") : []) {
      const path = node.path ? `${node.path}/${part}` : part;
      let child = node.folders.find((f) => f.name === part);
      if (!child) {
        child = { name: part, path, folders: [], sessions: [] };
        node.folders.push(child);
      }
      node = child;
    }
    node.sessions.push(s);
  }
  const sort = (n: FolderNode) => {
    n.folders.sort((a, b) => a.name.localeCompare(b.name));
    n.sessions.sort(compare(order));
    n.folders.forEach(sort);
  };
  sort(root);
  return root;
}

export function allFolders(sessions: SavedSession[]): string[] {
  const set = new Set<string>();
  for (const s of sessions) {
    const parts = s.folder ? s.folder.split("/") : [];
    for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join("/"));
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export interface QuickTarget {
  user: string | null;
  host: string;
  port: number;
}

/**
 * Reads a quick-connect address: `host`, `user@host`, `user@host:port`,
 * `ssh://user@host:port`, `[v6]:port`. `null` when it does not look like one.
 */
export function parseQuick(input: string): QuickTarget | null {
  let s = input
    .trim()
    .replace(/^ssh:\/\//i, "")
    .replace(/\/$/, "");
  if (!s || /\s/.test(s)) return null;
  let user: string | null = null;
  const at = s.lastIndexOf("@");
  if (at >= 0) {
    user = s.slice(0, at) || null;
    s = s.slice(at + 1);
  }
  let host = s;
  let port = 22;
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
  if (v6) {
    host = v6[1]!;
    if (v6[2]) port = Number(v6[2]);
  } else if ((s.match(/:/g) ?? []).length === 1) {
    const [h, p] = s.split(":");
    if (!/^\d+$/.test(p!)) return null;
    host = h!;
    port = Number(p);
  }
  if (!host || !/^[A-Za-z0-9._:%-]+$/.test(host) || host.startsWith("-")) return null;
  if (port < 1 || port > 65535) return null;
  return { user, host, port };
}
