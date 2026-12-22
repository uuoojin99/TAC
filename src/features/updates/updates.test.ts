import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_INTERVAL_MS,
  checkForUpdate,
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
      release: { version: "0.2.0", url: page("v0.2.0"), prerelease: true },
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
    expect(getPrefs()).toEqual({ autoCheck: true, lastCheck: 0, dismissed: null });
    setPrefs({ autoCheck: false, dismissed: "0.2.0" });
    reloadPrefs();
    expect(getPrefs()).toEqual({ autoCheck: false, lastCheck: 0, dismissed: "0.2.0" });
    expect(sanitizePrefs({ autoCheck: "yes", lastCheck: -5, dismissed: "x" })).toEqual({
      autoCheck: true,
      lastCheck: 0,
      dismissed: null,
    });
  });

  it("is due once a day when enabled", () => {
    const p = { autoCheck: true, lastCheck: 1000, dismissed: null };
    expect(isAutoCheckDue(p, 1000 + CHECK_INTERVAL_MS - 1)).toBe(false);
    expect(isAutoCheckDue(p, 1000 + CHECK_INTERVAL_MS)).toBe(true);
    expect(isAutoCheckDue({ ...p, autoCheck: false }, Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});
