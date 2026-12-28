import { canonicalHash } from './contracts.mjs';
import { CommunicationDirectoryError, acceptedContractRevision, contractCommunicationRoles, readEnrollments } from './directory.mjs';
import { enrollmentPlan, reviewedEnrollment, runCommunicationCommand } from './cli.mjs';
import { catalogNames, readReadiness, referenceOf, registrationSuggestions, sharedInterfaces, verifiedRegistrationHead } from './registration-suggestions.mjs';

const lockOf = value => 'sha256:' + canonicalHash(value);
const changed = () => Object.assign(new Error('Refresh the recommendations to review the current plan.'), { code: 'recommendation_changed' });
const grantArgs = (caller, portable) => ['grant', '--caller', caller, '--provider', portable.agent_id,
  '--capability', portable.capability_id, '--major', portable.capability_version.split('.')[0],
  '--categories', portable.data_categories.join(','), '--max-reserved-tokens', '1000', '--valid-days', '1'];

async function registrationReview(scope, product) {
  const head = await verifiedRegistrationHead(scope, product.agent);
  if (!head) return null;
  let plan;
  try { ({ plan } = enrollmentPlan({ ...scope, nowMs: Date.now() }, product.portable)); }
  catch (error) { if (error instanceof CommunicationDirectoryError) return null; throw error; }
  if (plan.replaces_existing) return null;
  return { kind: 'register', agent: product.agent, name: product.name, reference: referenceOf(product.portable),
    route: plan.route, declaration: product.portable, reviewLock: lockOf([plan.plan_lock, head]),
    planLock: plan.plan_lock };
}

async function connectionReview(scope, caller, provider) {
  const portable = provider.portable;
  const args = grantArgs(caller, portable);
  const { result, exitCode } = await runCommunicationCommand(args, { ...scope, readiness: scope.readiness ?? readReadiness, print: () => {} });
  const plan = result.plan;
  if (exitCode || plan.provider.evidence !== 'verified' || plan.existing_active_grants.length) return null;
  const callerRevision = acceptedContractRevision(caller, scope);
  if (!callerRevision) return null;
  return { kind: 'connect', agent: portable.agent_id, caller, reference: referenceOf(portable),
    summary: portable.summary, terms: plan.terms, callerRevision, planLock: plan.plan_lock, reviewLock: lockOf([plan.plan_lock, callerRevision]) };
}

/** Generate owner-only plans from current Contracts, protected examples and grants. Nothing is provisioned on read. */
async function currentPlans(scope, focus, selection) {
  const roles = contractCommunicationRoles(scope);
  const enrolled = readEnrollments(scope).records;
  const interfaces = sharedInterfaces(enrolled);
  const products = selection?.kind === 'connect' ? [] : registrationSuggestions(scope,
    selection ? { agentId: selection.agent } : {});
  const requested = new Set(roles.get(focus)?.consumes);
  const offers = [];
  for (const product of products) {
    if (focus && product.agent !== focus && !requested.has(referenceOf(product.portable))) continue;
    const review = await registrationReview(scope, product);
    if (review) {
      const callers = [...roles].filter(([caller, role]) => caller !== product.agent &&
        ['client', 'both'].includes(role.mode) && role.consumes.includes(review.reference)).map(([caller]) => caller);
      offers.push({ ...review, callers });
    }
  }
  if (selection?.kind === 'register') return offers;
  for (const [caller, role] of roles) {
    if (!['client', 'both'].includes(role.mode) || (selection && caller !== selection.caller)) continue;
    for (const provider of enrolled) {
      if (caller === provider.agent_id || (focus && focus !== caller && focus !== provider.agent_id)) continue;
      if (selection && selection.agent !== provider.agent_id) continue;
      const ref = referenceOf(provider.portable);
      if (!role.consumes.includes(ref) || !interfaces.get(ref)) continue;
      const review = await connectionReview(scope, caller, provider);
      if (review) offers.push(review);
    }
  }
  return offers;
}

export async function ownerRecommendations(scope, focus) {
  const plans = await currentPlans(scope, focus);
  if (!plans.length) return [];
  const names = catalogNames(scope);
  return plans.map(({ planLock, callerRevision, ...offer }) => offer.kind === 'register'
    ? { ...offer, callers: offer.callers.map(agent => ({ agent, name: names.get(agent) ?? agent })) }
    : { ...offer, name: names.get(offer.agent) ?? offer.agent, callerName: names.get(offer.caller) ?? offer.caller });
}

/** Invoked only by the authenticated owner route after an explicit confirmation. */
export async function confirmRecommendation(scope, selection) {
  const offers = await currentPlans(scope, null, selection);
  const offer = offers.find(row => row.reviewLock === selection.lock);
  if (!offer) throw changed();
  if (offer.kind === 'register') {
    const { applied } = reviewedEnrollment({ ...scope, nowMs: Date.now(), requireCompatibleInterface: true }, offer.declaration,
      { yes: true, 'reviewed-by': 'user', 'plan-lock': offer.planLock }, true);
    return { applied };
  }
  const provider = readEnrollments(scope).records.find(row => row.agent_id === offer.agent);
  if (!provider) throw changed();
  const args = [...grantArgs(offer.caller, provider.portable), '--plan-lock', offer.planLock, '--approved-by', 'user', '--yes'];
  const { result, exitCode } = await runCommunicationCommand(args, { ...scope, reviewedCallerRevision: offer.callerRevision,
    readiness: scope.readiness ?? readReadiness, print: () => {} });
  if (exitCode) throw changed();
  return { applied: result.applied };
}
