// Public product slices. Git object IDs identify both the input parent and the positive control.
const port = 'scripts/agents-mother/scaffold/api-process.mjs';
const cli = 'scripts/lib/cli-args.mjs';
const archive = 'scripts/lib/memory-document-drop.mjs';
const budget = 'interfaces/control-center/src/lib/codex-chat/budget-intent.ts';

export const tasks = {
  port: {
    fix: '50fb2b3014ea2839f47add79fbb89013355c131c',
    files: [port], context: ['scripts/lib/redaction.mjs', 'scripts/lib/slug.mjs', 'scripts/lib/date.mjs'],
    goal: 'Honor a named HTTP port without an explicit default in the Pritha API process scaffold.',
    trials: [
      'apiProcessPortConfiguration must trim a bare uppercase NAME_PORT and use that exact variable with port 3000.',
      'Retain existing assignment discovery, numeric validation (1 through 65535) and uppercase agent-slug fallback for missing or non-single bare declarations.',
      'apiProcessManifest must propagate the chosen name to both command allowlists and use the selected port in the health URL. Preserve manifest and scaffold generation behavior.',
    ],
    demo: ['With agent Tiny Echo and a bare CUSTOM_PORT show port 3000 and CUSTOM_PORT on the start and stop allowlists.', 'Show the health URL for CUSTOM_PORT = 4127 without starting a service.'],
  },
  archive: {
    fix: '12efa8fc8b5f4632aee836ec72f935b6f6cb0078',
    files: [archive], context: [],
    goal: 'Implement the self-test helpers for a document-count drop after archiving a removed agent.',
    trials: [
      'Export archivedMemoryDocumentsSince(stateRoot, since). Count moves only from archive/agents/<directory>/manifest.json where status equals removed and removedAt is strictly after since. Count kind memory with a from ending in .md.',
      'An absent archive, invalid since, unreadable/invalid manifest or unrelated move explains zero documents. Continue past a broken manifest.',
      'Export documentDropFinding(previousDocuments, currentDocuments, archived). Return null on equal or increasing counts. A fully explained drop returns kind warning, severity warning, id document-count-drop-archived. An unexplained drop returns kind regression, severity critical, id document-count-drop.',
      'Provide a message with both counts. In a partially explained regression include "only N were moved to the agent archive".',
    ],
    demo: ['Count eligible Markdown moves since a previous self-test.', 'Compare a drop of 4 documents explained by 4 archived moves with a drop of 5 explained by 2.'],
  },
  cli: {
    fix: '7025bfd449e976944332048c39ce44ad3446a929',
    files: [cli, 'scripts/setup.mjs', 'scripts/control-center-health.mjs'], context: [],
    goal: 'Extract the two actual long-option parsers from setup and control-center-health while preserving their different CLI contracts.',
    trials: [
      'Export parseLongArgs and parseLongArgsWithEquals from scripts/lib/cli-args.mjs. Retain all semantics of both original parsers, including positional _, flags, separated values, repeated keys and negative values.',
      'Only the equals-aware parser splits --key=value at the first equals sign. Preserve empty values and additional equals signs in inline values.',
      'Replace the local parser in scripts/setup.mjs with the shared plain export. Replace the local parser in scripts/control-center-health.mjs with the shared equals-aware export. Use the shared functions at the original call sites. Preserve other code. Do not execute setup or operational health.',
    ],
    demo: ['Feed both parsers ["target","--json","--name","child","--budget=5","--count","-1"]. Show that their handling of --budget=5 remains distinct.'],
  },
  budget: {
    fix: '7c7f1720cb3ded7426a858432a4ba92624aa846e',
    files: [budget], context: [],
    goal: 'Implement the pure TypeScript classifier for a direct, explicit Russian or English request to change this task’s Goal budget.',
    trials: [
      'Export BudgetIntent and parseBudgetIntent(value: string). Return {kind:"goal_budget",mode:"add"|"set",tokens:number,resume:boolean} only for a complete direct task-budget command. Normalize whitespace including NBSP, case, and final punctuation.',
      'Support “Добавь 100 000 токенов к бюджету этой задачи”, “Добавь к бюджету задачи ещё 100 000 токенов”, “Увеличь бюджет этой задачи на 250_000 токенов”, “Установи бюджет текущей задачи до 500.000 токенов”, “Подними бюджет Goal до 1,000,000 токенов”, “Add another 100,000 tokens to this task budget”, and “Set this task budget to 500000 tokens”. Only an explicit suffix и продолжай or and continue/resume sets resume true.',
      'An apparent budget instruction with missing/wrong scope (build or account), mixed commands, malformed, nonpositive, inconsistent grouping or non-safe-integer amount returns {kind:"clarification",message:<nonempty string>}. A separator must consistently group triples. Do not interpret decimals or scientific notation as a grant.',
      'Quoted, forwarded or fenced input, questions, ordinary feature requests and non-budget text return {kind:"none"}. Only classify text. No budget mutation or service access.',
    ],
    demo: ['Compare an add with explicit continuation, a set without continuation, an account-limit instruction and a quoted command.'],
  },
};

export function planFor(id, fingerprint) {
  const task = tasks[id];
  return {
    spec_id: 'pritha-replay-' + id, agent_slug: 'pritha-replay', contract_fingerprint: fingerprint,
    semantic_lock: fingerprint, interaction_mode: 'local-module',
    trials: task.trials.map((statement, index) => ({
      id: id + '-' + (index + 1), kind: 'automated', statement, covers: task.files, thenExitCode: 0,
    })),
    demo: task.demo,
  };
}
