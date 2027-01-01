// Historical bundles are frozen to the last pre-excerpt tree. Compare each
// tracked byte, including attachments, rather than exempting a path forever.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export const baseline = "0e46265a1c2fe32722346caa4f08cedfef53d046";
export function bundle(path) {
  const [, folder, file] = path.split("/");
  return file ? "submissions/" + folder + "/README.md" : path;
}
function oid(bytes) {
  return createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
}
export function unchanged(paths, previous, read = readFileSync) {
  const result = new Set();
  const changed = new Set();
  for (const path of paths) {
    const main = bundle(path);
    const before = previous.get(path);
    if (before && before === oid(read(path))) result.add(main);
    else changed.add(main);
  }
  for (const path of previous.keys()) if (!paths.has(path)) changed.add(bundle(path));
  for (const main of changed) result.delete(main);
  return result;
}
export function historicalFiles(paths) {
  const snapshot = execFileSync("git", ["ls-tree", "-rz", baseline, "--", "submissions/"], { encoding:"utf8" });
  const previous = new Map();
  for (const row of snapshot.split("\0").filter(Boolean)) {
    const tab = row.indexOf("\t");
    previous.set(row.slice(tab + 1), row.slice(0,tab).split(" ")[2]);
  }
  return unchanged(paths, previous);
}

export function baselineJson(path, root = ".") {
  return JSON.parse(execFileSync("git", ["-C", root, "show", baseline + ":" + path], { encoding:"utf8",stdio:["ignore","pipe","pipe"] }));
}
