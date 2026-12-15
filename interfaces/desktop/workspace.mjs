import { createHash, randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

function localFile(root, key) {
  const parts = key.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[:\\\0]/.test(part))) throw new Error("Invalid desktop inventory path");
  let current = root;
  for (const part of parts) {
    if (!lstatSync(current).isDirectory()) throw new Error("Expected a workspace directory");
    current = path.join(current, part);
    if (!existsSync(current)) break;
    if (lstatSync(current).isSymbolicLink()) throw new Error("The workspace contains a link at a bundled file");
  }
  return path.join(root, ...parts);
}

function hash(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function prepareWorkspace(bundle, profile, release) {
  const workspace = path.join(profile, "Workspace");
  const state = path.join(profile, "State");
  const agents = path.join(profile, "Agents");
  for (const dir of [profile, workspace, state, agents]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw new Error("Expected a private desktop directory");
  }
  const receipt = path.join(state, "workspace-release.json");
  const previous = existsSync(receipt) ? JSON.parse(readFileSync(receipt, "utf8")) : { files: {} };
  if (previous.commit === release.commit) return { workspace, state, agents };
  for (const dir of release.emptyDirectories || []) {
    mkdirSync(path.dirname(localFile(workspace, dir + "/.gitkeep")), { recursive: true, mode: 0o700 });
  }
  for (const [file, digest] of Object.entries(release.files)) {
    if (previous.files[file] === digest) continue;
    const target = localFile(workspace, file);
    if (existsSync(target)) {
      if (!lstatSync(target).isFile() || !previous.files[file] || hash(target) !== previous.files[file]) continue;
    } else if (previous.files[file]) continue; // Preserve a deliberate local deletion.
    const source = path.join(bundle, "Pritha", file);
    if (hash(source) !== digest) throw new Error("The installed workspace is incomplete. Download Pritha again.");
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const temporary = target + "." + randomUUID() + ".tmp";
    try {
      copyFileSync(source, temporary, constants.COPYFILE_EXCL);
      renameSync(temporary, target);
    } finally { rmSync(temporary, { force: true }); }
  }
  for (const [file, digest] of Object.entries(previous.files)) {
    if (Object.hasOwn(release.files, file)) continue;
    const target = localFile(workspace, file);
    if (existsSync(target) && lstatSync(target).isFile() && hash(target) === digest) rmSync(target);
  }
  const temp = receipt + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify({ commit: release.commit, files: release.files }), { flag: "wx", mode: 0o600 });
  renameSync(temp, receipt);
  return { workspace, state, agents };
}
