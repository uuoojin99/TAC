import { describe, expect, it } from "vitest";
import en from "./locales/en.json";
import ko from "./locales/ko.json";
import { detectLanguage } from ".";

function keys(obj: object, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    v !== null && typeof v === "object" ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

describe("locale resources", () => {
  it("ko and en define exactly the same keys", () => {
    expect(keys(en).sort()).toEqual(keys(ko).sort());
  });
});

describe("detectLanguage", () => {
  it("prefers a saved choice", () => {
    expect(detectLanguage("en", ["ko-KR"])).toBe("en");
  });

  it("uses the OS language when nothing is saved", () => {
    expect(detectLanguage(null, ["ko-KR", "en-US"])).toBe("ko");
  });

  it("ignores unknown saved values and unsupported languages", () => {
    expect(detectLanguage("fr", ["ja-JP"])).toBe("en");
  });
});
