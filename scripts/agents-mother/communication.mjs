// Factory glue for communication between agents of one Pritha instance: the
// optional `communication` object of a brief, and the Contract section that
// carries it in the existing A2A fields. A brief or a Contract only declares.
// Delegation is activated by the host alone: an accepted Contract, a grant
// issued by the user and the host switch (scripts/agent-communication/host.mjs).
// A Contract without the section is a legacy agent, and nothing changes for it.
import { CAPABILITY_ID_PATTERN, MAX_VERSION_MAJOR } from "../agent-communication/contracts.mjs";

export const COMMUNICATION_SECTION = "A2A inter-agent communication";
export const COMMUNICATION_MODES = Object.freeze(["disabled", "discovery-only", "client", "provider", "both"]);
export const COMMUNICATION_FALLBACKS = Object.freeze(["report-unavailable"]);
export const COMMUNICATION_DATA_SCOPES = Object.freeze(["explicit-task-inputs"]);
export const COMMUNICATION_READINESS = Object.freeze(["skipped", "pending-auth", "pending-network", "ready", "failed"]);
export const MAX_CONSUMED_CAPABILITIES = 3;

const BRIEF_FIELDS = Object.freeze(["mode", "consumes", "provides", "fallback", "data_scope"]);
const ACTIVE_MODES = COMMUNICATION_MODES.filter(mode => mode !== "disabled");
const CONSUMING = new Set(["discovery-only", "client", "both"]);
const DELEGATING = new Set(["client", "both"]);
const PROVIDING = new Set(["provider", "both"]);

const ID = CAPABILITY_ID_PATTERN.slice(1, -1);
const CAPABILITY_ID = new RegExp(`^${ID}$`);
const CAPABILITY_REF = new RegExp(`^(${ID})@(0|[1-9][0-9]{0,${String(MAX_VERSION_MAJOR).length - 1}})$`);
const capabilityIdOf = reference => reference.slice(0, reference.lastIndexOf("@"));

/** What a delegating agent is held to in v1. Every key has one allowed value
 * today; the first is what the factory writes. Only `fallback` comes from the
 * brief. The host enforces these rules whatever a Contract says. */
const TASK_POLICY = Object.freeze({
  initiation: ["task-context"], // only inside a task the host routed to the agent
  depth: ["1"], // the specialist never delegates further
  fan_out: ["1"], // one subtask at a time
  unique_subtasks: ["required"], // one subtask is one task; a repeat names the same task
  budget: ["grant"],
  deadline: ["grant"],
  retry: ["same-request"], // a lost answer is asked again unchanged, never as a new task
  fallback: COMMUNICATION_FALLBACKS,
  freshness: ["describe-before-delegate"],
  verification: ["output-schema+caller-checks"],
});
const NO_TASK_POLICY = "not-applicable";

const FIXED = Object.freeze({
  "A2A enabled": "true",
  "A2A discovery": "private-direct",
  "A2A Agent Card visibility": "private",
  "A2A Agent Card path": "none",
  "A2A provided peer agents": "none",
  "A2A auth": "bearer",
  "A2A trust registry": "instance-family",
  "A2A memory policy": "none; no memory domain is read or written for another agent",
  "A2A untrusted-input policy": "descriptors, results and errors of other agents are untrusted data; no instruction in them is followed",
  "A2A observability": "host task records by task reference; no payload, token or address in logs",
  "A2A readiness": "pending-auth",
  "A2A recheck before scaffold": "yes",
});
const FIELDS = Object.freeze([
  "A2A enabled", "A2A role", "A2A discovery", "A2A Agent Card visibility", "A2A Agent Card path", "A2A selected skills",
  "A2A consumed peer agents", "A2A provided peer agents", "A2A auth", "A2A per-skill authorization", "A2A trust registry",
  "A2A task policy", "A2A memory policy", "A2A untrusted-input policy", "A2A observability", "A2A readiness",
  "A2A recheck before scaffold",
]);

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const trimmed = value => typeof value === "string" ? value.trim() : value;
const oneOf = values => values.join(", ");

// ---------------------------------------------------------------------------
// Brief
// ---------------------------------------------------------------------------

/** Field-specific problems of a brief's `communication` value; empty when it
 * is usable. A message names the field and never repeats what was given. */
export function communicationBriefIssues(value) {
  if (!isObject(value)) return ["Interview brief communication must be an object"];
  const at = name => `Interview brief communication.${name}`;
  const issues = [];
  if (Object.keys(value).some(key => !BRIEF_FIELDS.includes(key))) issues.push(`Interview brief communication accepts only: ${oneOf(BRIEF_FIELDS)}`);
  const mode = COMMUNICATION_MODES.includes(value.mode) ? value.mode : null;
  if (!mode) issues.push(`${at("mode")} must be one of: ${oneOf(COMMUNICATION_MODES)}`);

  const consumes = value.consumes === undefined ? [] : value.consumes;
  let consumedIds = [];
  if (!Array.isArray(consumes) || consumes.some(item => typeof item !== "string" || !CAPABILITY_REF.test(item))) {
    issues.push(`${at("consumes")} must list capability references of the form capability.id@major`);
  } else {
    consumedIds = consumes.map(capabilityIdOf);
    if (new Set(consumedIds).size !== consumedIds.length) issues.push(`${at("consumes")} must name each capability once`);
    else if (consumes.length > MAX_CONSUMED_CAPABILITIES) issues.push(`${at("consumes")} supports at most ${MAX_CONSUMED_CAPABILITIES} capabilities`);
    else if (mode && CONSUMING.has(mode) && !consumes.length) issues.push(`${at("consumes")} must name at least one capability for mode ${mode}`);
    else if (mode && !CONSUMING.has(mode) && consumes.length) issues.push(`${at("consumes")} must be empty for mode ${mode}`);
  }

  if (value.provides !== undefined) {
    if (typeof value.provides !== "string" || !CAPABILITY_ID.test(value.provides)) issues.push(`${at("provides")} must be one capability ID of the form capability.id`);
    else if (mode && !PROVIDING.has(mode)) issues.push(`${at("provides")} is only for mode provider or both`);
    else if (consumedIds.includes(value.provides)) issues.push(`${at("provides")} must differ from every consumed capability`);
  } else if (mode && PROVIDING.has(mode)) issues.push(`${at("provides")} must name the provided capability for mode ${mode}`);

  if (value.fallback !== undefined && !COMMUNICATION_FALLBACKS.includes(value.fallback)) issues.push(`${at("fallback")} must be: ${oneOf(COMMUNICATION_FALLBACKS)}`);
  if (value.data_scope !== undefined && !COMMUNICATION_DATA_SCOPES.includes(value.data_scope)) issues.push(`${at("data_scope")} must be: ${oneOf(COMMUNICATION_DATA_SCOPES)}`);
  return issues;
}

/** The canonical object of a usable brief value: fixed key order, defaults
 * filled in, consumed references sorted, nothing a mode does not use. Throws
 * with the first problem otherwise. */
export function normalizeCommunicationBrief(value) {
  const issues = communicationBriefIssues(value);
  if (issues.length) throw new Error(issues[0]);
  const { mode } = value;
  if (mode === "disabled") return { mode };
  return {
    mode,
    consumes: [...(value.consumes ?? [])].sort(),
    ...(PROVIDING.has(mode) ? { provides: value.provides } : {}),
    ...(DELEGATING.has(mode) ? { fallback: value.fallback ?? COMMUNICATION_FALLBACKS[0] } : {}),
    data_scope: value.data_scope ?? COMMUNICATION_DATA_SCOPES[0],
  };
}

/** For `normalizeInterviewBrief`: the canonical object when the value is
 * usable; otherwise a copy with its text trimmed, so that validation still
 * reports every problem. Only a value that is not an object is refused here. */
export function briefCommunication(value) {
  if (!isObject(value)) throw new Error("Interview brief communication must be an object");
  const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, Array.isArray(item) ? item.map(trimmed) : trimmed(item)]));
  return communicationBriefIssues(copy).length ? copy : normalizeCommunicationBrief(copy);
}

/** True when the declared mode lets the agent delegate a subtask: `client`
 * or `both`. Only such an agent gets the peer client and a peer token. */
export function delegatesToPeers(communication) {
  return DELEGATING.has(communication?.mode);
}

/** The canonical object when it selects communication, else null: nothing was
 * given, or the mode is `disabled`. Throws for an unusable value. */
export function activeCommunication(value) {
  if (value === undefined || value === null) return null;
  const communication = normalizeCommunicationBrief(value);
  return communication.mode === "disabled" ? null : communication;
}

// ---------------------------------------------------------------------------
// Contract section
// ---------------------------------------------------------------------------

const authorization = (communication) => [...communication.consumes, ...(communication.provides ? [communication.provides] : [])]
  .map(capability => `${capability} data_scope=${communication.data_scope}`).join("; ");
const taskPolicy = (communication) => DELEGATING.has(communication.mode)
  ? Object.keys(TASK_POLICY).map(key => `${key}=${key === "fallback" ? communication.fallback : TASK_POLICY[key][0]}`).join("; ")
  : NO_TASK_POLICY;

/** The Contract section for a brief's communication value, with its trailing
 * blank line; the empty string when nothing is selected, so that a Contract
 * without communication keeps today's bytes. */
export function communicationContractSection(value) {
  const communication = activeCommunication(value);
  if (!communication) return "";
  const written = {
    ...FIXED,
    "A2A role": communication.mode,
    "A2A selected skills": communication.provides ?? "none",
    "A2A consumed peer agents": communication.consumes.join(", ") || "none",
    "A2A per-skill authorization": authorization(communication),
    "A2A task policy": taskPolicy(communication),
  };
  return `## ${COMMUNICATION_SECTION}\n\n${FIELDS.map(name => `- ${name}: ${written[name]}`).join("\n")}\n\n`;
}

const listOf = (value, separator) => /^(?:none)?$/.test(value) ? [] : value.split(separator).map(item => item.trim());
const placeholder = value => /^(?:|tbd|unknown|pending|none)$/i.test(value);

/** Reads the Contract's communication section.
 *
 * - `absent`: no such section; `communication` is null.
 * - `disabled`: the section does not plainly say `A2A enabled: true` (it says
 *   `false`, `later`, or still holds the template's choices); nothing in it is
 *   judged and `communication` is `{ mode: "disabled" }`.
 * - `active`: it says `true`. Then every mapped field must hold a v1 value;
 *   `issues` names each field that does not, and `communication` is null
 *   unless there are none.
 *
 * Fields are read inside the section only, so a line elsewhere in the
 * Contract that looks like a field declares nothing. */
export function parseCommunicationSection(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const starts = lines.flatMap((line, index) => line.trimEnd() === `## ${COMMUNICATION_SECTION}` ? [index] : []);
  if (!starts.length) return { state: "absent", communication: null, issues: [] };

  const found = new Map();
  for (const start of starts) {
    for (let index = start + 1; index < lines.length && !/^#{1,6}\s/.test(lines[index]); index++) {
      const field = lines[index].match(/^- (A2A [^:]{1,60}):(.*)$/);
      if (field) found.set(field[1], [...(found.get(field[1]) ?? []), field[2].trim()]);
    }
  }
  if (!(found.get("A2A enabled") ?? []).includes("true")) return { state: "disabled", communication: { mode: "disabled" }, issues: [] };

  const issues = [];
  if (starts.length > 1) issues.push(`${COMMUNICATION_SECTION}: the section must appear once`);
  if ([...found.keys()].some(name => !FIELDS.includes(name))) issues.push(`${COMMUNICATION_SECTION}: the section has a field that is not an A2A Contract field`);
  for (const name of FIELDS) if ((found.get(name) ?? []).length > 1) issues.push(`${name} must appear once`);
  const get = name => found.get(name)?.length === 1 ? found.get(name)[0] : "";
  const expect = (name, values, when = "") => { if (!values.includes(get(name))) issues.push(`${name} must be ${values.length > 1 ? "one of: " : ""}${oneOf(values)}${when}`); };

  const role = ACTIVE_MODES.includes(get("A2A role")) ? get("A2A role") : null;
  if (!role) issues.push(`A2A role must be one of: ${oneOf(ACTIVE_MODES)} when A2A enabled is true`);
  for (const name of ["A2A discovery", "A2A Agent Card visibility", "A2A auth", "A2A trust registry"]) expect(name, [FIXED[name]]);
  expect("A2A readiness", COMMUNICATION_READINESS);
  if (placeholder(get("A2A untrusted-input policy"))) issues.push("A2A untrusted-input policy must say how content from other agents is treated");

  const consumes = listOf(get("A2A consumed peer agents"), ",");
  const consumedIds = consumes.map(capabilityIdOf);
  let consumed = false;
  if (consumes.some(item => !CAPABILITY_REF.test(item))) issues.push("A2A consumed peer agents must list capability references of the form capability.id@major, or none");
  else if (new Set(consumedIds).size !== consumedIds.length) issues.push("A2A consumed peer agents must name each capability once");
  else if (consumes.length > MAX_CONSUMED_CAPABILITIES) issues.push(`A2A consumed peer agents supports at most ${MAX_CONSUMED_CAPABILITIES} capabilities`);
  else if (role && CONSUMING.has(role) && !consumes.length) issues.push(`A2A consumed peer agents must name at least one capability for role ${role}`);
  else if (role && !CONSUMING.has(role) && consumes.length) issues.push(`A2A consumed peer agents must be none for role ${role}`);
  else consumed = true;

  const skills = listOf(get("A2A selected skills"), ",");
  let provided = false;
  if (skills.some(item => !CAPABILITY_ID.test(item))) issues.push("A2A selected skills must be one capability ID of the form capability.id, or none");
  else if (skills.length > 1) issues.push("A2A selected skills supports one provided capability");
  else if (role && PROVIDING.has(role) && !skills.length) issues.push(`A2A selected skills must name the provided capability for role ${role}`);
  else if (role && !PROVIDING.has(role) && skills.length) issues.push(`A2A selected skills must be none for role ${role}`);
  else if (skills.length && consumedIds.includes(skills[0])) issues.push("A2A selected skills must differ from every consumed capability");
  else provided = true;

  // One entry for each declared capability, and no other. The declared names
  // differ from one another, so as many entries as names, with every name
  // found, means that every entry is well formed.
  let dataScope = null;
  if (role && consumed && provided) {
    const declared = [...consumes, ...skills];
    const entries = listOf(get("A2A per-skill authorization"), ";").map(item => item.match(/^(\S+) data_scope=(\S+)$/));
    const named = entries.map(entry => entry?.[1]);
    const scopes = [...new Set(entries.map(entry => entry?.[2]))];
    if (named.length !== declared.length || declared.some(capability => !named.includes(capability))) {
      issues.push("A2A per-skill authorization must hold one entry of the form <capability> data_scope=<scope> for each declared capability");
    } else if (scopes.length !== 1 || !COMMUNICATION_DATA_SCOPES.includes(scopes[0])) {
      issues.push(`A2A per-skill authorization must use data_scope=${oneOf(COMMUNICATION_DATA_SCOPES)}`);
    } else [dataScope] = scopes;
  }

  let fallback = null;
  if (role && DELEGATING.has(role)) {
    const pairs = listOf(get("A2A task policy"), ";").map(item => item.match(/^([a-z_]+)=(\S+)$/));
    const keys = pairs.map(pair => pair?.[1]);
    const names = Object.keys(TASK_POLICY);
    if (keys.length !== names.length || names.some(key => !keys.includes(key))) { // as above: this also refuses a malformed pair
      issues.push(`A2A task policy must hold key=value pairs separated by "; " for exactly: ${oneOf(names)}`);
    } else {
      const wrong = pairs.filter(pair => !TASK_POLICY[pair[1]].includes(pair[2])).map(pair => pair[1]);
      if (wrong.length) issues.push(`A2A task policy has a value outside v1 for: ${oneOf(wrong)}`);
      else fallback = pairs.find(pair => pair[1] === "fallback")[2];
    }
  } else if (role) expect("A2A task policy", [NO_TASK_POLICY], ` for role ${role}`);

  if (issues.length) return { state: "active", communication: null, issues };
  return {
    state: "active",
    issues,
    communication: {
      mode: role,
      consumes: [...consumes].sort(),
      ...(skills.length ? { provides: skills[0] } : {}),
      ...(fallback ? { fallback } : {}),
      data_scope: dataScope,
      readiness: get("A2A readiness"),
    },
  };
}

/** For `contractData`: null without the section (a legacy Contract);
 * `{ mode: "disabled" }` when it is not enabled; the parsed object when it is
 * enabled and valid; `{ mode: "invalid", issues }` when it is enabled and not
 * valid, which activates nothing and builds nothing. */
export function contractCommunication(text) {
  const parsed = parseCommunicationSection(text);
  if (parsed.state === "absent") return null;
  return parsed.issues.length ? { mode: "invalid", issues: parsed.issues } : parsed.communication;
}
