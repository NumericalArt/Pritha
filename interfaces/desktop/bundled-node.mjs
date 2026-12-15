import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const version = "24.24.0";
// SHA-256 from the official Node release's SHASUMS256.txt. The Windows release
// publishes a standalone executable; the Unix archives also contain its license.
const archives = {
  "darwin-arm64": "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
  "darwin-x64": "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
  "linux-x64": "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
  "win32-x64": "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
};

async function download(url, digest, destination) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error("Could not fetch official Node.js distribution: " + res.status);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("Node.js distribution checksum mismatch");
  await writeFile(destination, bytes);
}

export async function bundleNode(stage, temp) {
  const target = process.platform + "-" + process.arch;
  if (!archives[target]) throw new Error("Unsupported desktop build target: " + target);
  const bin = path.join(stage, "bin");
  await mkdir(bin, { recursive: true });
  const base = "https://nodejs.org/dist/v" + version + "/";
  if (process.platform === "win32") {
    await download(base + "win-x64/node.exe", archives[target], path.join(bin, "node.exe"));
    await download("https://raw.githubusercontent.com/nodejs/node/v" + version + "/LICENSE",
      "0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b", path.join(bin, "NODE-LICENSE"));
    return;
  }
  const name = "node-v" + version + "-" + target;
  const archive = path.join(temp, "node.tar.gz");
  await download(base + name + ".tar.gz", archives[target], archive);
  execFileSync("tar", ["-xzf", archive, "-C", temp, name + "/bin/node", name + "/LICENSE"]);
  await copyFile(path.join(temp, name, "bin/node"), path.join(bin, "node"));
  await chmod(path.join(bin, "node"), 0o755);
  await copyFile(path.join(temp, name, "LICENSE"), path.join(bin, "NODE-LICENSE"));
}
