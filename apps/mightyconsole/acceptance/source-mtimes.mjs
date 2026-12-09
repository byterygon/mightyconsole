#!/usr/bin/env node
// Lets a restored target/ count as built for the sources that did not change (TSK-249).
//
// cargo decides whether a workspace crate is fresh by file times: a source file newer than the
// crate's last build makes it stale. A checkout gives every file the time of the checkout, so a
// target/ restored from a cache (built on main minutes or hours earlier) is older than every
// source, and cargo rebuilds every workspace crate even when no Rust changed. Stable cargo has no
// content hashes for this, so the cache keeps, beside the build, the git blob of every tracked file
// it was built from, and before the next build each file that is still the same blob gets a fixed
// old time. A file that differs (changed, added, or modified in the working tree) keeps its
// checkout time, newer than the cached build, and cargo rebuilds what uses it, exactly as without
// the cache. The lab's build scripts declare rerun-if-* lines, so they too compare file times; one
// without them is compared by its package's newest file and path, which a changed file always
// changes (a rebuild, never a stale build).
//
//   node apps/mightyconsole/acceptance/source-mtimes.mjs restore   # after the cache restore, before cargo
//   node apps/mightyconsole/acceptance/source-mtimes.mjs record    # after a build that passed, before the cache save
//
// The record is target/lab-sources (`git ls-files -s -z` of the build's checkout). restore uses it
// once and deletes it: a build after that changes target/ without a new record, so a second
// restore must not date anything. No record (no cache): restore changes nothing.
import { execFileSync } from "node:child_process";
import { existsSync, lutimesSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Older than any cache this repository saves; the same in every run.
const OLD = new Date("2000-01-01T00:00:00Z");

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const record = join(process.env.CARGO_TARGET_DIR || join(root, "target"), "lab-sources");

function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 << 20 });
}

// path -> "<mode> <blob>" from `git ls-files -s -z` output ("<mode> <blob> <stage>\t<path>";
// a checkout has stage 0 only).
function parse(text) {
  const files = new Map();
  for (const entry of text.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const [mode, blob] = entry.slice(0, tab).split(" ");
    files.set(entry.slice(tab + 1), `${mode} ${blob}`);
  }
  return files;
}

const tracked = () => parse(git("ls-files", "-s", "-z"));

const command = process.argv[2];
if (command === "record") {
  mkdirSync(dirname(record), { recursive: true });
  // Only a clean tree is a true record of what was built.
  const dirty = git("diff", "--name-only", "-z").split("\0").filter(Boolean);
  if (dirty.length > 0) {
    console.error(`source-mtimes: ${dirty.length} tracked files differ from the index (${dirty.slice(0, 5).join(", ")}); no record`);
    process.exit(1);
  }
  writeFileSync(record, git("ls-files", "-s", "-z"));
  console.log(`source-mtimes: recorded ${tracked().size} tracked files in ${record}`);
} else if (command === "restore") {
  if (!existsSync(record)) {
    console.log("source-mtimes: no target/lab-sources (no cache restored), nothing to do");
    process.exit(0);
  }
  const built = parse(readFileSync(record, "utf8"));
  rmSync(record);
  const modified = new Set(git("diff", "--name-only", "-z").split("\0").filter(Boolean));
  const now = tracked();
  const date = (path) => {
    try {
      lutimesSync(join(root, path), OLD, OLD);
      return true;
    } catch (e) {
      // A tracked file missing from the working tree: nothing to date.
      if (e.code !== "ENOENT") throw e;
      return false;
    }
  };
  let same = 0;
  const changed = [];
  for (const [path, id] of now) {
    if (built.get(path) !== id || modified.has(path)) changed.push(path);
    else if (date(path)) same += 1;
  }
  const deleted = [...built.keys()].filter((path) => !now.has(path));
  // Directories too: a build script's rerun-if-changed on a directory (mightyconsole-server's
  // proto/temporal) compares the newest time under it, the directories' own included, and git
  // gives them the checkout time. A directory gets the old time unless a file under it changed,
  // was added or was deleted (a deletion shows nowhere else).
  const ancestors = (path) => {
    const dirs = [];
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) dirs.push(path.slice(0, i));
    return dirs;
  };
  const keep = new Set([...changed, ...deleted].flatMap(ancestors));
  const dirs = new Set([...now.keys()].flatMap(ancestors));
  let dated = 0;
  for (const dir of dirs) if (!keep.has(dir) && date(dir)) dated += 1;
  changed.push(...deleted.map((path) => `${path} (deleted)`));
  console.log(`source-mtimes: ${same} files and ${dated} directories as built, ${changed.length} changed since the cached build`);
  for (const path of changed.slice(0, 50)) console.log(`  ${path}`);
  if (changed.length > 50) console.log(`  ... and ${changed.length - 50} more`);
} else {
  console.error("usage: source-mtimes.mjs restore | record");
  process.exit(2);
}
