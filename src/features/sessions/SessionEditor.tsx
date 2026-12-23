import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useDialogDrag } from "../../components/useDialogDrag";
import { BackgroundPicker } from "../terminal/BackgroundPicker";
import { FTP_DEFAULT_PORT, type FtpSecurity } from "../files/api";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import type { ShellInfo } from "../terminal/api";
import { describeError } from "../terminal/errors";
import type { ForwardSpec, SshAuth } from "../ssh/api";
import { JumpHosts, SavedForwards } from "../ssh/SshExtras";
import { validateTarget, type AuthKind } from "../ssh/validate";
import { UnlockDialog } from "../vault/VaultUI";
import { useVault } from "../vault/vault";
import { DEFAULT_SERIAL, serialProblem, type SerialSettings } from "../line/api";
import { SerialFields } from "../line/SerialFields";
import { sessionsApi, useSessions, type SavedSession, type SavedTarget } from "./api";
import { targetText } from "./search";
import { ENCODINGS } from "../terminal/encodings";
import "../ssh/ssh.css";

export interface EditorDraft {
  id?: string;
  name: string;
  folder: string;
  tags: string[];
  target: SavedTarget;
  secret?: SavedSession["secret"];
  noHistory?: boolean;
  color?: string;
  encoding?: string;
  logOutput?: boolean;
}

interface Props {
  draft: EditorDraft;
  shells: ShellInfo[];
  shellLabel: (s: ShellInfo) => string;
  folders: string[];
  onClose: () => void;
  /** Called with the saved session after "save and connect". */
  onConnect?: (session: SavedSession) => void;
  /** Connects without saving (only offered for a new session). */
  onConnectOnly?: (target: SavedTarget) => void;
}

export function SessionEditor({
  draft,
  shells,
  shellLabel,
  folders,
  onClose,
  onConnect,
  onConnectOnly,
}: Props) {
  const { t } = useTranslation();
  const id = useId();
  const vault = useVault();
  const ssh = draft.target.kind === "ssh" ? draft.target : null;
  const telnet = draft.target.kind === "telnet" ? draft.target : null;
  const ftp = draft.target.kind === "ftp" ? draft.target : null;
  const [kind, setKind] = useState<SavedTarget["kind"]>(draft.target.kind);
  const [name, setName] = useState(draft.name);
  const [folder, setFolder] = useState(draft.folder);
  const [tags, setTags] = useState(draft.tags.join(", "));
  const [host, setHost] = useState(ssh?.host ?? telnet?.host ?? ftp?.host ?? "");
  const [port, setPort] = useState(String(ssh?.port ?? telnet?.port ?? ftp?.port ?? 22));
  const [security, setSecurity] = useState<FtpSecurity>(ftp?.security ?? "explicit");
  const [activeMode, setActiveMode] = useState(ftp?.active ?? false);
  const [serial, setSerial] = useState<SerialSettings>(() =>
    draft.target.kind === "serial" ? { ...DEFAULT_SERIAL, ...draft.target } : DEFAULT_SERIAL,
  );
  const changeKind = (next: SavedTarget["kind"]) => {
    // Follow the protocol's usual port unless the user typed another one.
    const usual = ["22", "23", "21", "990"];
    if (usual.includes(port)) {
      if (next === "telnet") setPort("23");
      if (next === "ssh") setPort("22");
      if (next === "ftp") setPort(String(FTP_DEFAULT_PORT[security]));
    }
    setKind(next);
  };
  const [user, setUser] = useState(ssh?.user ?? ftp?.user ?? "");
  const changeSecurity = (next: FtpSecurity) => {
    if (port === String(FTP_DEFAULT_PORT[security])) setPort(String(FTP_DEFAULT_PORT[next]));
    setSecurity(next);
  };
  const [auth, setAuth] = useState<AuthKind>(ssh?.auth.kind ?? "password");
  const [keyPath, setKeyPath] = useState(ssh?.auth.kind === "key" ? ssh.auth.path : "");
  const [shellId, setShellId] = useState(
    draft.target.kind === "local" ? draft.target.shellId : (shells[0]?.id ?? ""),
  );
  const [savePw, setSavePw] = useState(draft.secret === "saved" || !draft.id);
  const [noHistory, setNoHistory] = useState(Boolean(draft.noHistory));
  const [color, setColor] = useState<string | null>(draft.color ?? null);
  const [encoding, setEncoding] = useState(draft.encoding ?? "utf-8");
  const [logOutput, setLogOutput] = useState(Boolean(draft.logOutput));
  const [jumps, setJumps] = useState<string[]>(ssh?.jumps ?? []);
  const [forwards, setForwards] = useState<ForwardSpec[]>(ssh?.forwards ?? []);
  const [agentForward, setAgentForward] = useState(ssh?.agentForward ?? false);
  const { sessions } = useSessions();
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const secretRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !unlocking) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, unlocking]);

  const submit = async (e: FormEvent, connect: boolean | "only") => {
    e.preventDefault();
    setError(null);
    setInvalid(null);
    let target: SavedTarget;
    if (kind === "ssh") {
      const problem = validateTarget(host, port, user, auth, keyPath);
      if (problem) {
        setInvalid(problem.field);
        setError(t(problem.message));
        return;
      }
      const a: SshAuth =
        auth === "key" ? { kind: "key", path: keyPath.trim() } : ({ kind: auth } as SshAuth);
      target = {
        kind: "ssh",
        host: host.trim(),
        port: Number(port),
        user,
        auth: a,
        ...(jumps.length ? { jumps } : {}),
        ...(forwards.length ? { forwards } : {}),
        ...(agentForward ? { agentForward } : {}),
      };
    } else if (kind === "telnet") {
      const problem = validateTarget(host, port, "user", "password", "");
      if (problem) {
        setInvalid(problem.field);
        setError(t(problem.message));
        return;
      }
      target = { kind: "telnet", host: host.trim(), port: Number(port) };
    } else if (kind === "ftp") {
      const problem = validateTarget(host, port, user, "password", "");
      if (problem) {
        setInvalid(problem.field);
        setError(t(problem.message));
        return;
      }
      target = {
        kind: "ftp",
        host: host.trim(),
        port: Number(port),
        user,
        security,
        active: activeMode,
      };
    } else if (kind === "serial") {
      const problem = serialProblem(serial);
      if (problem) {
        setError(t(problem));
        return;
      }
      target = { kind: "serial", ...serial };
    } else {
      target = { kind: "local", shellId };
    }
    if (connect === "only") {
      onClose();
      onConnectOnly?.(target);
      return;
    }
    const finalName = name.trim() || targetText(target);
    const secret = secretRef.current?.value ?? "";
    if (secretRef.current) secretRef.current.value = "";
    setBusy(true);
    try {
      const saved = await sessionsApi.save({
        id: draft.id,
        name: finalName,
        folder,
        tags: tags
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        target,
        noHistory: kind === "ftp" ? false : noHistory,
        color: kind === "ftp" ? undefined : (color ?? undefined),
        encoding: kind === "ftp" || kind === "local" || encoding === "utf-8" ? undefined : encoding,
        logOutput: kind !== "ftp" && logOutput,
      });
      if ((kind === "ssh" || kind === "ftp") && vault?.unlocked) {
        if (savePw && secret) await sessionsApi.setSecret(saved.id, secret);
        else if (!savePw && draft.secret === "saved") await sessionsApi.setSecret(saved.id, "");
      }
      onClose();
      if (connect) onConnect?.(saved);
    } catch (err) {
      setError(describeError(t, err));
    } finally {
      setBusy(false);
    }
  };

  const browse = async () => {
    const picked = await open({ multiple: false, directory: false, title: t("ssh.keyFile") });
    if (typeof picked === "string") setKeyPath(picked);
  };

  const bad = (field: string) => (invalid === field ? true : undefined);
  const drag = useDialogDrag();
  const secretLabel =
    kind === "ssh" && auth === "key" ? t("sessions.savePassphrase") : t("sessions.savePassword");

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        className="dialog ssh-connect session-editor"
        style={drag.style}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onSubmit={(e) => void submit(e, false)}
      >
        <h2 id={`${id}-title`} {...drag.handle}>
          {draft.id ? t("sessions.editTitle") : t("sessions.newTitle")}
        </h2>
        <div className="dialog-body">
          <div className="ssh-row">
            <label className="ssh-field grow">
              <span>{t("sessions.name")}</span>
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("sessions.namePlaceholder")}
              />
            </label>
            <label className="ssh-field">
              <span>{t("sessions.protocol")}</span>
              <select
                value={kind}
                onChange={(e) => changeKind(e.target.value as SavedTarget["kind"])}
              >
                <option value="ssh">SSH</option>
                <option value="telnet">Telnet</option>
                <option value="serial">{t("line.serial")}</option>
                <option value="ftp">FTP / FTPS</option>
                <option value="local">{t("sessions.localShell")}</option>
              </select>
            </label>
          </div>

          {kind === "telnet" && <p className="ssh-error">{t("line.plainNote")}</p>}
          {kind === "ftp" && (
            <label className="ssh-field">
              <span>{t("files.security")}</span>
              <select
                value={security}
                onChange={(e) => changeSecurity(e.target.value as FtpSecurity)}
              >
                <option value="explicit">{t("files.securityExplicit")}</option>
                <option value="implicit">{t("files.securityImplicit")}</option>
                <option value="none">{t("files.securityNone")}</option>
              </select>
            </label>
          )}
          {kind === "ftp" && security === "none" && (
            <p className="ssh-error">{t("files.ftpPlainNote")}</p>
          )}
          {kind === "serial" && <SerialFields value={serial} onChange={setSerial} />}
          {kind === "ssh" || kind === "telnet" || kind === "ftp" ? (
            <>
              <div className="ssh-row">
                <label className="ssh-field grow">
                  <span>{t("ssh.host")}</span>
                  <input
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    aria-invalid={bad("host")}
                    placeholder="example.com"
                    spellCheck={false}
                  />
                </label>
                <label className="ssh-field port">
                  <span>{t("ssh.port")}</span>
                  <input
                    value={port}
                    inputMode="numeric"
                    onChange={(e) => setPort(e.target.value)}
                    aria-invalid={bad("port")}
                  />
                </label>
              </div>
              {kind === "ftp" && (
                <label className="ssh-field">
                  <span>{t("ssh.user")}</span>
                  <input
                    value={user}
                    onChange={(e) => setUser(e.target.value)}
                    aria-invalid={bad("user")}
                    placeholder="anonymous"
                    spellCheck={false}
                  />
                </label>
              )}
              {kind === "ssh" && (
                <>
                  <label className="ssh-field">
                    <span>{t("ssh.user")}</span>
                    <input
                      value={user}
                      onChange={(e) => setUser(e.target.value)}
                      aria-invalid={bad("user")}
                      spellCheck={false}
                    />
                  </label>
                  <fieldset className="ssh-auth">
                    <legend>{t("ssh.auth")}</legend>
                    {(["password", "key", "agent", "keyboardInteractive"] as const).map((k) => (
                      <label key={k}>
                        <input
                          type="radio"
                          name={`${id}-auth`}
                          checked={auth === k}
                          onChange={() => setAuth(k)}
                        />
                        {t(`ssh.authKinds.${k}`)}
                      </label>
                    ))}
                  </fieldset>
                  {auth === "key" && (
                    <div className="ssh-row">
                      <label className="ssh-field grow">
                        <span>{t("ssh.keyFile")}</span>
                        <input
                          value={keyPath}
                          onChange={(e) => setKeyPath(e.target.value)}
                          aria-invalid={bad("keyPath")}
                          placeholder="C:\Users\...\.ssh\id_ed25519"
                          spellCheck={false}
                        />
                      </label>
                      <button type="button" className="ssh-browse" onClick={() => void browse()}>
                        {t("ssh.browse")}
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          ) : kind === "local" ? (
            <label className="ssh-field">
              <span>{t("sessions.shell")}</span>
              <select value={shellId} onChange={(e) => setShellId(e.target.value)}>
                {shells.map((s) => (
                  <option key={s.id} value={s.id}>
                    {shellLabel(s)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {((kind === "ssh" && auth !== "keyboardInteractive" && auth !== "agent") ||
            kind === "ftp") && (
            <div className="ssh-field session-secret">
              <label className="vault-check">
                <input
                  type="checkbox"
                  checked={savePw}
                  onChange={(e) => setSavePw(e.target.checked)}
                />
                {secretLabel}
              </label>
              {savePw &&
                (vault?.unlocked ? (
                  <input
                    ref={secretRef}
                    type="password"
                    autoComplete="off"
                    aria-label={secretLabel}
                    placeholder={
                      draft.secret === "saved"
                        ? t("sessions.secretSaved")
                        : t("sessions.secretPlaceholder")
                    }
                  />
                ) : (
                  <p className="ssh-hint">
                    {t("sessions.secretLocked")}{" "}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setUnlocking(true)}
                    >
                      {t("vault.unlock")}
                    </button>
                  </p>
                ))}
              {savePw && <p className="ssh-hint">{t("sessions.savePasswordHint")}</p>}
            </div>
          )}

          <details
            className="session-more"
            open={Boolean(
              draft.folder || draft.tags.length || ssh?.jumps?.length || ssh?.forwards?.length,
            )}
          >
            <summary>{t("sessions.more")}</summary>
            <label className="ssh-field">
              <span>{t("sessions.folder")}</span>
              <input
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                list={`${id}-folders`}
                placeholder={t("sessions.folderPlaceholder")}
              />
              <datalist id={`${id}-folders`}>
                {folders.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </label>
            <label className="ssh-field">
              <span>{t("sessions.tags")}</span>
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder={t("sessions.tagsPlaceholder")}
              />
            </label>
            {kind !== "ftp" && (
              <div className="session-color">
                <span>{t("terminalColor.session")}</span>
                <BackgroundPicker
                  value={color}
                  onChange={setColor}
                  noneLabel={t("terminalColor.useDefault")}
                />
              </div>
            )}
            {(kind === "ssh" || kind === "telnet" || kind === "serial") && (
              <label className="ssh-field">
                <span>{t("encoding.label")}</span>
                <select value={encoding} onChange={(e) => setEncoding(e.target.value)}>
                  {ENCODINGS.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {kind !== "ftp" && (
              <label className="vault-check">
                <input
                  type="checkbox"
                  checked={noHistory}
                  onChange={(e) => setNoHistory(e.target.checked)}
                />
                {t("history.noHistory")}
              </label>
            )}
            {kind !== "ftp" && (
              <label className="vault-check">
                <input
                  type="checkbox"
                  checked={logOutput}
                  onChange={(e) => setLogOutput(e.target.checked)}
                />
                {t("sessionLog.auto")}
              </label>
            )}
            {kind === "ssh" && (
              <>
                <JumpHosts value={jumps} onChange={setJumps} sessions={sessions} ownId={draft.id} />
                <SavedForwards value={forwards} onChange={setForwards} />
                <label className="vault-check">
                  <input
                    type="checkbox"
                    checked={agentForward}
                    onChange={(e) => setAgentForward(e.target.checked)}
                  />
                  {t("agent.forward")}
                </label>
                {agentForward && <p className="ssh-error">{t("agent.forwardWarning")}</p>}
              </>
            )}
            {kind === "ftp" && (
              <label className="vault-check">
                <input
                  type="checkbox"
                  checked={activeMode}
                  onChange={(e) => setActiveMode(e.target.checked)}
                />
                {t("files.activeMode")}
              </label>
            )}
          </details>
        </div>
        {error && (
          <p className="ssh-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-buttons">
          <button type="button" onClick={onClose}>
            {t("ssh.cancel")}
          </button>
          {onConnectOnly && !draft.id && (
            <button type="button" disabled={busy} onClick={(e) => void submit(e, "only")}>
              {t("sessions.connectOnly")}
            </button>
          )}
          <button type="submit" disabled={busy}>
            {t("sessions.save")}
          </button>
          {onConnect && (
            <button
              type="button"
              className="primary safe"
              disabled={busy}
              onClick={(e) => void submit(e, true)}
            >
              {t("sessions.saveAndConnect")}
            </button>
          )}
        </div>
      </form>
      {unlocking && <UnlockDialog onClose={() => setUnlocking(false)} />}
    </div>
  );
}
