---
id: 2026-11-11-agent-family-communication-signal
type: signal
status: refined
created: 2026-11-11
updated: 2026-11-11
topics: [agent-family, agent-communication, a2a, delegation, swarm, evaluation]
tools: [Pritha, A2A Protocol, MCP]
sources:
  - 00_inbox/texts/2026-11-11-agent-family-communication.md
  - 03_reviews/2026-11-11-agent-communication-source-map.md
related:
  intakes:
    - 00_inbox/texts/2026-11-11-agent-family-communication.md
  assessments:
    - 03_reviews/2026-11-11-agent-family-communication-assessment.md
  briefs:
    - 02_briefs/2026-11-11-pritha-family-communication-architecture.md
  standards:
    - 04_standards/agent-a2a-interoperability.md
    - 04_standards/agent-team-operating-model.md
generated_from:
  - 00_inbox/texts/2026-11-11-agent-family-communication.md
signal_quality: high
extraction_mode: codex-assisted
refinement_status: codex-refined
harness: 07_workflows/prompts/signal-extraction-harness.md
supersedes: []
superseded_by: []
source_published: see linked primary source map
source_updated: see linked primary source map
source_version: A2A 1.0; MCP 2026-07-28; research revisions in source map
retrieved: 2026-11-11
verified: 2026-11-11
freshness_status: current
temporal_status: version-bound
memory_domain: source-material
memory_domains: [source-material, agent-building-knowledge]
subject:
  kind: signal
  id: agent-family-communication
privacy: public
retention: source-purged
review_status: draft
confidence: medium
---

# Signal: компактная кооперация самостоятельных агентов

## Core signal

Знание о существовании и здоровье агента не обеспечивает делегирование.
Нужны отдельно capability discovery, допуск, durable задача и проверяемый
результат. Первый полезный сценарий — один caller и один узкий specialist.

## Technical details

- A2A задает межагентскую границу; MCP может предоставлять инструменты caller.
- Семейный каталог содержит разрешенные descriptions, а не общую private память.
- Версия capability, проверенность результата и доступность endpoint различаются.
- Peer communication может обходиться без LLM-посредничества родительского агента.
- Повторы и потеря ответа требуют task receipt, deduplication и reconciliation.
- Результат исполнителя проходит проверку заказчика; consensus не заменяет evidence.

## Agent design implications

Опциональный communication module расширяет существующий A2A раздел контракта.
Короткая инструкция объясняет, как найти помощь; подробные schemas подгружаются
по необходимости. Прежние identity, approvals, runtime admission и Outcome
Trials сохраняются. Происхождение агента не дает автоматических полномочий.

## Candidate rules

Начать с bounded delegation внутри активной задачи. Общий бюджет не размножается
по потомкам. Новые permissions требуют нового решения. Изменения агента извне
обновляют descriptor и могут обесценить прежние evidence. Доступность наблюдается
с временной меткой; «всегда знать всё» без observer не обещается.

## Noise removed

Исключены популярность, количество агентов и термин «рой» как самостоятельные
аргументы внедрения. Первичные спецификации отделены от vendor cases и
исследований на отдельных benchmarks.

## Verification required

Реальная пара агентов, одна capability, runtime adapter, auth, schema versions,
failure Trials и сравнение с single-agent baseline. Документ не является
подтверждением готовности работающей связи.

## Codex refinement notes

Подтверждает и уточняет прежнее optional-A2A решение; не заменяет его.
Refinement выполнен в текущем Codex-сеансе без внешней LLM-обработки.

## Source links

- `03_reviews/2026-11-11-agent-communication-source-map.md`
- `03_reviews/2026-11-11-agent-family-communication-assessment.md`
- `02_briefs/2026-11-11-pritha-family-communication-architecture.md`
