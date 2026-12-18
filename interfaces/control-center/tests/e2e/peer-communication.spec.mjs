import { expect, test } from "@playwright/test";
import { rmSync } from "node:fs";
import { CALLER, installFixtureAgent } from "../../../../tests/helpers/agent-communication-fixture.mjs";
import { issuePeerToken, revokePeerToken } from "../../../../scripts/agent-communication/policy.mjs";

test("the built server recognizes a loopback caller, scopes discovery and rejects its revoked token", async ({ baseURL }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  const scope = {
    root: process.env.PRITHA_ROOT,
    stateRoot: process.env.PRITHA_STATE_ROOT,
    agentParent: process.env.PRITHA_AGENT_PARENT,
  };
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
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ ok: true, candidates: [] });
    const card = await fetch(new URL("/api/a2a/unenrolled-specialist", baseURL), { headers });
    expect(card.status).toBe(404);
    revokePeerToken(caller.agentId, scope);
    const revoked = await discover();
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toMatchObject({ error: { code: "peer_authorization_denied", reason: "token_revoked" } });
  } finally {
    revokePeerToken(caller.agentId, scope);
    rmSync(caller.project, { recursive: true, force: true });
    rmSync(caller.contractPath, { force: true });
    rmSync(caller.outcomePath, { force: true });
  }
});
