import assert from "node:assert/strict";
import { test } from "node:test";
import { productFactoryFixture, scenarios } from "./helpers/product-factory.mjs";
import { contractData } from "../scripts/agents-mother/contract.mjs";

for (const [index, mode] of ["create", "reuse", "off"].entries()) {
  const scenario = scenarios[index % scenarios.length];
  test(scenario.connectorId + " carries dictionary mode " + mode + " from Task Chat into the contract", async t => {
    const f = await productFactoryFixture(scenario);
    t.after(() => f.close());
    const design = mode === "off" ? { familyMemoryMode: mode } :
      { familyMemoryMode: mode, familyDictionary: "metrics", familyRole: mode === "create" ? "curator" : "reader" };
    assert.deepEqual((await f.call("status")).familyDictionaries, []);
    const init = await f.call("init", { brief: { ...f.brief, design }, build_token_budget: 10000 });
    assert.equal(init.error, undefined, JSON.stringify(init));
    const data = contractData(f.state().contract, { root: f.root });
    const status = await f.call("status");
    assert.deepEqual(status.familyDictionaries, [], "a draft cannot provision a dictionary");
    if (mode === "off") {
      assert.equal(data.familyMemory, null);
      assert.equal(status.contractSettings.familyMemory, undefined);
    } else {
      assert.deepEqual(data.familyMemory, { mode, dictionary: "metrics", role: design.familyRole });
      assert.equal(status.contractSettings.familyMemory.grantReviewCommand,
        "node scripts/pritha.mjs family-memory grant --agent " + data.agentId);
    }
  });
}
