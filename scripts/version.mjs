// Keeps the app version the same everywhere it is written.
//
//   node scripts/version.mjs set 0.2.0     change every file
//   node scripts/version.mjs check         fail if the files disagree
//   node scripts/version.mjs check v0.2.0  also fail if the tag differs
//
// Files: package.json, package-lock.json, src-tauri/Cargo.toml,
// src-tauri/Cargo.lock (the tac package) and src-tauri/tauri.conf.json.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const files = {
  "package.json": {
    read: (s) => JSON.parse(s).version,
    write: (s, v) => s.replace(/^(\s*"version":\s*")[^"]+(")/m, `$1${v}$2`),
  },
  "package-lock.json": {
    read: (s) => {
      const j = JSON.parse(s);
      return j.version === j.packages[""].version ? j.version : "(mismatch inside the file)";
    },
    // The first two "version" fields are the root package's.
    write: (s, v) => {
      let n = 0;
      return s.replace(/("version":\s*")[^"]+(")/g, (m, a, b) => (n++ < 2 ? `${a}${v}${b}` : m));
    },
  },
  "src-tauri/Cargo.toml": {
    read: (s) => s.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1],
    write: (s, v) => s.replace(/^(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, `$1${v}$2`),
  },
  "src-tauri/Cargo.lock": {
    read: (s) => s.match(/^name = "tac"\nversion = "([^"]+)"/m)?.[1],
    write: (s, v) => s.replace(/^(name = "tac"\nversion = ")[^"]+(")/m, `$1${v}$2`),
  },
  "src-tauri/tauri.conf.json": {
    read: (s) => JSON.parse(s).version,
    write: (s, v) => s.replace(/^(\s*"version":\s*")[^"]+(")/m, `$1${v}$2`),
  },
};

const load = (name) => readFileSync(join(root, name), "utf8").replace(/\r\n/g, "\n");

function versions() {
  return Object.fromEntries(Object.entries(files).map(([name, f]) => [name, f.read(load(name))]));
}

const [command, arg] = process.argv.slice(2);

if (command === "set") {
  if (!arg || !SEMVER.test(arg)) {
    console.error("usage: node scripts/version.mjs set <major.minor.patch>");
    process.exit(2);
  }
  for (const [name, f] of Object.entries(files)) {
    writeFileSync(join(root, name), f.write(load(name), arg));
  }
  const after = versions();
  const wrong = Object.entries(after).filter(([, v]) => v !== arg);
  if (wrong.length) {
    console.error("could not update:", wrong.map(([n]) => n).join(", "));
    process.exit(1);
  }
  console.log(`version set to ${arg}`);
} else if (command === "check") {
  const found = versions();
  const expected = arg ? arg.replace(/^v/, "") : found["package.json"];
  const wrong = Object.entries(found).filter(([, v]) => v !== expected);
  if (!expected || !SEMVER.test(expected) || wrong.length) {
    console.error(`expected version ${expected}${arg ? ` (from ${arg})` : ""}`);
    for (const [name, v] of Object.entries(found)) console.error(`  ${name}: ${v}`);
    process.exit(1);
  }
  console.log(`version ${expected} everywhere`);
} else {
  console.error("usage: node scripts/version.mjs <set|check> [version]");
  process.exit(2);
}
