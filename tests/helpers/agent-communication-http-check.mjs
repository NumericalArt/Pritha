import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { CALLER, installFixtureAgent } from "./agent-communication-fixture.mjs";
import { issuePeerToken, revokePeerToken } from "../../scripts/agent-communication/policy.mjs";

// Exercise the running HTTP server with a disposable child. Both the source
// browser suite and the installed Electron application use this check.
export async function checkPeerGateway(baseURL, scope, { desktop = false } = {}) {
  const caller = installFixtureAgent(scope, CALLER);
  try {
    const token = issuePeerToken({ agent_id: caller.agentId }, scope);
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const discover = () => fetch(new URL("/api/agent-communication", baseURL), {
      method: "POST",
      headers,
      body: JSON.stringify({ operation: "discover", query: { capability_id: "text.summarize-bullets", version_major: 1 } }),
    });
    const allowed = await discover();
    assert.equal(allowed.status, 200);
    const result = await allowed.json();
    assert.equal(result.ok, true);
    assert.deepEqual(result.candidates, []);

    const provider = new URL("/api/a2a/unenrolled-specialist", baseURL);
    const card = await fetch(provider, { headers });
    assert.equal(card.status, 404);
    assert.equal((await card.json()).error.code, "peer_no_match");
    provider.searchParams.set("A2A-Version", "1.0");
    const rpc = await fetch(provider, { method: "POST", headers, body: "{}" });
    assert.equal(rpc.status, 404);
    assert.equal((await rpc.json()).error.code, "peer_no_match");

    if (desktop) {
      const settings = await fetch(new URL("/api/status", baseURL), { headers });
      assert.equal(settings.status, 403);
      const browser = await fetch(new URL("/api/agent-communication", baseURL), {
        method: "POST", headers: { ...headers, origin: baseURL }, body: "{}",
      });
      assert.equal(browser.status, 403);
    }
    revokePeerToken(caller.agentId, scope);
    const revoked = await discover();
    assert.equal(revoked.status, 401);
    const { error } = await revoked.json();
    assert.equal(error.code, "peer_authorization_denied");
    assert.equal(error.reason, "token_revoked");
  } finally {
    revokePeerToken(caller.agentId, scope);
    rmSync(caller.project, { recursive: true, force: true });
    rmSync(caller.contractPath, { force: true });
    rmSync(caller.outcomePath, { force: true });
  }
}
