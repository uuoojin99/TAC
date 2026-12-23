import { useSyncExternalStore } from "react";

/**
 * "Is there a newer version?" Asks the public GitHub Releases API. Nothing is
 * downloaded or installed: the app only says so and opens the release page.
 */
export const REPO = "uuoojin99/TAC";
export const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
/** One release by its tag, for "what changed" after updating. */
export const releaseByTagApi = (version: string) =>
  `https://api.github.com/repos/${REPO}/releases/tags/v${encodeURIComponent(version)}`;
/** Installer downloads must come from here (inside the opener scope). */
export const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
/** Longest release notes kept. */
const MAX_NOTES = 20_000;
/** Only pages under this prefix may be opened. Matches the opener scope in capabilities. */
export const RELEASE_PAGE_PREFIX = `https://github.com/${REPO}/releases/`;
/** Automatic checks run at most this often. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface Release {
  version: string;
  url: string;
  prerelease: boolean;
  /** Release notes (Markdown) as written on GitHub. */
  notes: string;
  /** The Windows installer (`*-setup.exe`), when the release has one. */
  download: string | null;
}

type Semver = [number, number, number, string | null];

export function parseVersion(v: string): Semver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? null] : null;
}

/** Positive when `a` is newer. A pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
  if (x[3] === y[3]) return 0;
  if (x[3] === null) return 1;
  if (y[3] === null) return -1;
  return x[3] < y[3] ? -1 : 1;
}

interface ApiRelease {
  tag_name?: unknown;
  html_url?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  body?: unknown;
  assets?: unknown;
}

function installerOf(assets: unknown): string | null {
  if (!Array.isArray(assets)) return null;
  for (const a of assets as { name?: unknown; browser_download_url?: unknown }[]) {
    if (
      typeof a?.name === "string" &&
      a.name.endsWith("-setup.exe") &&
      typeof a.browser_download_url === "string" &&
      a.browser_download_url.startsWith(DOWNLOAD_PREFIX)
    ) {
      return a.browser_download_url;
    }
  }
  return null;
}

/** One release from the API, or `null` when it is a draft or malformed. */
export function toRelease(data: unknown): Release | null {
  const r = (typeof data === "object" && data !== null ? data : {}) as ApiRelease;
  if (r.draft === true || typeof r.tag_name !== "string" || typeof r.html_url !== "string") {
    return null;
  }
  const version = r.tag_name.replace(/^v/, "");
  if (!parseVersion(version) || !r.html_url.startsWith(RELEASE_PAGE_PREFIX)) return null;
  return {
    version,
    url: r.html_url,
    prerelease: r.prerelease === true,
    notes: typeof r.body === "string" ? r.body.slice(0, MAX_NOTES) : "",
    download: installerOf(r.assets),
  };
}

/** The newest published release, ignoring drafts and anything malformed. */
export function newestRelease(data: unknown): Release | null {
  if (!Array.isArray(data)) return null;
  let best: Release | null = null;
  for (const r of data) {
    const release = toRelease(r);
    if (release && (!best || compareVersions(release.version, best.version) > 0)) best = release;
  }
  return best;
}

export type CheckResult =
  | { kind: "upToDate"; latest: string | null }
  | { kind: "available"; release: Release }
  | { kind: "failed" };

const API_HEADERS = { Accept: "application/vnd.github+json" };

/** The release of one version (its notes), or `null`. */
export async function fetchRelease(
  version: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Release | null> {
  if (!parseVersion(version)) return null;
  try {
    const res = await fetchImpl(releaseByTagApi(version), {
      headers: API_HEADERS,
      credentials: "omit",
    });
    return res.ok ? toRelease(await res.json()) : null;
  } catch {
    return null;
  }
}

export async function checkForUpdate(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CheckResult> {
  try {
    const res = await fetchImpl(RELEASES_API, {
      headers: API_HEADERS,
      // No cookies or other identifying data go with the request.
      credentials: "omit",
    });
    if (!res.ok) return { kind: "failed" };
    const release = newestRelease(await res.json());
    if (release && compareVersions(release.version, currentVersion) > 0) {
      return { kind: "available", release };
    }
    return { kind: "upToDate", latest: release?.version ?? null };
  } catch {
    return { kind: "failed" };
  }
}

// Preferences, in localStorage (nothing secret).
const STORAGE_KEY = "tac.updates";

export interface UpdatePrefs {
  autoCheck: boolean;
  lastCheck: number;
  /** A version the user dismissed; not announced again. */
  dismissed: string | null;
  /** The version that ran last, to say "updated" once after an update. */
  lastRun: string | null;
}

const DEFAULT_PREFS: UpdatePrefs = {
  autoCheck: true,
  lastCheck: 0,
  dismissed: null,
  lastRun: null,
};

export function sanitizePrefs(v: unknown): UpdatePrefs {
  const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  return {
    autoCheck: typeof o.autoCheck === "boolean" ? o.autoCheck : DEFAULT_PREFS.autoCheck,
    lastCheck:
      typeof o.lastCheck === "number" && Number.isFinite(o.lastCheck) && o.lastCheck >= 0
        ? o.lastCheck
        : 0,
    dismissed: typeof o.dismissed === "string" && parseVersion(o.dismissed) ? o.dismissed : null,
    lastRun: typeof o.lastRun === "string" && parseVersion(o.lastRun) ? o.lastRun : null,
  };
}

let prefs: UpdatePrefs | null = null;
const listeners = new Set<() => void>();

export function getPrefs(): UpdatePrefs {
  if (!prefs) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      prefs = sanitizePrefs(raw ? JSON.parse(raw) : null);
    } catch {
      prefs = DEFAULT_PREFS;
    }
  }
  return prefs;
}

export function setPrefs(change: Partial<UpdatePrefs>): void {
  prefs = { ...getPrefs(), ...change };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Not remembered this time.
  }
  listeners.forEach((l) => l());
}

/** For tests. */
export function reloadPrefs(): void {
  prefs = null;
  listeners.forEach((l) => l());
}

export function useUpdatePrefs(): UpdatePrefs {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, getPrefs);
}

export function isAutoCheckDue(p: UpdatePrefs, now: number): boolean {
  return p.autoCheck && now - p.lastCheck >= CHECK_INTERVAL_MS;
}

/** True once after the app was updated to `current` (not on a first install). */
export function justUpdated(p: UpdatePrefs, current: string): boolean {
  return p.lastRun !== null && compareVersions(current, p.lastRun) > 0;
}
