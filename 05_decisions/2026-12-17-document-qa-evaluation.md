---
id: 2026-12-17-document-qa-evaluation
type: decision
status: accepted
created: 2026-12-17
updated: 2026-12-17
topics: [agent-evals, document-grounded-answers, abstention, regression-testing]
tools: [Pritha, Python]
sources:
  - 03_reviews/2026-12-17-public-standards-qa-experiment.md
  - 03_reviews/2026-12-17-public-standards-qa-astra-codex.md
  - https://github.com/google/agents-cli/blob/v1.18.0/docs/src/guide/evaluation.md
related:
  reviews:
    - 03_reviews/2026-12-17-public-standards-qa-experiment.md
    - 03_reviews/2026-12-17-public-standards-qa-astra-codex.md
  standards:
    - 04_standards/agent-feedback-sensors-and-evaluation-loops.md
  workflows:
    - 07_workflows/agent-sensor-and-eval-design.md
supersedes: []
superseded_by: []
freshness_status: current
source_published: 2026-12-17
source_updated: 2026-12-17
source_version: Pritha v0.2.0 public standards evaluation and Google Agents CLI v1.18.0 evaluation guide
retrieved: 2026-12-17
verified: 2026-12-17
valid_for: comparing agents whose job is to answer from a specified document corpus
temporal_status: current
memory_domain: governance
memory_domains: [governance, agent-building-knowledge, pritha-self]
subject: {kind: decision, id: document-qa-evaluation}
privacy: public
retention: durable
review_status: accepted
confidence: high
---

# Compare document QA agents using saved answers

Pritha adopts separate generation, grading and case-by-case comparison for agents that answer from documents. Give each version the same questions and evidence, including questions whose requested detail is absent. Save each original final answer once per trial. Review its meaning, structured status and citation against a versioned rubric. Report which cases improved or regressed alongside the totals. The [evaluation workflow](../07_workflows/agent-sensor-and-eval-design.md#document-grounded-answer-comparisons) gives the procedure and commands.

The public standards experiment shows why the individual cases matter. On Qwen, both prompts scored 8/14. Prompt B correctly distinguished two MCP connector states on Q06 and lost the readable abstention on Q07. Regenerating answers whenever a score changes would mix sampling variation with changes to the grading. Keeping eligible final answers permits independent review and offline recalculation. It costs storage and reviewer time, so use public or synthetic cases when source material cannot be retained. [Qwen experiment](../03_reviews/2026-12-17-public-standards-qa-experiment.md)

**Prompt A is the reference for the 14 public-standards cases on Astra 6.3 at `max` through Codex.** A and B each passed all eight answerable cases and all six abstention cases. B added an instruction and showed no gain on this set. Keep the 14 questions for regression checks. Revisit B on previously unseen questions and repeated trials before adopting it more broadly. Each child's contract still determines its runtime and acceptance criteria. [Astra comparison](../03_reviews/2026-12-17-public-standards-qa-astra-codex.md)
