import { describe, expect, it } from "vitest";
import { parseOsc52 } from "./osc52";

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

describe("parseOsc52", () => {
  it("decodes the text to copy as UTF-8", () => {
    expect(parseOsc52(`c;${b64("hello")}`)).toBe("hello");
    expect(parseOsc52(`;${b64("한글 😀")}`)).toBe("한글 😀");
    expect(parseOsc52(`pc;${b64("x")}`)).toBe("x");
  });

  it("never answers reads and ignores clears and junk", () => {
    expect(parseOsc52("c;?")).toBeNull();
    expect(parseOsc52("c;")).toBeNull();
    expect(parseOsc52("c")).toBeNull();
    expect(parseOsc52("c;not base64!")).toBeNull();
    expect(parseOsc52(`zz;${b64("x")}`)).toBeNull();
  });
});
