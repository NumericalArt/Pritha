// The design choice in a Contract is independent of the operator's runtime grant.
export const dictionaryName = /^[a-z][a-z0-9-]{0,47}$/;
export const agentIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
// The sk- prefix is already masked by the shared host and child redactors.
export const tokenPattern = /^sk-pritha-fm1-([a-f0-9]{64})-[a-f0-9]{64}$/;
export const roles = ['reader', 'contributor', 'curator'];

export function familyError(code, status = 400, currentRevision) {
  return Object.assign(new Error(code), { code, status, currentRevision });
}

export function familySelection(mode = 'off', dictionary, role) {
  if (mode === 'off' && !dictionary && !role) return null;
  if (!['create', 'reuse'].includes(mode) || typeof dictionary !== 'string'
      || !dictionaryName.test(dictionary) || !roles.includes(role)) {
    throw familyError('family_selection_invalid');
  }
  return { mode, dictionary, role };
}

export function familyGrantInstructions(data) {
  if (!data.familyMemory) return {};
  return { familyMemory: { ...data.familyMemory, grantReviewCommand: 'node scripts/pritha.mjs family-memory grant --agent ' + data.agentId } };
}

export function renderFamilySelection(selection, explicitlyOff = false) {
  if (explicitlyOff && !selection) return '\n## Shared family memory\n\n- Dictionary decision: off\n';
  if (!selection) return '';
  return '\n## Shared family memory\n\n- Dictionary decision: ' + selection.mode
    + '\n- Dictionary name: ' + selection.dictionary + '\n- Dictionary role: ' + selection.role + '\n';
}

export function readFamilySelection(text) {
  const sections = text.replaceAll('\r\n', '\n').split(/^## /m).slice(1)
    .filter(section => section.startsWith('Shared family memory\n'));
  if (!sections.length) return null;
  if (sections.length === 1 && /^Shared family memory\n\s*- Dictionary decision: off\s*$/.test(sections[0])) return null;
  const match = /^Shared family memory\n\s*- Dictionary decision: (\S+)\n- Dictionary name: (\S+)\n- Dictionary role: (\S+)\s*$/.exec(sections[0]);
  if (!match || sections.length !== 1) throw familyError('family_selection_invalid');
  return familySelection(match[1], match[2], match[3]);
}
