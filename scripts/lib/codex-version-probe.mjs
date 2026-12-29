import { runSyncProbe } from "./sync-probe.mjs";

// Keep both pipe collection and the five-second deadline off the HTTP thread.
const result = runSyncProbe(process.argv[2], ["--version"], {
  timeout: 5_000,
  maxBuffer: 64 * 1024,
});

let version = null;
let warning = null;
if (result.error?.code === "ETIMEDOUT") {
  warning = "Codex --version timed out.";
} else if (result.error) {
  warning = `Codex --version failed (${result.error.code || "spawn error"}).`;
} else if (result.status !== 0) {
  warning = result.signal ? `Codex --version stopped with ${result.signal}.` : `Codex --version exited with status ${result.status}.`;
} else {
  version = (result.stdout.trim() || result.stderr.trim()).slice(0, 120) || null;
  if (!version) warning = "Codex --version returned no output.";
}
process.stdout.write(JSON.stringify({ version, warning }));
