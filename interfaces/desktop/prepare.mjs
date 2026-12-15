// Build only the audited Git revision in a new directory. No local databases,
// .env files, child projects or developer .next/node_modules are build inputs.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditPublicSnapshot, readGitSnapshot } from "../../scripts/check-public-distribution.mjs";
import { bundleNode } from "./bundled-node.mjs";

const desktop = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(desktop, "../..");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const snapshot = readGitSnapshot(root, commit, { allContents: true });
const audit = auditPublicSnapshot(snapshot);
if (audit.violations.length || !audit.exampleFiles) throw new Error("Public source inventory failed: " + audit.violations.join(", "));
const temp = await mkdtemp(path.join(os.tmpdir(), "pritha-desktop-"));
const stage = path.join(temp, "stage");
const source = path.join(stage, "Pritha");
const ui = path.join(source, "interfaces/control-center");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run npm --prefix interfaces/desktop run prepare:bundle");
try {
  await mkdir(source, { recursive: true });
  // Raw Git paths and blobs preserve Unicode names on all three platforms.
  // Windows tar may drop non-ASCII names under its system locale.
  const sourceFiles = [...snapshot].filter(([file]) => !file.startsWith("interfaces/desktop/"));
  const files = {};
  const emptyDirectories = [];
  for (const [file, { bytes }] of sourceFiles) {
    if (path.posix.basename(file) === ".gitkeep") emptyDirectories.push(path.posix.dirname(file));
    else files[file] = createHash("sha256").update(bytes).digest("hex");
  }
  async function writeSources() {
    for (const [file, { bytes, mode }] of sourceFiles) {
      // The Mac disk image stores decomposed names. Sign that same spelling
      // before creating the image so its sealed resources still verify on mount.
      const nativeFile = process.platform === "darwin" ? file.normalize("NFD") : file;
      const target = path.join(source, nativeFile);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, { mode: mode === "100755" ? 0o755 : 0o644 });
    }
  }
  for (const name of ["server.mjs", "workspace.mjs", "direct-chat.mjs"]) {
    await writeFile(path.join(stage, name), snapshot.get("interfaces/desktop/" + name).bytes);
  }
  await writeSources();
  await bundleNode(stage, temp);
  const node = path.join(stage, "bin", process.platform === "win32" ? "node.exe" : "node");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|lang|lc_all|https?_proxy|no_proxy|ssl_cert_file)$/i.test(key)));
  Object.assign(env, { NEXT_TELEMETRY_DISABLED: "1", PRITHA_ROOT: source, TECHSCOPE_ROOT: source,
    PRITHA_STATE_ROOT: path.join(temp, "build-state"), PRITHA_AGENT_PARENT: path.join(temp, "build-agents") });
  for (const dir of [env.PRITHA_STATE_ROOT, env.PRITHA_AGENT_PARENT]) await mkdir(dir, { mode: 0o700 });
  const run = (args) => execFileSync(node, args, { cwd: ui, stdio: "inherit", env, windowsHide: true });
  run([npmCli, "ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
  run(["scripts/voice-assets.mjs"]);
  run(["node_modules/next/dist/bin/next", "build"]);
  run(["scripts/write-execution-protocol.mjs"]);
  run([npmCli, "prune", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"]);
  // Turbopack links external packages under .next/node_modules. Windows
  // junctions point into the temporary build and break when the app is moved.
  const dependencies = await realpath(path.join(ui, "node_modules"));
  const externals = path.join(ui, ".next/node_modules");
  for (const entry of await readdir(externals, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = path.join(entry.parentPath, entry.name);
    const target = await realpath(link);
    const relative = path.relative(dependencies, target);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("Unbundled Next.js dependency: " + entry.name);
    }
    await unlink(link);
    await cp(target, link, { recursive: true, dereference: true });
  }
  for (const entry of ["cache", "dev", "diagnostics", "trace", "trace-build", "types", "turbopack"]) {
    await rm(path.join(ui, ".next", entry), { recursive: true, force: true });
  }
  // These are build-location diagnostics, unused by the public custom server.
  // Never publish the builder's absolute checkout or private temp paths.
  const required = path.join(ui, ".next/required-server-files.json");
  const manifest = JSON.parse(await readFile(required, "utf8"));
  manifest.appDir = ".";
  if (manifest.config?.turbopack) delete manifest.config.turbopack.root;
  if (manifest.config) {
    delete manifest.config.outputFileTracingRoot;
    delete manifest.config.repoRoot;
  }
  await writeFile(required, JSON.stringify(manifest));
  await rm(path.join(ui, ".next/required-server-files.js"), { force: true });
  // Next can rewrite tracked TypeScript declarations. Restore every shipped
  // source byte from the reviewed commit after building the generated assets.
  await writeSources();
  const buildId = (await readFile(path.join(ui, ".next/BUILD_ID"), "utf8")).trim();
  await writeFile(path.join(stage, "release.json"), JSON.stringify({ commit, buildId, files, emptyDirectories }) + "\n");
  const destination = path.join(desktop, "stage");
  await rm(destination, { recursive: true, force: true });
  // temp and the checkout may be on different volumes.
  try { await rename(stage, destination); } catch (error) {
    if (error.code !== "EXDEV") throw error;
    await cp(stage, destination, { recursive: true, verbatimSymlinks: true });
  }
  console.log("Prepared desktop Control Center " + commit.slice(0, 12) + " with " + Object.keys(files).length + " audited source files.");
} finally {
  await rm(temp, { recursive: true, force: true });
}
