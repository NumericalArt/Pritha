// A host process for recovery tests. It opens the instance's coordinator,
// runs one communicator operation from a JSON config file and prints one JSON
// line per answer. Modes: `delegate` (prints the receipt, then stays alive
// with its dispatch until the test ends it), `delegate-wait` (also waits for
// the dispatch and prints the result) and `get`. `holdBeforeDispatch` keeps
// an admitted task from being dispatched.
// Usage: node agent-communication-host-process.mjs <config.json>
import fs from "node:fs";
import { ExecutionCoordinator } from "../../scripts/lib/execution-coordinator.mjs";
import { createCommunicator } from "../../scripts/agent-communication/service.mjs";

const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const print = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const coordinator = new ExecutionCoordinator({ stateRoot: config.stateRoot });
const communicator = createCommunicator({
  root: config.root, stateRoot: config.stateRoot, agentParent: config.agentParent, coordinator,
  readiness: () => config.readiness,
  hooks: config.holdBeforeDispatch ? { beforeDispatch: () => new Promise(() => {}) } : undefined,
  onInternalError: error => print({ internal: String(error?.code || error?.message) }),
});
let stay = false;
try {
  if (config.operation === "get") print({ result: await communicator.get({ token: config.token, task_ref: config.task_ref }) });
  else {
    const receipt = await communicator.delegate({ token: config.token, contextHeader: config.contextHeader, body: config.body });
    print({ receipt });
    if (config.operation === "delegate-wait") {
      await communicator.idle();
      print({ result: await communicator.get({ token: config.token, task_ref: receipt.task_ref }) });
    } else stay = true;
  }
} catch (error) { print({ error: { code: error?.code || null, reason: error?.reason || null } }); }
if (stay) setInterval(() => {}, 1000);
// Exit only after the printed lines have left the process.
else { coordinator.close(); process.stdout.write("", () => process.exit(0)); }
