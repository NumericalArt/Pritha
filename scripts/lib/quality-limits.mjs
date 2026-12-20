// Time limits of the quality gate's unit tests and of a script's wait for a
// gate it started. They stop a run that hangs; they are not a target for how
// long the suite may take, and a suite that comes close to one is a reason to
// look at the suite, not a failure of a test.
//
// The unit-test limit was 15 minutes until 2026-12-04. The suite had grown to
// about 16 minutes on the reference machine, so the gate ended by the limit
// with every finished test passing; the user decided to raise it. The scripts
// that start the gate had limits of their own (the self-test 20 minutes, the
// setup 3, the audit report 5) and now share the one below.

/** The unit tests of the quality gate, in every profile: 30 minutes. */
export const UNIT_TEST_TIMEOUT_MS = 30 * 60 * 1000;

/** What the gate's other checks may take together beside the unit tests. */
export const OTHER_CHECKS_ALLOWANCE_MS = 5 * 60 * 1000;

/** How long a script waits for a gate it started: the self-test, the setup and
 * the audit report. It is derived, so that no caller ends a gate whose unit
 * tests are still inside their limit. */
export const QUALITY_GATE_TIMEOUT_MS = UNIT_TEST_TIMEOUT_MS + OTHER_CHECKS_ALLOWANCE_MS;
