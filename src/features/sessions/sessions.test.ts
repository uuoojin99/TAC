import { describe, expect, it } from "vitest";
import type { SavedSession } from "./api";
import { fuzzyScore, searchSessions } from "./search";
import { allFolders, buildTree, parseQuick } from "./tree";

const s = (
  name: string,
  folder = "",
  host = "h",
  tags: string[] = [],
  lastUsed: number | null = null,
): SavedSession => ({
  id: name,
  name,
  folder,
  tags,
  target: { kind: "ssh", host, port: 22, user: "root", auth: { kind: "password" } },
  lastUsed,
  secret: "none",
});

describe("search", () => {
  it("matches characters in order and prefers tight matches", () => {
    expect(fuzzyScore("wb", "web")).not.toBeNull();
    expect(fuzzyScore("bw", "web")).toBeNull();
    expect(fuzzyScore("web", "web-01")!).toBeGreaterThan(fuzzyScore("web", "w-e-b")!);
  });

  it("searches names, addresses, folders and #tags", () => {
    const list = [
      s("db primary", "prod", "10.0.0.5", ["mysql"]),
      s("web", "prod", "web.example"),
      s("lab"),
    ];
    expect(searchSessions(list, "web").map((x) => x.name)).toEqual(["web"]);
    expect(searchSessions(list, "10.0").map((x) => x.name)).toEqual(["db primary"]);
    expect(searchSessions(list, "#mysql").map((x) => x.name)).toEqual(["db primary"]);
    expect(searchSessions(list, "prod #nope")).toEqual([]);
    expect(searchSessions(list, "  ")).toHaveLength(3);
  });
});

describe("tree", () => {
  it("nests folders and sorts", () => {
    const tree = buildTree(
      [s("b", "x/y"), s("a", "x"), s("z"), s("c", "x", "h", [], 5), s("d", "x", "h", [], 9)],
      "recent",
    );
    expect(tree.sessions.map((x) => x.name)).toEqual(["z"]);
    const x = tree.folders[0]!;
    expect(x.path).toBe("x");
    expect(x.sessions.map((v) => v.name)).toEqual(["d", "c", "a"]);
    expect(x.folders[0]!.path).toBe("x/y");
    expect(allFolders([s("b", "x/y"), s("a", "w")])).toEqual(["w", "x", "x/y"]);
  });

  it("parses quick-connect addresses", () => {
    expect(parseQuick("root@10.0.0.1")).toEqual({ user: "root", host: "10.0.0.1", port: 22 });
    expect(parseQuick("ssh://me@host.example:2222/")).toEqual({
      user: "me",
      host: "host.example",
      port: 2222,
    });
    expect(parseQuick("example.com")).toEqual({ user: null, host: "example.com", port: 22 });
    expect(parseQuick("[::1]:2200")).toEqual({ user: null, host: "::1", port: 2200 });
    expect(parseQuick("fe80::1")).toEqual({ user: null, host: "fe80::1", port: 22 });
    expect(parseQuick("bad host")).toBeNull();
    expect(parseQuick("h:99999")).toBeNull();
    expect(parseQuick("h:abc")).toBeNull();
  });
});
