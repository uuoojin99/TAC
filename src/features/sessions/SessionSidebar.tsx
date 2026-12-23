import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import type { ShellInfo } from "../terminal/api";
import { describeError } from "../terminal/errors";
import type { SessionTarget } from "../workspace/model";
import { sessionsApi, useSessions, type SavedSession, type SavedTarget } from "./api";
import { fromRecent, searchSessions, targetText, toSessionTarget } from "./search";
import { PanelHead } from "../../components/PanelHead";
import { ImportIcon, PlusIcon, SearchIcon } from "../../components/icons";
import { SessionEditor, type EditorDraft } from "./SessionEditor";
import { allFolders, buildTree, type FolderNode, type SortOrder } from "./tree";
import "./sessions.css";

interface Props {
  shells: ShellInfo[];
  shellLabel: (s: ShellInfo) => string;
  onOpen: (target: SessionTarget) => void;
  /** Closes the panel. */
  onClose?: () => void;
}

const SORT_KEY = "tac.sessions.sort";
const COLLAPSED_KEY = "tac.sessions.collapsed";
const KIND_LETTER: Record<SavedTarget["kind"], string> = {
  ssh: "S",
  telnet: "T",
  serial: "C",
  ftp: "F",
  local: ">",
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered this time.
  }
}

interface Menu {
  x: number;
  y: number;
  session?: SavedSession;
  folder?: string;
}

export function SessionSidebar({ shells, shellLabel, onOpen, onClose }: Props) {
  const { t } = useTranslation();
  const { sessions } = useSessions();
  const [sort] = useState<SortOrder>(() => readJson(SORT_KEY, "name"));
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>(() => readJson(COLLAPSED_KEY, []));
  const [editing, setEditing] = useState<EditorDraft | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [deleting, setDeleting] = useState<SavedSession | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** `null` while the search box is closed. */
  const [query, setQuery] = useState<string | null>(null);

  useEffect(() => {
    void sessionsApi.refresh().catch((e: unknown) => setNotice(describeError(t, e)));
    // Load once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!importMenu) return;
    const close = () => setImportMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
    };
  }, [importMenu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const tree = useMemo(() => buildTree(sessions, sort), [sessions, sort]);
  const folders = useMemo(() => allFolders(sessions), [sessions]);
  const found = useMemo(
    () => (query?.trim() ? searchSessions(sessions, query) : null),
    [sessions, query],
  );

  const connect = (s: SavedSession) => onOpen(toSessionTarget(s));

  const toggleFolder = (path: string) => {
    const next = collapsed.includes(path)
      ? collapsed.filter((p) => p !== path)
      : [...collapsed, path];
    setCollapsed(next);
    writeJson(COLLAPSED_KEY, next);
  };

  const newSession = (folder = "", target?: SavedTarget) =>
    setEditing({
      name: "",
      folder,
      tags: [],
      target: target ?? { kind: "ssh", host: "", port: 22, user: "", auth: { kind: "password" } },
    });

  const runImport = async (source: "sshConfig" | "putty") => {
    try {
      const added = await sessionsApi.import(source);
      setNotice(t("sessions.imported", { count: added }));
    } catch (e) {
      setNotice(describeError(t, e));
    }
  };

  const openMenu = (e: React.MouseEvent, m: Omit<Menu, "x" | "y">) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, ...m });
  };

  const rowKeys = (e: ReactKeyboardEvent, s: SavedSession) => {
    if (e.key === "Enter") {
      e.preventDefault();
      connect(s);
    } else if (e.key === "F2" || (e.key === "Enter" && e.altKey)) {
      e.preventDefault();
      setEditing({ ...s });
    } else if (e.key === "Delete") {
      e.preventDefault();
      setDeleting(s);
    }
  };

  const sessionRow = (s: SavedSession, depth: number, showFolder = false) => (
    <li key={s.id}>
      <button
        type="button"
        className={`session-row${selected === s.id ? " selected" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => setSelected(s.id)}
        onDoubleClick={() => connect(s)}
        onKeyDown={(e) => rowKeys(e, s)}
        onContextMenu={(e) => {
          setSelected(s.id);
          openMenu(e, { session: s });
        }}
        title={targetText(s.target)}
      >
        <span className={`session-kind ${s.target.kind}`} aria-hidden="true">
          {KIND_LETTER[s.target.kind]}
        </span>
        <span className="session-name">{s.name}</span>
        {showFolder && s.folder && <span className="session-folder">{s.folder}</span>}
        {s.tags.slice(0, 2).map((tag) => (
          <span key={tag} className="session-tag">
            {tag}
          </span>
        ))}
      </button>
    </li>
  );

  const folderNode = (node: FolderNode, depth: number): React.ReactNode => (
    <li key={node.path}>
      {renamingFolder === node.path ? (
        <input
          className="folder-rename"
          autoFocus
          defaultValue={node.path}
          aria-label={t("sessions.renameFolder")}
          onBlur={() => setRenamingFolder(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setRenamingFolder(null);
            if (e.key === "Enter") {
              const to = e.currentTarget.value;
              setRenamingFolder(null);
              void sessionsApi
                .renameFolder(node.path, to)
                .catch((err: unknown) => setNotice(describeError(t, err)));
            }
          }}
        />
      ) : (
        <button
          type="button"
          className="folder-row"
          style={{ paddingLeft: 8 + depth * 14 }}
          aria-expanded={!collapsed.includes(node.path)}
          onClick={() => toggleFolder(node.path)}
          onContextMenu={(e) => openMenu(e, { folder: node.path })}
        >
          <span className="folder-caret" aria-hidden="true">
            {collapsed.includes(node.path) ? "▸" : "▾"}
          </span>
          {node.name}
        </button>
      )}
      {!collapsed.includes(node.path) && (
        <ul>
          {node.folders.map((f) => folderNode(f, depth + 1))}
          {node.sessions.map((s) => sessionRow(s, depth + 1))}
        </ul>
      )}
    </li>
  );

  return (
    <aside className="session-sidebar" aria-label={t("sessions.title")}>
      <PanelHead title={t("sessions.title")} onClose={onClose}>
        <button
          type="button"
          className={`panel-icon${query !== null ? " active" : ""}`}
          aria-label={t("sessions.search")}
          title={t("sessions.search")}
          aria-pressed={query !== null}
          onClick={() => setQuery(query === null ? "" : null)}
        >
          <SearchIcon />
        </button>
        <button
          type="button"
          className="panel-icon"
          aria-label={t("sessions.new")}
          title={t("sessions.new")}
          onClick={() => newSession()}
        >
          <PlusIcon />
        </button>
        <button
          type="button"
          className="panel-icon"
          aria-label={t("sessions.import")}
          title={t("sessions.import")}
          aria-haspopup="menu"
          aria-expanded={importMenu !== null}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setImportMenu(importMenu ? null : { x: box.left, y: box.bottom + 2 });
          }}
        >
          <ImportIcon />
        </button>
      </PanelHead>
      {notice && (
        <p className="sidebar-notice" role="status">
          {notice}{" "}
          <button type="button" className="link-button" onClick={() => setNotice(null)}>
            {t("sessions.dismiss")}
          </button>
        </p>
      )}

      {query !== null && (
        <div className="sidebar-search">
          <input
            type="search"
            autoFocus
            value={query}
            placeholder={t("sessions.searchPlaceholder")}
            aria-label={t("sessions.search")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setQuery(null);
              } else if (e.key === "Enter" && found?.[0]) {
                e.preventDefault();
                connect(found[0]);
              }
            }}
          />
          <button
            type="button"
            className="panel-icon"
            aria-label={t("sessions.searchClose")}
            title={t("sessions.searchClose")}
            onClick={() => setQuery(null)}
          >
            ×
          </button>
        </div>
      )}

      <div className="sidebar-scroll">
        <section>
          <h3 className="sidebar-heading">{t("sessions.saved")}</h3>
          {found ? (
            found.length === 0 ? (
              <p className="sidebar-empty">{t("sessions.noResults")}</p>
            ) : (
              <ul className="session-list">{found.map((s) => sessionRow(s, 0, true))}</ul>
            )
          ) : sessions.length === 0 ? (
            <div className="sidebar-empty">
              <p>{t("sessions.empty")}</p>
              <button type="button" onClick={() => newSession()}>
                {t("sessions.new")}
              </button>
            </div>
          ) : (
            <ul className="session-list">
              {tree.folders.map((f) => folderNode(f, 0))}
              {tree.sessions.map((s) => sessionRow(s, 0))}
            </ul>
          )}
        </section>
      </div>
      {importMenu && (
        <div
          className="context-menu"
          role="menu"
          style={{ left: importMenu.x, top: importMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setImportMenu(null);
              void runImport("sshConfig");
            }}
          >
            {t("sessions.importSshConfig")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setImportMenu(null);
              void runImport("putty");
            }}
          >
            {t("sessions.importPutty")}
          </button>
        </div>
      )}

      {menu && (
        <div
          className="context-menu session-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {menu.session && (
            <>
              <MenuItem
                label={t("sessions.connect")}
                onClick={() => connect(menu.session!)}
                close={setMenu}
              />
              <MenuItem
                label={t("sessions.edit")}
                onClick={() => setEditing({ ...menu.session! })}
                close={setMenu}
              />
              <MenuItem
                label={t("sessions.duplicate")}
                onClick={() =>
                  setEditing({
                    ...menu.session!,
                    id: undefined,
                    secret: undefined,
                    name: t("sessions.copyName", { name: menu.session!.name }),
                  })
                }
                close={setMenu}
              />
              <MenuItem
                label={t("sessions.delete")}
                onClick={() => setDeleting(menu.session!)}
                close={setMenu}
                danger
              />
            </>
          )}
          {menu.folder !== undefined && (
            <>
              <MenuItem
                label={t("sessions.newHere")}
                onClick={() => newSession(menu.folder)}
                close={setMenu}
              />
              <MenuItem
                label={t("sessions.renameFolder")}
                onClick={() => setRenamingFolder(menu.folder!)}
                close={setMenu}
              />
            </>
          )}
        </div>
      )}

      {editing && (
        <SessionEditor
          draft={editing}
          shells={shells}
          shellLabel={shellLabel}
          folders={folders}
          onClose={() => setEditing(null)}
          onConnect={connect}
          onConnectOnly={(target) => onOpen(fromRecent(target))}
          key={editing.id ?? "new"}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={t("sessions.deleteTitle")}
          message={t("sessions.deleteMessage", { name: deleting.name })}
          confirmLabel={t("sessions.delete")}
          cancelLabel={t("confirm.cancel")}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const s = deleting;
            setDeleting(null);
            void sessionsApi.remove(s.id).catch((e: unknown) => setNotice(describeError(t, e)));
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
