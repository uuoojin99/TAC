import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_INTERVAL_MS,
  checkForUpdate,
  fetchRelease,
  justUpdated,
  toRelease,
  compareVersions,
  getPrefs,
  isAutoCheckDue,
  newestRelease,
  reloadPrefs,
  sanitizePrefs,
  setPrefs,
} from "./updates";

const page = (tag: string) => `https://github.com/uuoojin99/TAC/releases/tag/${tag}`;
const rel = (tag: string, extra: object = {}) => ({
  tag_name: tag,
  html_url: page(tag),
  draft: false,
  prerelease: true,
  ...extra,
});

describe("versions", () => {
  it("compares semver, with pre-releases before releases", () => {
    expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
  });

  it("picks the newest published release and skips drafts and odd entries", () => {
    const data = [
      rel("v0.3.0", { draft: true }),
      rel("v0.2.0"),
      rel("v0.10.0"),
      rel("nightly"),
      { tag_name: "v9.9.9", html_url: "https://evil.example/download" },
      "junk",
    ];
    expect(newestRelease(data)).toEqual({
      version: "0.10.0",
      url: page("v0.10.0"),
      prerelease: true,
      notes: "",
      download: null,
    });
    expect(newestRelease({ message: "rate limited" })).toBeNull();
  });
});

describe("checkForUpdate", () => {
  const respond = (body: unknown, ok = true) =>
    vi.fn(async () => ({ ok, json: async () => body }) as Response);

  it("reports a newer version", async () => {
    const result = await checkForUpdate("0.1.0", respond([rel("v0.2.0")]));
    expect(result).toEqual({
      kind: "available",
      release: {
        version: "0.2.0",
        url: page("v0.2.0"),
        prerelease: true,
        notes: "",
        download: null,
      },
    });
  });

  it("reports up to date, and failures without throwing", async () => {
    expect(await checkForUpdate("0.2.0", respond([rel("v0.2.0")]))).toEqual({
      kind: "upToDate",
      latest: "0.2.0",
    });
    expect(await checkForUpdate("0.1.0", respond({}, false))).toEqual({ kind: "failed" });
    const broken = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(await checkForUpdate("0.1.0", broken)).toEqual({ kind: "failed" });
  });
});

describe("prefs", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadPrefs();
  });

  it("defaults to a daily automatic check and persists changes", () => {
    expect(getPrefs()).toEqual({ autoCheck: true, lastCheck: 0, dismissed: null, lastRun: null });
    setPrefs({ autoCheck: false, dismissed: "0.2.0" });
    reloadPrefs();
    expect(getPrefs()).toEqual({
      autoCheck: false,
      lastCheck: 0,
      dismissed: "0.2.0",
      lastRun: null,
    });
    expect(sanitizePrefs({ autoCheck: "yes", lastCheck: -5, dismissed: "x", lastRun: 3 })).toEqual({
      autoCheck: true,
      lastCheck: 0,
      dismissed: null,
      lastRun: null,
    });
  });

  it("is due once a day when enabled", () => {
    const p = { autoCheck: true, lastCheck: 1000, dismissed: null, lastRun: null };
    expect(isAutoCheckDue(p, 1000 + CHECK_INTERVAL_MS - 1)).toBe(false);
    expect(isAutoCheckDue(p, 1000 + CHECK_INTERVAL_MS)).toBe(true);
    expect(isAutoCheckDue({ ...p, autoCheck: false }, Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});

describe("release details", () => {
  it("keeps the notes and the installer from the release's own downloads", () => {
    const download =
      "https://github.com/uuoojin99/TAC/releases/download/v0.3.0/TAC_0.3.0_x64-setup.exe";
    const r = toRelease(
      rel("v0.3.0", {
        body: "## New\n- EUC-KR",
        assets: [
          {
            name: "TAC_0.3.0_x64_en-US.msi",
            browser_download_url: download.replace("-setup.exe", ".msi"),
          },
          { name: "TAC_0.3.0_x64-setup.exe", browser_download_url: download },
        ],
      }),
    );
    expect(r).toMatchObject({ version: "0.3.0", notes: "## New\n- EUC-KR", download });
    const elsewhere = toRelease(
      rel("v0.3.0", {
        assets: [{ name: "x-setup.exe", browser_download_url: "https://evil.example/x-setup.exe" }],
      }),
    );
    expect(elsewhere?.download).toBeNull();
  });

  it("fetches one version's notes", async () => {
    const fetchImpl = vi.fn(
      async () => ({ ok: true, json: async () => rel("v0.3.0", { body: "hi" }) }) as Response,
    );
    expect((await fetchRelease("0.3.0", fetchImpl))?.notes).toBe("hi");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/uuoojin99/TAC/releases/tags/v0.3.0",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(await fetchRelease("../x", fetchImpl)).toBeNull();
  });

  it("says updated once after an update, not on a first install", () => {
    const p = { autoCheck: true, lastCheck: 0, dismissed: null, lastRun: "0.2.0" };
    expect(justUpdated(p, "0.3.0")).toBe(true);
    expect(justUpdated(p, "0.2.0")).toBe(false);
    expect(justUpdated({ ...p, lastRun: null }, "0.3.0")).toBe(false);
  });
});
