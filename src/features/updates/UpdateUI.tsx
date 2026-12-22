import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  checkForUpdate,
  getPrefs,
  isAutoCheckDue,
  RELEASE_PAGE_PREFIX,
  setPrefs,
  useUpdatePrefs,
  type CheckResult,
  type Release,
} from "./updates";
import "./updates.css";

function openRelease(url: string) {
  // The opener scope allows only this prefix too; check here as well.
  if (url.startsWith(RELEASE_PAGE_PREFIX)) void openUrl(url).catch(() => {});
}

/** Checks once a day at startup (unless turned off) and shows a bar when a newer version exists. */
export function UpdateNotice() {
  const { t } = useTranslation();
  const [release, setRelease] = useState<Release | null>(null);

  useEffect(() => {
    let cancelled = false;
    const now = Date.now();
    if (!isAutoCheckDue(getPrefs(), now)) return;
    setPrefs({ lastCheck: now });
    void getVersion()
      .then((current) => checkForUpdate(current))
      .then((result) => {
        if (cancelled || result.kind !== "available") return;
        if (getPrefs().dismissed === result.release.version) return;
        setRelease(result.release);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!release) return null;
  return (
    <div className="update-notice" role="status">
      <span>{t("updates.available", { version: release.version })}</span>
      <button type="button" onClick={() => openRelease(release.url)}>
        {t("updates.open")}
      </button>
      <button
        type="button"
        onClick={() => {
          setPrefs({ dismissed: release.version });
          setRelease(null);
        }}
      >
        {t("updates.dismiss")}
      </button>
    </div>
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
              <button
                type="button"
                className="link-button"
                onClick={() => openRelease(result.release.url)}
              >
                {t("updates.open")}
              </button>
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
