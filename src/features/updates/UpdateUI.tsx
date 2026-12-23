import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDialogDrag } from "../../components/useDialogDrag";
import { ReleaseNotes } from "./ReleaseNotes";
import {
  checkForUpdate,
  fetchRelease,
  getPrefs,
  isAutoCheckDue,
  justUpdated,
  RELEASE_PAGE_PREFIX,
  setPrefs,
  useUpdatePrefs,
  type CheckResult,
  type Release,
} from "./updates";
import "./updates.css";

/** How often an open app looks again whether a daily check is due. */
const RECHECK_MS = 60 * 60 * 1000;

function openRelease(url: string) {
  // The opener scope allows only this prefix too; check here as well.
  if (url.startsWith(RELEASE_PAGE_PREFIX)) void openUrl(url).catch(() => {});
}

/** Downloads the installer in the browser, or opens the release page. */
function download(release: Release) {
  openRelease(release.download ?? release.url);
}

/** "What changed" in a release, with download buttons when it is newer. */
export function ReleaseDialog({
  release,
  newer,
  onClose,
}: {
  release: Release;
  newer: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const drag = useDialogDrag();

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

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="dialog release-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={drag.style}
      >
        <h2 id={titleId} {...drag.handle}>
          {t("updates.notesTitle", { version: release.version })}
        </h2>
        <div className="dialog-body">
          {release.notes.trim() ? (
            <ReleaseNotes text={release.notes} />
          ) : (
            <p>{t("updates.noNotes")}</p>
          )}
        </div>
        <div className="dialog-buttons">
          <button type="button" onClick={() => openRelease(release.url)}>
            {t("updates.open")}
          </button>
          {newer && (
            <button type="button" className="primary" onClick={() => download(release)}>
              {t("updates.download")}
            </button>
          )}
          <button type="button" onClick={onClose} autoFocus={!newer}>
            {t("updates.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Checks once a day (at startup, and again while the app stays open) unless
 * turned off, and shows a bar when a newer version exists. After an update
 * it says so once, with what changed.
 */
export function UpdateNotice() {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<{ release: Release; newer: boolean } | null>(null);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let current: string | null = null;
    const check = () => {
      const now = Date.now();
      if (!current || !isAutoCheckDue(getPrefs(), now)) return;
      setPrefs({ lastCheck: now });
      void checkForUpdate(current).then((result) => {
        if (cancelled || result.kind !== "available") return;
        if (getPrefs().dismissed === result.release.version) return;
        setNotice({ release: result.release, newer: true });
      });
    };
    void getVersion()
      .then((version) => {
        if (cancelled) return;
        current = version;
        const updated = justUpdated(getPrefs(), version);
        setPrefs({ lastRun: version });
        if (updated) {
          void fetchRelease(version).then((release) => {
            if (!cancelled && release) setNotice({ release, newer: false });
          });
        }
        check();
      })
      .catch(() => {});
    const timer = window.setInterval(check, RECHECK_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  if (!notice) return null;
  const { release, newer } = notice;
  return (
    <>
      <div className="update-notice" role="status">
        <span>
          {newer
            ? t("updates.available", { version: release.version })
            : t("updates.updated", { version: release.version })}
        </span>
        <button type="button" onClick={() => setReading(true)}>
          {t("updates.whatsNew")}
        </button>
        {newer && (
          <button type="button" className="primary" onClick={() => download(release)}>
            {t("updates.download")}
          </button>
        )}
        {newer && (
          <button
            type="button"
            onClick={() => {
              setPrefs({ dismissed: release.version });
              setNotice(null);
            }}
          >
            {t("updates.dismiss")}
          </button>
        )}
        <button
          type="button"
          className="update-close"
          aria-label={t("updates.close")}
          title={t("updates.close")}
          onClick={() => setNotice(null)}
        >
          ×
        </button>
      </div>
      {reading && (
        <ReleaseDialog release={release} newer={newer} onClose={() => setReading(false)} />
      )}
    </>
  );
}

/** Settings section: current version, automatic check switch, manual check. */
export function UpdateSettings() {
  const { t } = useTranslation();
  const prefs = useUpdatePrefs();
  const autoId = useId();
  const [version, setVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    void getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);

  const check = async () => {
    if (!version) return;
    setChecking(true);
    setResult(null);
    const r = await checkForUpdate(version);
    setPrefs({ lastCheck: Date.now() });
    setResult(r);
    setChecking(false);
  };

  return (
    <div className="update-settings">
      <p className="update-version">{t("updates.current", { version: version ?? "?" })}</p>
      <div className="field field-check">
        <input
          id={autoId}
          type="checkbox"
          checked={prefs.autoCheck}
          onChange={(e) => setPrefs({ autoCheck: e.target.checked })}
        />
        <label htmlFor={autoId}>{t("updates.autoCheck")}</label>
      </div>
      <div className="field">
        <button type="button" disabled={!version || checking} onClick={() => void check()}>
          {checking ? t("updates.checking") : t("updates.checkNow")}
        </button>
      </div>
      {result && (
        <p className="update-result" role="status">
          {result.kind === "available" ? (
            <>
              {t("updates.available", { version: result.release.version })}{" "}
              <button type="button" className="link-button" onClick={() => setReading(true)}>
                {t("updates.whatsNew")}
              </button>
              {reading && (
                <ReleaseDialog release={result.release} newer onClose={() => setReading(false)} />
              )}
            </>
          ) : result.kind === "upToDate" ? (
            t("updates.upToDate")
          ) : (
            t("updates.failed")
          )}
        </p>
      )}
    </div>
  );
}
