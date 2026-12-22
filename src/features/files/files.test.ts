import { describe, expect, it } from "vitest";
import { formatSize, joinPath, modeString, parentPath, sortEntries, type Entry } from "./api";
import { parseOsc7, shellQuote } from "./bridge";

const e = (name: string, kind: Entry["kind"] = "file", size = 0, modified = 0): Entry => ({
  name,
  path: `/x/${name}`,
  kind,
  size,
  modified,
  link: false,
});

describe("file helpers", () => {
  it("parses OSC 7 reports", () => {
    expect(parseOsc7("file://web01/home/me/my%20dir")).toBe("/home/me/my dir");
    expect(parseOsc7("file:///tmp")).toBe("/tmp");
    expect(parseOsc7("http://x/y")).toBeNull();
    expect(parseOsc7("file://h/%E0%A4%A")).toBeNull();
  });

  it("quotes paths for the shell", () => {
    expect(shellQuote("/tmp/it's here")).toBe(`'/tmp/it'\\''s here'`);
  });

  it("formats and joins", () => {
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(5 * 1024 * 1024 * 1024)).toBe("5.0 GB");
    expect(modeString(0o640)).toBe("rw-r-----");
    expect(parentPath("/a/b/")).toBe("/a");
    expect(parentPath("/a")).toBe("/");
    expect(joinPath("/", "a")).toBe("/a");
  });

  it("sorts folders first and hides dot files", () => {
    const list = [
      e("b.txt", "file", 5),
      e(".hidden"),
      e("a", "dir"),
      e("file10"),
      e("file9", "file", 50),
    ];
    expect(sortEntries(list, "name", false, false).map((x) => x.name)).toEqual([
      "a",
      "b.txt",
      "file9",
      "file10",
    ]);
    expect(sortEntries(list, "size", true, true).map((x) => x.name)[1]).toBe("file9");
  });
});
