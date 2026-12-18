import { expect, test } from "@playwright/test";
import { checkPeerGateway } from "../../../../tests/helpers/agent-communication-http-check.mjs";

test("the built server recognizes a loopback caller, scopes discovery and rejects its revoked token", async ({ baseURL }) => {
  expect(process.env.PRITHA_E2E_ISOLATED_STATE).toBe("1");
  await checkPeerGateway(baseURL, {
    root: process.env.PRITHA_ROOT,
    stateRoot: process.env.PRITHA_STATE_ROOT,
    agentParent: process.env.PRITHA_AGENT_PARENT,
  });
});
