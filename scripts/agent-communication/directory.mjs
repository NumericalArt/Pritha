// Capability directory for delegation between agents of one Pritha instance:
// the user-reviewed enrollment store, descriptor projection, and the
// caller-facing discover/describe. Everything here reads, except the admin
// enrollment write. Declared, verified and available stay separate facts:
// - declared: the enrollment record the user reviewed;
// - verified: derived each time from the catalog, the Outcome-pinned protected
//   verifier and result readiness;
// - available: observed from the service record and /health, never stored.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolvePrithaAgentMemoryRoot, resolvePrithaRoot, resolvePrithaStateRoot } from "../lib/paths.mjs";
import { readBoundedRegularFile } from "../lib/safe-file-read.mjs";
import { withFileLock } from "../lib/atomic-file.mjs";
import { childInteractionDefinition, childProductChecks, observeChildRuntime } from "../lib/child-interaction.mjs";
import { agentInstanceKey, readAgentCatalog, readCatalogArtifact } from "../agents-mother/identity.mjs";
import { contractCommunication } from "../agents-mother/communication.mjs";
import {
  SCHEMAS, CommunicationContractError, canonicalJson, computeDescriptorRevision, parseDocument, peerError,
  peerErrorDocument, validateAgainstSchema,
} from "./contracts.mjs";

export const AVAILABILITY_VALID_MS = 30000;
export const MAX_CANDIDATES = 3;
const MAX_ENROLLMENTS = 512;
const ENROLLMENT_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.json$/;
const COMMIT = /^[a-f0-9]{40}$/;
const sha256 = text => createHash("sha256").update(text).digest("hex");

/** Admin refusal with a fixed message and an identifier reason. */
export class CommunicationDirectoryError extends Error {
  constructor(reason, detail = {}) {
    super("The capability enrollment was refused.");
    this.name = "CommunicationDirectoryError";
    this.code = "communication_enrollment_refused";
    this.reason = reason;
    Object.assign(this, detail);
  }
}
const refuse = (reason, detail) => { throw new CommunicationDirectoryError(reason, detail); };

function context(options = {}) {
  const root = path.resolve(options.root || resolvePrithaRoot());
  const stateRoot = resolvePrithaStateRoot({ ...options, root });
  return { root, stateRoot, ...(options.agentParent ? { agentParent: options.agentParent } : {}), ...(options.memoryRoot ? { memoryRoot: options.memoryRoot } : {}) };
}
const catalogFor = ctx => readAgentCatalog({ ...ctx, fresh: true });
const isoNow = options => new Date(options.now ?? Date.now()).toISOString();

export function enrollmentDirectory(options = {}) {
  const ctx = context(options);
  return path.join(ctx.memoryRoot || resolvePrithaAgentMemoryRoot(ctx), "communication", "enrollments");
}

/** The one catalog agent a capability may belong to: an authored identity of
 * this instance with a project inside the agent parent. Legacy and conflicting
 * identities never qualify. */
function identifiedAgent(catalog, agentId) {
  const matches = catalog.agents.filter(agent => typeof agentId === "string" && agent.agentId === agentId);
  if (matches.length !== 1) return { issue: "agent-not-found" };
  const [agent] = matches;
  if (agent.identityStatus !== "identified") return { issue: `identity-${agent.identityStatus}` };
  if (agent.instanceKey !== catalog.instanceKey) return { issue: "foreign-instance" };
  if (!agent.projectPath) return { issue: "project-unavailable" };
  return { agent };
}

/** Current product evidence, chosen like the agent card's interaction: the
 * first approved Outcome whose pinned verifier is the file in the project. */
function productEvidence(agent, ctx) {
  const contract = agent.artifacts.find(item => item.path === agent.contractSource);
  if (contract?.type !== "agent-contract" || contract.fm?.status !== "accepted") return { issue: "contract-not-accepted" };
  const contractText = readCatalogArtifact(agent, contract.path, ctx);
  if (!contractText) return { issue: "contract-unavailable" };
  const outcomes = agent.artifacts.filter(item => item.type === "agent-outcome-spec" && item.fm?.status === "approved");
  let changed = false;
  for (const outcome of outcomes) {
    const outcomeText = readCatalogArtifact(agent, outcome.path, ctx);
    let product, definition;
    try {
      product = childProductChecks(agent.projectPath, outcomeText);
      definition = product && childInteractionDefinition(agent.projectPath, outcomeText);
    } catch (error) {
      if (error.code === "agent_verification_changed") { changed = true; continue; }
      return { issue: "verifier-unreadable" };
    }
    if (!definition) continue;
    const successful = product.checks.http.filter(check => (check.expected_status ?? 200) === 200);
    return {
      communication: contractCommunication(contractText),
      contract_revision: `sha256:${sha256(contractText)}`,
      evidence_revision: `sha256:${product.verifierSha256}`,
      route: definition.path,
      routes: [...new Set(successful.map(check => check.path))],
      examples: successful.filter(check => check.path === definition.path).map(check => ({ input: check.input_json, output: check.expected_json })),
    };
  }
  return { issue: changed ? "verifier-changed" : "verifier-unavailable" };
}

const sameJson = (left, right) => { try { return canonicalJson(left) === canonicalJson(right); } catch { return false; } };

/** Protected product examples for preparing a private registration proposal. A proposal grants nothing. */
export function registrationProducts(options, { agentId, exclude } = {}) {
  const ctx = context(options);
  const catalog = catalogFor(ctx);
  const products = [];
  for (const agent of catalog.agents) {
    if ((agentId && agent.agentId !== agentId) || agent.agentId === exclude || identifiedAgent(catalog, agent.agentId).issue) continue;
    const evidence = productEvidence(agent, ctx);
    if (evidence.issue || evidence.routes.length !== 1 || !evidence.examples.length) continue;
    if (evidence.communication && !["provider", "both"].includes(evidence.communication.mode)) continue;
    products.push({ agentId: agent.agentId, name: agent.name, mission: agent.mission, ...evidence });
  }
  return products;
}

/** Checks a user-reviewed declaration against the agent's identity and its
 * protected verifier and returns the record to store. Writes nothing. */
export function planEnrollment(portable, options = {}) {
  const ctx = context(options);
  const catalog = catalogFor(ctx);
  const found = identifiedAgent(catalog, portable?.agent_id);
  if (found.issue) refuse(found.issue);
  const evidence = productEvidence(found.agent, ctx);
  if (evidence.issue) refuse(evidence.issue);
  // The agent's own Contract may speak about communication. Without the
  // section, or with it not enabled, the agent is a legacy one and this
  // user-reviewed enrollment is the whole declaration. An enabled section must
  // agree with it: only a provider is bound, and only for the capability the
  // Contract names. A client, a discovery-only agent and an enabled section
  // that Contract validation refuses are never bound as a provider.
  const declared = evidence.communication;
  if (declared && declared.mode !== "disabled") {
    if (declared.mode !== "provider" && declared.mode !== "both") refuse("contract-role");
    if (declared.provides !== portable?.capability_id) refuse("contract-capability");
  }
  if (evidence.routes.length !== 1) refuse("multiple-routes");
  let record;
  try {
    record = parseDocument("enrollment", {
      schema: SCHEMAS.enrollment, agent_id: portable.agent_id, instance_key: catalog.instanceKey, portable,
      binding: { route: evidence.route }, contract_revision: evidence.contract_revision, evidence_revision: evidence.evidence_revision,
      reviewed_by: "user", enrolled_at: isoNow(options),
    });
  } catch (error) {
    if (error instanceof CommunicationContractError) refuse("declaration-invalid", { path: error.path, keyword: error.keyword });
    throw error;
  }
  // Every successful protected example must fit the declaration, and the
  // declared example must be one of them, so the schema describes what the
  // verified product actually does.
  for (const [index, example] of evidence.examples.entries()) {
    if (validateAgainstSchema(record.portable.input_schema, example.input).length || validateAgainstSchema(record.portable.output_schema, example.output).length) refuse("protected-example-invalid", { example: index });
    if (Buffer.byteLength(canonicalJson(example.input)) > record.portable.limits.max_input_bytes || Buffer.byteLength(canonicalJson(example.output)) > record.portable.limits.max_output_bytes) refuse("protected-example-too-large", { example: index });
  }
  if (!evidence.examples.some(example => sameJson(example.input, record.portable.example.input) && sameJson(example.output, record.portable.example.output))) refuse("example-not-protected");
  return { record, projectPath: found.agent.projectPath };
}

/** Stores a planned record (mode 0600, atomic publication). Replacing an existing
 * enrollment needs `replace: true`. Admin operation only. */
export function writeEnrollment(record, options = {}) {
  const value = parseDocument("enrollment", record);
  const directory = enrollmentDirectory(options);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(directory).isSymbolicLink()) refuse("enrollment-store-unsafe");
  const { capability_id, capability_version } = value.portable;
  const major = capability_version.split(".")[0];
  return withFileLock(path.join(directory, ".reference-" + sha256(capability_id + "@" + major)), () => {
    if (options.requireCompatibleInterface) {
      const { records, issues } = readEnrollments(options);
      if (issues.length) refuse("enrollment-store-unavailable");
      for (const { portable } of records) {
        if (portable.capability_id !== capability_id || portable.capability_version.split(".")[0] !== major) continue;
        if (!sameJson({ ...portable, agent_id: value.agent_id }, value.portable)) refuse("reference-conflict");
      }
    }
    return publishEnrollment(directory, value, options.replace === true);
  });
}

function publishEnrollment(directory, value, replace) {
  const file = path.join(directory, `${value.agent_id}.json`);
  let exists = false;
  try { exists = Boolean(fs.lstatSync(file)); } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (exists && !replace) refuse("enrollment-exists");
  const temporary = path.join(directory, `.${value.agent_id}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  try {
    if (replace) fs.renameSync(temporary, file);
    else fs.linkSync(temporary, file); // An overlapping approval cannot replace a different declaration.
  } catch (error) {
    if (error.code === "EEXIST") refuse("enrollment-exists");
    throw error;
  } finally { fs.rmSync(temporary, { force: true }); }
  return file;
}

export function enrollCapability(portable, options = {}) {
  const plan = planEnrollment(portable, options);
  return { ...plan, file: writeEnrollment(plan.record, options) };
}

/** Valid enrollments of this instance. Foreign, unsafe or invalid files are
 * reported as issues and never used. */
export function readEnrollments(options = {}) {
  const ctx = context(options);
  const directory = enrollmentDirectory(ctx);
  const instanceKey = agentInstanceKey(ctx.stateRoot);
  const records = [], issues = [];
  let entries;
  try {
    if (fs.lstatSync(directory).isSymbolicLink()) return { records, issues: [{ code: "enrollment-store-unsafe" }] };
    entries = fs.readdirSync(directory, { withFileTypes: true }).filter(entry => !entry.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    if (error.code === "ENOENT") return { records, issues };
    throw error;
  }
  if (entries.length > MAX_ENROLLMENTS) return { records, issues: [{ code: "enrollment-limit-exceeded" }] };
  for (const entry of entries) {
    if (!ENROLLMENT_FILE.test(entry.name)) { issues.push({ file: entry.name, code: "enrollment-name-invalid" }); continue; }
    let record;
    try { record = parseDocument("enrollment", readBoundedRegularFile(path.join(directory, entry.name), { maxBytes: 65536, allowedRoots: [directory] }).text); }
    catch (error) { issues.push({ file: entry.name, code: error instanceof CommunicationContractError ? "enrollment-invalid" : "enrollment-unsafe" }); continue; }
    if (`${record.agent_id}.json` !== entry.name) { issues.push({ file: entry.name, code: "enrollment-name-mismatch" }); continue; }
    if (record.instance_key !== instanceKey) { issues.push({ file: entry.name, code: "foreign-instance" }); continue; }
    records.push(record);
  }
  return { records, issues };
}

const bindingRef = (instanceKey, record, projectPath) =>
  `binding:${createHash("sha256").update([instanceKey, record.agent_id, record.portable.capability_id, projectPath, record.binding.route].join("\n")).digest("base64url").slice(0, 32)}`;

// The host supplies the readiness reader as `options.readiness(agent, ctx)`: the
// CLI its synchronous one, the Control Center its asynchronous one, which runs
// outside the server process. This module imports neither, so the server
// bundle stays free of the factory's verification code. Without a reader
// nothing counts as verified.
const defaultReadiness = () => ({ verification: { status: "unknown", reason: "readiness-reader-missing" } });
const defaultRuntime = projectPath => observeChildRuntime(projectPath);

/** Builds the full host descriptor of one enrollment, or an issue when the
 * agent's identity no longer qualifies. Availability is excluded from the
 * descriptor revision, so a grant pin survives restarts. */
async function project(record, catalog, ctx, options) {
  const found = identifiedAgent(catalog, record.agent_id);
  if (found.issue) return { issue: found.issue };
  const { agent } = found;
  const current = productEvidence(agent, ctx);
  let reason = current.issue || null;
  if (!reason && current.contract_revision !== record.contract_revision) reason = "contract-changed";
  if (!reason && current.evidence_revision !== record.evidence_revision) reason = "verifier-changed";
  if (!reason && current.route !== record.binding.route) reason = "route-changed";
  const readiness = reason ? null : await (options.readiness || defaultReadiness)(agent, ctx);
  const head = readiness?.verification?.head;
  const updatedAt = readiness?.run?.updatedAt ? new Date(readiness.run.updatedAt) : null;
  let status = "unverified", implementation = null, verifiedAt = null;
  if (reason || readiness?.verification?.status === "stale") { status = "stale"; reason ||= readiness?.verification?.reason || "verification-stale"; }
  else if (readiness?.verification?.status === "verified" && COMMIT.test(head || "") && updatedAt && Number.isFinite(updatedAt.getTime())) {
    status = "verified"; implementation = head; verifiedAt = updatedAt.toISOString();
  } else reason = readiness?.verification?.reason || "verification-missing";
  const runtime = await (options.observeRuntime || defaultRuntime)(agent.projectPath);
  const descriptor = {
    schema: SCHEMAS.descriptor,
    portable: record.portable,
    evidence: {
      contract_revision: current.contract_revision || record.contract_revision,
      implementation_revision: implementation,
      evidence_revision: current.evidence_revision || null,
      verified_at: verifiedAt,
      status,
    },
    availability: { state: runtime?.state === "running" ? "running" : "unavailable", observed_at: isoNow(options), valid_for_ms: AVAILABILITY_VALID_MS },
    binding_ref: bindingRef(catalog.instanceKey, record, agent.projectPath),
    descriptor_revision: "",
  };
  descriptor.descriptor_revision = computeDescriptorRevision(descriptor);
  return { descriptor: parseDocument("descriptor", descriptor), reason: status === "verified" ? null : reason, projectPath: agent.projectPath, route: record.binding.route };
}

/** What a caller may see: the binding reference resolves only on the host. */
export function publicDescriptor(descriptor) {
  const { binding_ref: _binding, ...visible } = descriptor;
  return visible;
}

/** Admin view: every enrollment with its three states kept apart. */
export async function listCapabilities(options = {}) {
  const ctx = context(options);
  const catalog = catalogFor(ctx);
  const { records, issues } = readEnrollments(ctx);
  const rows = [];
  for (const record of records) {
    const projected = await project(record, catalog, ctx, options);
    rows.push(projected.issue
      ? { agent_id: record.agent_id, capability_id: record.portable.capability_id, declared: true, excluded: projected.issue, evidence: null, availability: null, descriptor_revision: null }
      : { agent_id: record.agent_id, capability_id: record.portable.capability_id, declared: true, excluded: null,
        evidence: { status: projected.descriptor.evidence.status, reason: projected.reason }, availability: projected.descriptor.availability.state,
        descriptor_revision: projected.descriptor.descriptor_revision });
  }
  return { rows, issues };
}

/** Host-only: the project and route behind a binding reference. */
export async function resolveBinding(reference, options = {}) {
  const ctx = context(options);
  const catalog = catalogFor(ctx);
  for (const record of readEnrollments(ctx).records) {
    const found = identifiedAgent(catalog, record.agent_id);
    if (!found.issue && bindingRef(catalog.instanceKey, record, found.agent.projectPath) === reference) return { agent_id: record.agent_id, projectPath: found.agent.projectPath, route: record.binding.route };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Caller-facing operations. `caller_agent_id` comes from the host (peer
// token), never from the child's request body.

const AGENT_ID = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$" };
const CAPABILITY_ID = { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}(\\.[a-z][a-z0-9-]{0,62}){0,4}$" };
const MAJOR = { type: "integer", minimum: 0, maximum: 999999 };
const DISCOVER_QUERY = {
  type: "object", additionalProperties: false, required: ["caller_agent_id", "capability_id", "version_major"],
  properties: {
    caller_agent_id: AGENT_ID, capability_id: CAPABILITY_ID, version_major: MAJOR,
    data_categories: { type: "array", maxItems: 8, uniqueItems: true, items: { type: "string", pattern: "^[a-z][a-z0-9-]{0,63}$" } },
    goal: { type: "string", maxLength: 1000 },
    input_sample: { type: "object" },
  },
};
const DESCRIBE_QUERY = {
  type: "object", additionalProperties: false, required: ["caller_agent_id", "agent_id", "capability_id", "version_major"],
  properties: { caller_agent_id: AGENT_ID, agent_id: AGENT_ID, capability_id: CAPABILITY_ID, version_major: MAJOR, descriptor_revision: { type: "string", pattern: "^sha256:[a-f0-9]{64}$" } },
};

function validQuery(schema, query) {
  const [first] = validateAgainstSchema(schema, query);
  if (first) throw peerError("peer_input_invalid", first.keyword === "additionalProperties" ? "unknown_field" : `invalid:${first.path.slice(1).replaceAll("/", ".") || "query"}`);
  return query;
}

/** Grants usable at `now`: well-formed, issued, unexpired and not revoked. */
export function activeGrants(grants, now) {
  const at = Date.parse(now);
  const valid = [];
  for (const grant of Array.isArray(grants) ? grants : []) {
    let parsed;
    try { parsed = parseDocument("grant", grant); } catch { continue; }
    if (parsed.revoked_at === null && Date.parse(parsed.issued_at) <= at && at < Date.parse(parsed.expires_at)) valid.push(parsed);
  }
  return valid;
}

/** What a stored grant is at `now`: `revoked`, `active`, `not_yet_valid` or `expired`. */
export function grantState(grant, now) {
  if (grant.revoked_at) return "revoked";
  if (activeGrants([grant], now).length) return "active";
  return Date.parse(grant.expires_at) <= Date.parse(now) ? "expired" : "not_yet_valid";
}

const major = version => Number(version.split(".")[0]);
const words = text => new Set(String(text || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
const noMatch = () => ({ candidates: [], error: peerErrorDocument("peer_no_match") });

/** Structured filters first (grant, version, data policy, input schema,
 * verified evidence pinned by the grant); free text only orders survivors.
 * Without a matching grant the result is the same empty answer as for a
 * capability that does not exist. */
export async function discoverCapabilities(query, options = {}) {
  const q = validQuery(DISCOVER_QUERY, query);
  const now = isoNow(options);
  const wanted = q.data_categories || [];
  const grants = activeGrants(options.grants, now).filter(grant => grant.caller_agent_id === q.caller_agent_id && grant.capability_id === q.capability_id
    && grant.version_major === q.version_major && wanted.every(category => grant.data_categories.includes(category)));
  if (!grants.length) return noMatch();
  const ctx = context(options);
  const catalog = catalogFor(ctx);
  const enrollments = new Map(readEnrollments(ctx).records.map(record => [record.agent_id, record]));
  const candidates = [];
  for (const grant of grants) {
    const record = enrollments.get(grant.provider_agent_id);
    if (!record || candidates.some(item => item.portable.agent_id === record.agent_id)) continue;
    const { portable } = record;
    if (portable.capability_id !== q.capability_id || major(portable.capability_version) !== q.version_major) continue;
    if (!grant.data_categories.every(category => portable.data_categories.includes(category))) continue;
    if (q.input_sample && validateAgainstSchema(portable.input_schema, q.input_sample).length) continue;
    const projected = await project(record, catalog, ctx, options);
    if (projected.issue || projected.descriptor.evidence.status !== "verified" || projected.descriptor.descriptor_revision !== grant.pinned_descriptor_revision) continue;
    candidates.push(projected.descriptor);
  }
  if (!candidates.length) return noMatch();
  const goal = words(q.goal);
  const score = descriptor => [...words(descriptor.portable.summary)].filter(word => goal.has(word)).length;
  candidates.sort((a, b) => (a.availability.state === "running" ? 0 : 1) - (b.availability.state === "running" ? 0 : 1)
    || score(b) - score(a) || a.portable.agent_id.localeCompare(b.portable.agent_id));
  return { candidates: candidates.slice(0, MAX_CANDIDATES).map(publicDescriptor) };
}

/** One provider's current descriptor, for a caller holding an active grant.
 * A caller that names a revision gets `peer_evidence_stale` if it changed. */
export async function describeCapability(query, options = {}) {
  const q = validQuery(DESCRIBE_QUERY, query);
  const grants = activeGrants(options.grants, isoNow(options)).filter(grant => grant.caller_agent_id === q.caller_agent_id
    && grant.provider_agent_id === q.agent_id && grant.capability_id === q.capability_id);
  if (!grants.length) throw peerError("peer_no_match");
  const ctx = context(options);
  const record = readEnrollments(ctx).records.find(item => item.agent_id === q.agent_id && item.portable.capability_id === q.capability_id);
  if (!record) throw peerError("peer_no_match");
  const grant = grants.find(item => item.version_major === q.version_major);
  if (!grant || major(record.portable.capability_version) !== q.version_major) throw peerError("peer_version_mismatch");
  const projected = await project(record, catalogFor(ctx), ctx, options);
  if (projected.issue) throw peerError("peer_no_match");
  const { descriptor } = projected;
  if (q.descriptor_revision && q.descriptor_revision !== descriptor.descriptor_revision) throw peerError("peer_evidence_stale");
  return { descriptor: publicDescriptor(descriptor), pinned: descriptor.descriptor_revision === grant.pinned_descriptor_revision };
}

// ---------------------------------------------------------------------------
// Host-side helpers for admission (policy.mjs). Never returned to a caller.

/** The full host descriptor (with binding reference) of one enrolled
 * capability, or `{ issue }` when it is not enrolled or its identity no longer
 * qualifies. */
export async function hostDescriptor(agentId, capabilityId, options = {}) {
  const ctx = context(options);
  const record = readEnrollments(ctx).records.find(item => item.agent_id === agentId && item.portable.capability_id === capabilityId);
  if (!record) return { issue: "not-enrolled" };
  return project(record, catalogFor(ctx), ctx, options);
}

/** Text of the accepted Contract of one catalog agent whose identity qualifies, else null. */
function acceptedContractOf(catalog, agentId, ctx) {
  const found = identifiedAgent(catalog, agentId);
  if (found.issue) return null;
  const contract = found.agent.artifacts.find(item => item.path === found.agent.contractSource);
  if (contract?.type !== "agent-contract" || contract.fm?.status !== "accepted") return null;
  return readCatalogArtifact(found.agent, contract.path, ctx) || null;
}

/** Text of the agent's accepted Contract when its identity qualifies, else null. */
function acceptedContractText(agentId, options = {}) {
  const ctx = context(options);
  return acceptedContractOf(catalogFor(ctx), agentId, ctx);
}

const COMMUNICATION_MODES = ["client", "provider", "both", "discovery-only"];

/** `sha256:<hex>` of the agent's accepted Contract when its identity
 * qualifies, else null. A peer token is bound to this value. */
export function acceptedContractRevision(agentId, options = {}) {
  const text = acceptedContractText(agentId, options);
  return text ? `sha256:${sha256(text)}` : null;
}

/** The communication role the accepted Contract declares in its A2A section:
 * `client`, `provider`, `both` or `discovery-only`; null when the Contract is
 * not accepted, has no such section, does not enable it, or enables it with a
 * field that Contract validation refuses. A Contract without the section is a
 * legacy agent, and nothing is activated for it. Only `client` and `both` may
 * delegate (see `callerEligibility`). */
export function contractCommunicationMode(agentId, options = {}) {
  const text = acceptedContractText(agentId, options);
  if (!text) return null;
  const mode = contractCommunication(text)?.mode;
  return COMMUNICATION_MODES.includes(mode) ? mode : null;
}

/** The same reading for every agent of the instance with one catalog read:
 * agent ID → `{ mode, consumes, provides }` for each agent whose accepted
 * Contract declares a role, as `contractCommunicationMode` would report it.
 * An agent without a role has no entry. */
export function contractCommunicationRoles(options = {}) {
  const ctx = context(options);
  const catalog = catalogFor(ctx);
  const roles = new Map();
  for (const agent of catalog.agents) {
    // A Contract that is not accepted has no text here, which reads as a Contract without the section.
    const declared = contractCommunication(acceptedContractOf(catalog, agent.agentId, ctx));
    if (COMMUNICATION_MODES.includes(declared?.mode)) roles.set(agent.agentId, { mode: declared.mode, consumes: [...declared.consumes], provides: declared.provides ?? null });
  }
  return roles;
}
