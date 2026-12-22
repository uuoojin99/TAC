import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ShellInfo } from "../terminal/api";

export interface TabView {
  id: string;
  title: string;
  active: boolean;
}

interface Props {
  tabs: TabView[];
  shells: ShellInfo[];
  shellLabel: (s: ShellInfo) => string;
  /** Tab being renamed (opened by double-click or the rename shortcut). */
  renaming: string | null;
  onRenamingChange: (tabId: string | null) => void;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onRename: (tabId: string, title: string | null) => void;
  onDuplicate: (tabId: string) => void;
  onMove: (tabId: string, toIndex: number) => void;
  onNewTab: (shellId?: string) => void;
  onSshConnect: () => void;
}

type Menu =
  { kind: "tab"; tabId: string; x: number; y: number } | { kind: "shells"; x: number; y: number };

export function TabBar(props: Props) {
  const { t } = useTranslation();
  const { tabs, renaming, onRenamingChange } = props;
  const [menu, setMenu] = useState<Menu | null>(null);
  // Tabs are reordered with pointer events: the window takes files dropped
  // from Explorer, which turns off HTML drag and drop in the webview.
  const drag = useRef<{ id: string; x: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  const startDrag = (e: React.PointerEvent, tabId: string) => {
    if (e.button !== 0 || renaming === tabId) return;
    if ((e.target as HTMLElement).closest("button, input")) return;
    drag.current = { id: tabId, x: e.clientX, moved: false };
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (d && !d.moved && Math.abs(ev.clientX - d.x) > 5) {
        d.moved = true;
        setDragging(d.id);
      }
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const d = drag.current;
      drag.current = null;
      setDragging(null);
      if (!d?.moved) return;
      const over = document
        .elementFromPoint(ev.clientX, ev.clientY)
        ?.closest<HTMLElement>("[data-tab-index]");
      const to = over ? Number(over.dataset.tabIndex) : NaN;
      if (Number.isInteger(to)) props.onMove(d.id, to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className="tab-bar" role="tablist" aria-label={t("tabs.label")}>
      {tabs.map((tab, index) => (
        <div
          key={tab.id}
          role="tab"
          aria-selected={tab.active}
          className={`tab${tab.active ? " active" : ""}${dragging === tab.id ? " dragging" : ""}`}
          data-tab-index={index}
          onPointerDown={(e) => startDrag(e, tab.id)}
          onMouseDown={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              props.onClose(tab.id);
            }
          }}
          onClick={() => props.onSelect(tab.id)}
          onDoubleClick={() => onRenamingChange(tab.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ kind: "tab", tabId: tab.id, x: e.clientX, y: e.clientY });
          }}
          title={tab.title}
        >
          {renaming === tab.id ? (
            <RenameInput
              initial={tab.title}
              onDone={(title) => {
                if (title !== undefined) props.onRename(tab.id, title);
                onRenamingChange(null);
              }}
            />
          ) : (
            <span className="tab-title">{tab.title}</span>
          )}
          <button
            type="button"
            className="tab-close"
            aria-label={t("tabs.close")}
            onClick={(e) => {
              e.stopPropagation();
              props.onClose(tab.id);
            }}
          >
            ×
          </button>
        </div>
      ))}
      <div className="tab-new">
        <button
          type="button"
          aria-label={t("tabs.new")}
          title={t("tabs.new")}
          onClick={() => props.onNewTab()}
        >
          +
        </button>
        <button
          type="button"
          aria-label={t("tabs.newWithShell")}
          title={t("tabs.newWithShell")}
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ kind: "shells", x: r.left, y: r.bottom });
          }}
        >
          ▾
        </button>
      </div>
      {menu && (
        <PopupMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {menu.kind === "shells"
            ? [
                ...props.shells.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="menuitem"
                    onClick={() => props.onNewTab(s.id)}
                  >
                    {props.shellLabel(s)}
                  </button>
                )),
                <hr key="sep" className="menu-separator" />,
                <button key="ssh" type="button" role="menuitem" onClick={props.onSshConnect}>
                  {t("ssh.newConnection")}
                </button>,
              ]
            : [
                <button
                  key="rename"
                  type="button"
                  role="menuitem"
                  onClick={() => onRenamingChange(menu.tabId)}
                >
                  {t("tabs.rename")}
                </button>,
                <button
                  key="dup"
                  type="button"
                  role="menuitem"
                  onClick={() => props.onDuplicate(menu.tabId)}
                >
                  {t("tabs.duplicate")}
                </button>,
                <button
                  key="close"
                  type="button"
                  role="menuitem"
                  onClick={() => props.onClose(menu.tabId)}
                >
                  {t("tabs.close")}
                </button>,
              ]}
        </PopupMenu>
      )}
    </div>
  );
}

function RenameInput({
  initial,
  onDone,
}: {
  initial: string;
  /** `undefined` means cancelled; `null` (empty input) means "automatic name". */
  onDone: (title: string | null | undefined) => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (value: string | null | undefined) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  return (
    <input
      ref={ref}
      className="tab-rename"
      aria-label={t("tabs.renameLabel")}
      defaultValue={initial}
      maxLength={100}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value.trim() || null);
        else if (e.key === "Escape") finish(undefined);
      }}
      onBlur={(e) => finish(e.currentTarget.value.trim() || null)}
    />
  );
}

function PopupMenu({
  x,
  y,
  onClose,
  children,
}: {
  x: number;
  y: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      style={{ left: Math.min(x, window.innerWidth - 200), top: y }}
      onClick={onClose}
    >
      {children}
    </div>
  );
}
