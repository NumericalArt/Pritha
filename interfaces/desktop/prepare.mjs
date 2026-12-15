// Build only the audited Git revision in a new directory. No local databases,
// .env files, child projects or developer .next/node_modules are build inputs.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPublicDistribution } from "../../scripts/check-public-distribution.mjs";
import { bundleNode } from "./bundled-node.mjs";

const desktop = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(desktop, "../..");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const audit = checkPublicDistribution(root, commit);
if (audit.violations.length || !audit.exampleFiles) throw new Error("Public source inventory failed: " + audit.violations.join(", "));
const temp = await mkdtemp(path.join(os.tmpdir(), "pritha-desktop-"));
const stage = path.join(temp, "stage");
const source = path.join(stage, "Pritha");
const ui = path.join(source, "interfaces/control-center");
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run npm --prefix interfaces/desktop run prepare:bundle");
try {
  await mkdir(source, { recursive: true });
  const archive = path.join(temp, "public.tar");
  execFileSync("git", ["archive", "--format=tar", "-o", archive, commit], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", source]);
  for (const name of ["server.mjs", "workspace.mjs", "direct-chat.mjs"]) await cp(path.join(source, "interfaces/desktop", name), path.join(stage, name));
  await rm(path.join(source, "interfaces/desktop"), { recursive: true });
  const files = {};
  const emptyDirectories = [];
  async function inventory(relative = "") {
    for (const entry of await readdir(path.join(source, relative), { withFileTypes: true })) {
      // Git's empty-directory placeholders are omitted by the native packager.
      if (entry.name === ".gitkeep") { emptyDirectories.push(relative); continue; }
      const file = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) await inventory(file);
      else if (entry.isFile()) files[file] = createHash("sha256").update(await readFile(path.join(source, file))).digest("hex");
      else throw new Error("Unexpected file in audited source: " + file);
    }
  }
  await inventory();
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
  // source byte from the reviewed archive after building the generated assets.
  execFileSync("tar", ["-xf", archive, "-C", source]);
  await rm(path.join(source, "interfaces/desktop"), { recursive: true });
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
