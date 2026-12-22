import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { describeError } from "../terminal/errors";
import {
  filesApi,
  formatSize,
  modeString,
  parentPath,
  sortEntries,
  type Capabilities,
  type Entry,
  type SortKey,
} from "./api";
import {
  OSC7_BASHRC,
  OSC7_SESSION,
  OSC7_ZSH,
  REPORT_CWD,
  shellQuote,
  type PaneLink,
} from "./bridge";
import { enqueue } from "./queue";
import { TransferList } from "./TransferList";
import "./files.css";

export interface Conn {
  id: number;
  protocol: string;
  home: string;
  capabilities: Capabilities;
}

type Dialog =
  | { kind: "mkdir" }
  | { kind: "rename"; entry: Entry }
  | { kind: "chmod"; entry: Entry }
  | { kind: "delete"; entry: Entry }
  | { kind: "follow" };

const HIDDEN_KEY = "tac.files.hidden";
const DOWNLOAD_DIR_KEY = "tac.files.downloadDir";

function readBool(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

interface Listing {
  key: string;
  dir: string;
  entries: Entry[];
  error: string | null;
}

interface Props {
  conn: Conn;
  /** The terminal pane to follow and type into; none for FTP. */
  pane: PaneLink | null;
  /** Shown at the top: protocol and server. */
  title: string;
  /** Fills a whole pane instead of the side panel. */
  full?: boolean;
}

/** Browses one file session: folders, file commands, transfers. */
export function FileBrowser({ conn, pane, title, full }: Props) {
  const { t, i18n } = useTranslation();
  const [nav, setNav] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [listing, setListing] = useState<Listing | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "name", desc: false });
  const [showHidden, setShowHidden] = useState(() => readBool(HIDDEN_KEY));
  const [follow, setFollow] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: Entry | null } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dropping, setDropping] = useState(false);
  const panelRef = useRef<HTMLElement>(null);

  // Follow the folder the shell reports, unless the user navigated away.
  const cwd = pane?.cwd ?? null;
  const path = follow && cwd ? cwd : (nav ?? conn.home);
  const key = `${path}#${tick}`;

  useEffect(() => {
    let cancelled = false;
    filesApi
      .list(conn.id, path)
      .then((entries) => !cancelled && setListing({ key, dir: path, entries, error: null }))
      .catch(
        (e: unknown) =>
          !cancelled && setListing({ key, dir: path, entries: [], error: describeError(t, e) }),
      );
    return () => {
      cancelled = true;
    };
  }, [conn, path, key, t]);

  const loading = listing?.key !== key;
  const entries = useMemo(
    () => (listing && listing.dir === path ? listing.entries : []),
    [listing, path],
  );
  const error = listing?.key === key ? listing.error : null;
  const refresh = () => setTick((n) => n + 1);

  const shown = useMemo(
    () => sortEntries(entries, sort.key, sort.desc, showHidden),
    [entries, sort, showHidden],
  );

  const go = (dir: string) => {
    setSelected(null);
    setDraft(null);
    setNav(dir);
    refresh();
  };

  const upload = (paths: string[]) => {
    const dir = path;
    for (const local of paths) {
      const name = local.split(/[\\/]/).pop() ?? local;
      enqueue({
        direction: "up",
        name,
        where: dir,
        canResume: conn.capabilities.resume,
        run: (id, opts, onProgress) => filesApi.upload(conn.id, id, local, dir, opts, onProgress),
        onDone: refresh,
      });
    }
  };

  const pickUpload = async () => {
    const picked = await open({ multiple: true, directory: false, title: t("files.upload") });
    if (!picked) return;
    upload(Array.isArray(picked) ? picked : [picked]);
  };

  const download = async (entry: Entry) => {
    let dir: string | null = null;
    try {
      dir = localStorage.getItem(DOWNLOAD_DIR_KEY);
    } catch {
      // Ask below.
    }
    const picked = await open({
      directory: true,
      multiple: false,
      title: t("files.downloadTo"),
      defaultPath: dir ?? undefined,
    });
    if (typeof picked !== "string") return;
    try {
      localStorage.setItem(DOWNLOAD_DIR_KEY, picked);
    } catch {
      // Not remembered this time.
    }
    enqueue({
      direction: "down",
      name: entry.name,
      where: picked,
      canResume: conn.capabilities.resume,
      run: (id, opts, onProgress) =>
        filesApi.download(conn.id, id, entry.path, picked, opts, onProgress),
    });
  };

  // Files dropped from Explorer onto the panel are uploaded.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    const inside = (x: number, y: number) => {
      const el = panelRef.current;
      // Panes of other tabs sit in the same place, hidden.
      if (!el || (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })))
        return false;
      const r = el.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      const cx = x / ratio;
      const cy = y / ratio;
      return Boolean(r && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom);
    };
    try {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          const p = event.payload;
          if (p.type === "over" || p.type === "enter")
            setDropping(inside(p.position.x, p.position.y));
          else if (p.type === "leave") setDropping(false);
          else if (p.type === "drop") {
            setDropping(false);
            if (inside(p.position.x, p.position.y) && p.paths.length) upload(p.paths);
          }
        })
        .then((fn) => {
          if (disposed) fn();
          else unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // Not running inside Tauri (tests).
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
    // `upload` reads the current folder; re-subscribe when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, path]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);

  const send = (text: string) => pane?.send?.(text);

  const date = (secs?: number) =>
    secs
      ? new Date(secs * 1000).toLocaleString(i18n.language, {
          dateStyle: "short",
          timeStyle: "short",
        })
      : "";

  const header = (key: SortKey, label: string) => (
    <th
      scope="col"
      aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
    >
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : false }))}
      >
        {label}
        {sort.key === key ? (sort.desc ? " ▾" : " ▴") : ""}
      </button>
    </th>
  );

  return (
    <aside
      className={`file-panel${full ? " full" : ""}${dropping ? " dropping" : ""}`}
      ref={panelRef}
      aria-label={t("files.title")}
    >
      <div className="file-title" title={title}>
        <span className="file-protocol">{conn.protocol.toUpperCase()}</span> {title}
      </div>
      <form
        className="file-path"
        onSubmit={(e) => {
          e.preventDefault();
          const typed = (draft ?? "").trim();
          if (typed) {
            setFollow(false);
            go(typed);
          }
        }}
      >
        <button
          type="button"
          title={t("files.up")}
          disabled={!path || path === "/"}
          onClick={() => {
            setFollow(false);
            if (path) go(parentPath(path));
          }}
        >
          ↑
        </button>
        <input
          value={draft ?? path ?? ""}
          onChange={(e) => setDraft(e.target.value)}
          aria-label={t("files.path")}
          spellCheck={false}
        />
        <button type="button" title={t("files.refresh")} onClick={() => path && go(path)}>
          ⟳
        </button>
      </form>
      {pane && (
        <div className="file-tools">
          <label className="vault-check" title={t("files.followHint")}>
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            {t("files.follow")}
          </label>
          <button type="button" className="link-button" onClick={() => send(REPORT_CWD)}>
            {t("files.syncFromTerminal")}
          </button>
          <button
            type="button"
            className="link-button"
            disabled={!path}
            onClick={() => path && send(` cd -- ${shellQuote(path)}\r`)}
          >
            {t("files.cdHere")}
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => setDialog({ kind: "follow" })}
          >
            {t("files.followSetup")}
          </button>
        </div>
      )}
      <div className="file-tools">
        <button type="button" onClick={() => void pickUpload()}>
          {t("files.upload")}
        </button>
        {conn.capabilities.mkdir && (
          <button type="button" onClick={() => setDialog({ kind: "mkdir" })}>
            {t("files.newFolder")}
          </button>
        )}
        <label className="vault-check">
          <input
            type="checkbox"
            checked={showHidden}
            onChange={(e) => {
              setShowHidden(e.target.checked);
              try {
                localStorage.setItem(HIDDEN_KEY, e.target.checked ? "1" : "0");
              } catch {
                // Not remembered this time.
              }
            }}
          />
          {t("files.showHidden")}
        </label>
      </div>
      {!pane || !follow || cwd ? null : <p className="file-hint">{t("files.noCwd")}</p>}
      {error && (
        <p className="file-error" role="alert">
          {error}
        </p>
      )}

      <div
        className="file-list"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, entry: null });
        }}
      >
        {
          <table>
            <thead>
              <tr>
                {header("name", t("files.name"))}
                {header("size", t("files.size"))}
                {header("modified", t("files.modified"))}
                <th scope="col">{t("files.mode")}</th>
              </tr>
            </thead>
            <tbody aria-busy={loading}>
              {shown.map((entry) => (
                <tr
                  key={entry.path}
                  className={selected === entry.path ? "selected" : undefined}
                  tabIndex={0}
                  onClick={() => setSelected(entry.path)}
                  onDoubleClick={() => {
                    if (entry.kind === "dir") {
                      setFollow(false);
                      go(entry.path);
                    } else void download(entry);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      if (entry.kind === "dir") {
                        setFollow(false);
                        go(entry.path);
                      } else void download(entry);
                    } else if (e.key === "Delete") setDialog({ kind: "delete", entry });
                    else if (e.key === "F2") setDialog({ kind: "rename", entry });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelected(entry.path);
                    setMenu({ x: e.clientX, y: e.clientY, entry });
                  }}
                >
                  <td className="file-name" title={entry.name}>
                    <span className={`file-icon ${entry.kind}`} aria-hidden="true" />
                    {entry.name}
                    {entry.link && <span className="file-link">→</span>}
                  </td>
                  <td className="file-size">
                    {entry.kind === "dir" ? "" : formatSize(entry.size)}
                  </td>
                  <td className="file-date">{date(entry.modified)}</td>
                  <td className="file-mode">
                    {entry.mode !== undefined ? modeString(entry.mode) : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        }
        {!loading && shown.length === 0 && !error && (
          <p className="file-empty">{t("files.emptyFolder")}</p>
        )}
      </div>

      <TransferList />

      {menu && (
        <div
          className="context-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {menu.entry && (
            <>
              {menu.entry.kind === "dir" ? (
                <MenuItem
                  label={t("files.open")}
                  onClick={() => {
                    setFollow(false);
                    go(menu.entry!.path);
                  }}
                  close={setMenu}
                />
              ) : (
                <MenuItem
                  label={t("files.download")}
                  onClick={() => void download(menu.entry!)}
                  close={setMenu}
                />
              )}
              {conn.capabilities.rename && (
                <MenuItem
                  label={t("files.rename")}
                  onClick={() => setDialog({ kind: "rename", entry: menu.entry! })}
                  close={setMenu}
                />
              )}
              {conn.capabilities.chmod && menu.entry.mode !== undefined && (
                <MenuItem
                  label={t("files.permissions")}
                  onClick={() => setDialog({ kind: "chmod", entry: menu.entry! })}
                  close={setMenu}
                />
              )}
              <MenuItem
                label={t("files.copyPath")}
                onClick={() => void navigator.clipboard.writeText(menu.entry!.path).catch(() => {})}
                close={setMenu}
              />
              {conn.capabilities.delete && (
                <MenuItem
                  label={t("files.delete")}
                  onClick={() => setDialog({ kind: "delete", entry: menu.entry! })}
                  close={setMenu}
                  danger
                />
              )}
            </>
          )}
          <MenuItem label={t("files.upload")} onClick={() => void pickUpload()} close={setMenu} />
          {conn.capabilities.mkdir && (
            <MenuItem
              label={t("files.newFolder")}
              onClick={() => setDialog({ kind: "mkdir" })}
              close={setMenu}
            />
          )}
          <MenuItem label={t("files.refresh")} onClick={() => path && go(path)} close={setMenu} />
        </div>
      )}

      {dialog && (
        <FileDialog
          dialog={dialog}
          onClose={() => setDialog(null)}
          send={send}
          run={async (task) => {
            try {
              await task(conn.id, path);
              setDialog(null);
              refresh();
              return null;
            } catch (e) {
              return describeError(t, e);
            }
          }}
        />
      )}
    </aside>
  );
}

function MenuItem({
  label,
  onClick,
  close,
  danger,
}: {
  label: string;
  onClick: () => void;
  close: (m: null) => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={danger ? "danger" : undefined}
      onClick={() => {
        close(null);
        onClick();
      }}
    >
      {label}
    </button>
  );
}

function FileDialog({
  dialog,
  onClose,
  run,
  send,
}: {
  dialog: Dialog;
  onClose: () => void;
  run: (task: (id: number, dir: string) => Promise<unknown>) => Promise<string | null>;
  send: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(() =>
    dialog.kind === "rename"
      ? dialog.entry.name
      : dialog.kind === "chmod"
        ? (dialog.entry.mode ?? 0o644).toString(8).padStart(3, "0")
        : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    let message: string | null = null;
    if (dialog.kind === "mkdir") {
      message = await run((id, dir) => filesApi.mkdir(id, dir, value.trim()));
    } else if (dialog.kind === "rename") {
      message = await run((id) => filesApi.rename(id, dialog.entry.path, value.trim()));
    } else if (dialog.kind === "chmod") {
      if (!/^[0-7]{3,4}$/.test(value)) message = t("files.badMode");
      else message = await run((id) => filesApi.chmod(id, dialog.entry.path, parseInt(value, 8)));
    } else if (dialog.kind === "delete") {
      message = await run((id) =>
        filesApi.remove(id, dialog.entry.path, dialog.entry.kind === "dir" && !dialog.entry.link),
      );
    }
    setBusy(false);
    if (message) setError(message);
  };

  const mode = /^[0-7]{3,4}$/.test(value) ? parseInt(value, 8) : null;
  const toggleBit = (bit: number) => {
    if (mode === null) return;
    setValue((mode ^ bit).toString(8).padStart(3, "0"));
  };

  const title =
    dialog.kind === "mkdir"
      ? t("files.newFolder")
      : dialog.kind === "rename"
        ? t("files.rename")
        : dialog.kind === "chmod"
          ? t("files.permissions")
          : dialog.kind === "delete"
            ? t("files.delete")
            : t("files.followSetup");

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        className="dialog file-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2>{title}</h2>
        {dialog.kind === "delete" && (
          <p>
            {dialog.entry.kind === "dir" && !dialog.entry.link
              ? t("files.deleteFolder", { name: dialog.entry.name })
              : t("files.deleteFile", { name: dialog.entry.name })}
          </p>
        )}
        {(dialog.kind === "mkdir" || dialog.kind === "rename") && (
          <input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={t("files.name")}
            spellCheck={false}
          />
        )}
        {dialog.kind === "chmod" && (
          <>
            <p className="file-hint">{dialog.entry.path}</p>
            <input
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-label={t("files.octal")}
              inputMode="numeric"
            />
            <table className="chmod-grid">
              <thead>
                <tr>
                  <th />
                  <th>r</th>
                  <th>w</th>
                  <th>x</th>
                </tr>
              </thead>
              <tbody>
                {(["owner", "group", "others"] as const).map((who, row) => (
                  <tr key={who}>
                    <th scope="row">{t(`files.who.${who}`)}</th>
                    {[4, 2, 1].map((b) => {
                      const bit = b << ((2 - row) * 3);
                      return (
                        <td key={b}>
                          <input
                            type="checkbox"
                            aria-label={`${t(`files.who.${who}`)} ${b === 4 ? "r" : b === 2 ? "w" : "x"}`}
                            disabled={mode === null}
                            checked={mode !== null && (mode & bit) !== 0}
                            onChange={() => toggleBit(bit)}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {dialog.kind === "follow" && (
          <div className="follow-setup">
            <p>{t("files.followIntro")}</p>
            <div className="dialog-buttons">
              <button
                type="button"
                onClick={() => {
                  send(OSC7_SESSION);
                  onClose();
                }}
              >
                {t("files.followNow")}
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  send(OSC7_BASHRC);
                  onClose();
                }}
              >
                {t("files.followAlways")}
              </button>
            </div>
            <p className="file-hint">{t("files.followZsh")}</p>
            <code className="follow-code">{OSC7_ZSH}</code>
          </div>
        )}
        {error && (
          <p className="file-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-buttons">
          <button type="button" onClick={onClose}>
            {dialog.kind === "follow" ? t("files.close") : t("ssh.cancel")}
          </button>
          {dialog.kind !== "follow" && (
            <button
              type="submit"
              className={dialog.kind === "delete" ? "primary" : "primary safe"}
              disabled={busy}
            >
              {dialog.kind === "delete" ? t("files.delete") : t("files.ok")}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
