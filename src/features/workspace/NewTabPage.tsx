import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ShellInfo } from "../terminal/api";
import type { SshTarget } from "../ssh/api";
import { DEFAULT_SERIAL } from "../line/api";
import { useSessions, type SavedTarget } from "../sessions/api";
import {
  fromRecent,
  quickTarget,
  searchSessions,
  targetText,
  toSessionTarget,
} from "../sessions/search";
import { SessionEditor, type EditorDraft } from "../sessions/SessionEditor";
import { allFolders } from "../sessions/tree";
import type { SessionTarget } from "./model";

interface Props {
  shells: ShellInfo[];
  shellLabel: (s: ShellInfo) => string;
  defaultShellId: string;
  /** The pane has focus: the address field takes the keyboard. */
  active: boolean;
  onPick: (target: SessionTarget) => void;
  onSshDialog: (initial?: SshTarget) => void;
  onFocus: () => void;
}

type NewKind = "ssh" | "telnet" | "serial" | "ftp";

const NEW_TARGETS: Record<NewKind, SavedTarget> = {
  ssh: { kind: "ssh", host: "", port: 22, user: "", auth: { kind: "password" } },
  telnet: { kind: "telnet", host: "", port: 23 },
  serial: { kind: "serial", ...DEFAULT_SERIAL },
  ftp: { kind: "ftp", host: "", port: 21, user: "", security: "explicit", active: false },
};

const RECENT_SHOWN = 6;
const SAVED_SHOWN = 12;

/**
 * What a new tab or a new split shows first: local shells, a quick-connect
 * field, recent connections and saved sessions, so any of them can go here.
 */
export function NewTabPage({
  shells,
  shellLabel,
  defaultShellId,
  active,
  onPick,
  onSshDialog,
  onFocus,
}: Props) {
  const { t } = useTranslation();
  const { sessions, recent } = useSessions();
  const [query, setQuery] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [editing, setEditing] = useState<EditorDraft | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (active && !editing) input.current?.focus();
  }, [active, editing]);

  const ordered = useMemo(() => {
    const shown = query.trim()
      ? searchSessions(sessions, query)
      : [...sessions].sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
    return shown.slice(0, SAVED_SHOWN);
  }, [sessions, query]);
  const folders = useMemo(() => allFolders(sessions), [sessions]);

  const defaultShell = shells.find((s) => s.id === defaultShellId);
  const otherShells = shells.filter((s) => s.id !== defaultShellId);

  const submit = () => {
    const text = query.trim();
    if (!text) {
      onPick({ kind: "local", shellId: defaultShellId });
      return;
    }
    const picked = quickTarget(text);
    if (picked) {
      if ("open" in picked) onPick(picked.open);
      else onSshDialog(picked.dialog);
      return;
    }
    // Not an address: open the best matching saved session, if any.
    if (ordered[0]) onPick(toSessionTarget(ordered[0]));
    else setInvalid(true);
  };

  return (
    <div className="new-tab" onPointerDown={onFocus}>
      <div className="new-tab-inner">
        <h2>{t("newTab.title")}</h2>
        <form
          className="new-tab-quick"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setInvalid(false);
            }}
            placeholder={t("newTab.placeholder")}
            aria-label={t("newTab.quick")}
            aria-invalid={invalid || undefined}
            spellCheck={false}
            autoComplete="off"
          />
          <button type="submit" className="primary">
            {query.trim() ? t("newTab.connect") : t("newTab.openDefault")}
          </button>
        </form>
        <p className={invalid ? "new-tab-hint error" : "new-tab-hint"}>
          {invalid ? t("sessions.quickInvalid") : t("newTab.hint")}
        </p>

        <section aria-labelledby="new-tab-local">
          <h3 id="new-tab-local">{t("newTab.local")}</h3>
          <div className="new-tab-cards">
            {defaultShell && (
              <button
                type="button"
                className="new-tab-card"
                title={shellLabel(defaultShell)}
                onClick={() => onPick({ kind: "local", shellId: defaultShell.id })}
              >
                <span className="card-icon" aria-hidden="true">
                  &gt;_
                </span>
                <span className="card-text">
                  <span className="card-name">{shellLabel(defaultShell)}</span>
                  <span className="card-note">{t("newTab.default")}</span>
                </span>
              </button>
            )}
            {otherShells.map((s) => (
              <button
                key={s.id}
                type="button"
                className="new-tab-card"
                title={shellLabel(s)}
                onClick={() => onPick({ kind: "local", shellId: s.id })}
              >
                <span className="card-icon" aria-hidden="true">
                  &gt;_
                </span>
                <span className="card-name">{shellLabel(s)}</span>
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="new-tab-remote">
          <h3 id="new-tab-remote">{t("newTab.remote")}</h3>
          <div className="new-tab-cards">
            <button type="button" className="new-tab-card" onClick={() => onSshDialog()}>
              <span className="card-icon" aria-hidden="true">
                S
              </span>
              <span className="card-name">SSH</span>
            </button>
            {(["telnet", "serial", "ftp"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className="new-tab-card"
                onClick={() =>
                  setEditing({ name: "", folder: "", tags: [], target: NEW_TARGETS[kind] })
                }
              >
                <span className="card-icon" aria-hidden="true">
                  {kind === "telnet" ? "T" : kind === "serial" ? "C" : "F"}
                </span>
                <span className="card-name">{t(`newTab.kinds.${kind}`)}</span>
              </button>
            ))}
            <button
              type="button"
              className="new-tab-card"
              onClick={() =>
                setEditing({ name: "", folder: "", tags: [], target: NEW_TARGETS.ssh })
              }
            >
              <span className="card-icon" aria-hidden="true">
                +
              </span>
              <span className="card-name">{t("sessions.new")}</span>
            </button>
          </div>
        </section>

        {recent.length > 0 && !query.trim() && (
          <section aria-labelledby="new-tab-recent">
            <h3 id="new-tab-recent">{t("sessions.recent")}</h3>
            <ul className="new-tab-list">
              {recent.slice(0, RECENT_SHOWN).map((r) => (
                <li key={`${r.at}-${targetText(r.target)}`}>
                  <button type="button" onClick={() => onPick(fromRecent(r.target))}>
                    <span className="kind">{r.target.kind.toUpperCase()}</span>
                    <span className="name">{targetText(r.target)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="new-tab-saved">
          <h3 id="new-tab-saved">{t("sessions.saved")}</h3>
          {ordered.length === 0 ? (
            <p className="new-tab-hint">
              {query.trim() ? t("sessions.noResults") : t("newTab.noSaved")}
            </p>
          ) : (
            <ul className="new-tab-list">
              {ordered.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => onPick(toSessionTarget(s))}>
                    <span className="kind">{s.target.kind.toUpperCase()}</span>
                    <span className="name">{s.name}</span>
                    <span className="detail">
                      {s.folder ? `${s.folder} · ` : ""}
                      {targetText(s.target)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {editing && (
        <SessionEditor
          draft={editing}
          shells={shells}
          shellLabel={shellLabel}
          folders={folders}
          onClose={() => setEditing(null)}
          onConnect={(s) => onPick(toSessionTarget(s))}
          onConnectOnly={(target) => onPick(fromRecent(target))}
        />
      )}
    </div>
  );
}
