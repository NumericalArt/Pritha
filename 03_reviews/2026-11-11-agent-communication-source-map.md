---
id: 2026-11-11-agent-communication-source-map
type: review
status: draft
created: 2026-11-11
updated: 2026-11-11
topics: [agent-communication, a2a, mcp, agent-discovery, multi-agent-systems, swarm, evaluation]
tools: [A2A Protocol, MCP, OpenAI Agents SDK, Google ADK, LangGraph, Microsoft Agent Framework, CrewAI]
agent_platforms: [Pritha, heterogeneous agents]
model_context: mixed; empirical results are model-bound
runtime_environment: [local, server, cross-runtime]
config_surfaces: [agent-contract, agent-outcome-spec, Agent Card, communication adapter]
portability: adapter-needed
sources:
  - https://a2a-protocol.org/latest/specification/
  - https://github.com/a2aproject/A2A/releases/tag/v1.0.1
  - https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning
  - https://arxiv.org/abs/2512.08296v3
  - https://arxiv.org/abs/2503.13657v3
  - https://arxiv.org/abs/2610.32060v1
related:
  reviews:
    - 03_reviews/2026-11-11-agent-family-communication-assessment.md
  briefs:
    - 02_briefs/2026-11-11-pritha-family-communication-architecture.md
  standards:
    - 04_standards/agent-a2a-interoperability.md
supersedes: []
superseded_by: []
source_published: mixed; dates per source below
source_updated: mixed; unknown where not established
source_version: 27 source cards; versions and limitations below
retrieved: 2026-11-11
verified: 2026-11-11
freshness_status: current
temporal_status: version-bound
valid_for: architecture discussion; not an installation or scaffold evidence lock
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, source-material]
subject:
  kind: review
  id: agent-communication-primary-evidence
privacy: public
retention: durable
review_status: draft
confidence: medium
---

# Карта первичных источников: коммуникация и команды агентов

Проверено 11 ноября 2026 года. Карта содержит 27 карточек источников:
спецификации, документацию авторов и исследовательские работы. Это широкий
инженерный обзор, а не исчерпывающий систематический обзор литературы.
Репозитории читались как документация; код не устанавливался и не запускался.

Для всех карточек `retrieved` и `verified` — 2026-11-11. Если дата обновления
не опубликована или не установлена, она обозначена как неизвестная. Дата
чтения не подменяет дату выпуска. Нормативная спецификация подтверждает
семантику протокола, README — заявление разработчика о реализации, а benchmark
— результат в конкретных условиях. Эти уровни доказательности различаются.

## Протоколы, обнаружение и совместимость

| ID | Первичный источник и версия | Что установлено | Ограничение / значение для Pritha |
| --- | --- | --- | --- |
| S01 | [A2A specification](https://a2a-protocol.org/latest/specification/), линия 1.0; latest является подвижной страницей | Agent Card, Message, Task, Artifact; JSON-RPC, HTTP+JSON и gRPC bindings. Send Message лишь MAY быть идемпотентным. | Budget, приемка результата и подавление повторных побочных эффектов требуют политики приложения. Wire version использует major.minor, например 1.0. |
| S02 | [A2A v1.0.1](https://github.com/a2aproject/A2A/releases/tag/v1.0.1); release notes 2026-05-26, опубликован 2026-05-28 | На проверенной странице releases это последний стабильный релиз спецификации. | Не путать версию документа 1.0.1, wire protocol 1.0 и версии SDK. Roadmap не равен released functionality. |
| S03 | [A2A Agent Discovery](https://a2a-protocol.org/latest/topics/agent-discovery/); docs линии 1.0, дата обновления неизвестна | Предусмотрены well-known URI, curated registry и private/direct configuration. | A2A задаёт карточку, но не предоставляет готовый семейный каталог, ranking или автоматическое доверие. |
| S04 | [A2A Life of a Task](https://a2a-protocol.org/latest/topics/life-of-a-task/); docs линии 1.0, дата обновления неизвестна | Короткий обмен может вернуть Message; отслеживаемая работа — Task. Завершённая Task не перезапускается; уточнение создаёт новую задачу. | contextId связывает взаимодействия, но не заменяет собственную модель общего результата, зависимостей и приемки. |
| S05 | [A2A JS SDK README на v1.3.0](https://github.com/a2aproject/a2a-js/blob/v1.3.0/README.md), [релиз 2026-09-29](https://github.com/a2aproject/a2a-js/releases/tag/v1.3.0) | Официальный TypeScript/JavaScript SDK заявляет A2A 1.0 и три транспорта; релиз добавляет database-backed task/push stores. | Подходит для рассмотрения в Node/TypeScript Pritha. Совместимость здесь документальная, не проверенная нашим запуском. In-memory storage теряет состояние при рестарте. |
| S06 | [A2A Python SDK README на v1.3.0](https://github.com/a2aproject/a2a-python/blob/v1.3.0/README.md), [релиз 2026-10-27](https://github.com/a2aproject/a2a-python/releases/tag/v1.3.0) | Заявлена поддержка A2A 1.0 client/server через JSON-RPC, HTTP+JSON и gRPC; 0.3 через compatibility mode. | Кандидат для Python child agents. Нужны pin, review выбранного пакета и cross-language smoke на этапе реализации. |
| S07 | [MCP Versioning](https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning); текущая revision 2026-07-28 | MCP использует датированные версии; актуальная документация описывает per-request negotiation и server/discover. | Нельзя автоматически переносить handshake и схемы из старых материалов 2025 года. Для существующего Pritha адаптера нужна отдельная проверка поддерживаемой revision. |
| S08 | [MCP Tasks extension](https://modelcontextprotocol.io/extensions/tasks/overview); текущая extension documentation, дата обновления неизвестна | Для долгой операции есть durable handle, polling, input requests и получение результата после reconnect. | Неверно утверждать, что MCP принципиально не умеет долгие задачи. Наличие extension в документации не доказывает поддержку конкретным клиентом. |
| S09 | [Agent Communication Protocol / BeeAI](https://agentcommunicationprotocol.dev/introduction/welcome); страница о переходе в A2A, дата обновления неизвестна | Проект прямо сообщает, что ACP стал частью A2A. | Не выбирать его как независимую новую основу рядом с A2A без особой причины. Исторические REST/stateful идеи полезны для сравнения. |
| S10 | [Agent Client Protocol](https://agentclientprotocol.com/get-started/introduction); v1 Latest, v2 Draft в текущей навигации, дата обновления неизвестна | Другой ACP: взаимодействие редактора/IDE с coding agent. | Он может быть адаптером запуска/управления coding agent, но не подменяет семейную discovery/task policy. |
| S11 | [AG-UI](https://docs.ag-ui.com/introduction); live overview, версия и дата обновления не установлены | Протокол событий между агентным backend и пользовательским интерфейсом. | Отдельная ось от A2A. Нужен только при соответствующем UI, не для каждой межагентской задачи. |
| S12 | [ANP Getting Started](https://agent-network-protocol.com/docs/anp-getting-started-guide); specification set 1.2 | DID-based identity, discovery, messaging и federation. Документация отдельно отмечает draft/candidate части и различие document/wire versions. | Интересен для открытых сетей. Для небольшой доверенной семьи пока watch: больше identity/operations сложности; спецификация не доказывает внедрение SDK. |

## Реализации командной работы

Эти системы иллюстрируют паттерны. Они не являются автоматически выбранными
зависимостями Pritha, и их внутренние агенты не обязательно являются
самостоятельными проектами с долгой жизнью.

| ID | Первичный источник и временной контекст | Полезный паттерн | Ограничение |
| --- | --- | --- | --- |
| S13 | [OpenAI: agent runtime options](https://developers.openai.com/api/docs/guides/agents#compare-agent-runtime-options); live docs, версия/дата обновления не опубликована | SDK выполняется внутри приложения; deployment, storage, approvals и runtime integration остаются в приложении. | SDK orchestration и коммуникация независимых сервисов — разные решения. |
| S14 | [OpenAI: multi-agent ownership](https://developers.openai.com/cookbook/examples/agents_sdk/migrate-from-claude-agent-sdk/readme#what-you-migrate); live cookbook, дата обновления неизвестна | agent.as_tool сохраняет контроль у вызывающего; handoff передает управление специалисту. | Нельзя считать delegation и handoff одной семантикой. Пример не является планом миграции Pritha. |
| S15 | [LangChain multi-agent](https://docs.langchain.com/oss/python/langchain/multi-agent); live docs, package pin не выбран | Subagents, handoffs, skills, router, custom workflow; центральна селекция контекста. | Табличные token/call comparisons являются примерами конкретной схемы, а не универсальным ускорением. LangGraph полезен для явных графов и состояния. |
| S16 | [Google ADK workflows](https://adk.dev/workflows/), [collaborative workflows](https://adk.dev/workflows/collaboration/); live docs, package pin не выбран | Последовательные/параллельные/циклические workflows, routing; режимы взаимодействия задают возврат контроля и возможность параллелизма. | Нельзя переносить runtime semantics только по одинаковому слову agent. |
| S17 | [Microsoft Agent Framework orchestration](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/); обновлено 2026-08-25 | Sequential, concurrent, handoff, group chat, Magentic manager; есть human-in-the-loop. | Это каталог вариантов координации, не доказательство пользы каждого для Pritha. |
| S18 | [CrewAI Processes](https://docs.crewai.com/v1.15.39/en/concepts/processes); docs v1.15.39, дата публикации не установлена | Sequential и hierarchical процессы; manager отвечает за распределение и проверку. | Удобная ролевая модель не решает сама по себе доверие между независимыми владельцами и runtimes. |

## Эмпирика, ограничения и стоимость

| ID | Источник и версия | Наблюдение авторов | Как интерпретировать |
| --- | --- | --- | --- |
| S19 | [Anthropic: Building effective agents](https://www.anthropic.com/research/building-effective-agents), опубликовано 2024-12-19 | Простые composable patterns; routing, parallelization, orchestrator-workers, evaluator-optimizer. | Концептуальная база. Сама страница предупреждает об изменении tooling с 2024 года; это не актуальный SDK manual. |
| S20 | [Anthropic: multi-agent research system](https://www.anthropic.com/research/multi-agent-research-system), 2025-06-13 | Внутренний research eval: Opus 4 + Sonnet 4 subagents показал +90.2% к single Opus 4; multi-agent расходовал около 15× токенов относительно обычных chats. | Разные baseline для качества и токенов. Нельзя говорить «15× дороже одного агента», обещать такой выигрыш Pritha или переносить его на модели 2026 года. |
| S21 | [Anthropic: C compiler with agent teams](https://www.anthropic.com/research/building-c-compiler), 2026-02-05 | Автор описывает 16 агентов, почти 2000 сессий, около $20 000 API costs, общий код и task locks без orchestration agent. | Демонстрация возможности и важности проверочной среды, не controlled ROI study. Не заимствовать бесконечный цикл запуска и permission bypass из экспериментального harness. |
| S22 | [Towards a Science of Scaling Agent Systems, v3](https://arxiv.org/abs/2512.08296v3); первая версия 2025-12-09, revision 2026-04-08 | 260 конфигураций, шесть benchmarks, пять архитектур и три семейства моделей. Отмечены saturation, tool overhead и распространение ошибок без централизованной проверки. | В поисковых сниппетах и ранних пересказах остаются 180 конфигураций и более резкие числа. Для выводов здесь использована v3; это экспериментальные зависимости, не законы для любой команды. |
| S23 | [Why Do Multi-Agent LLM Systems Fail?, v3](https://arxiv.org/abs/2503.13657v3); 2025-03-17, revision 2025-10-26 | MAST: 14 типов сбоев; дизайн системы, рассогласование агентов, проверка задачи. Корпус 1600+ traces из семи frameworks, ручная разработка таксономии на 150 traces. | Полезная таксономия для Trials. Нельзя выводить из выбранного корпуса общий процент неудач всех MAS. |
| S24 | [Understanding Communication Failures in Multi-Agent LLM Systems, v1](https://arxiv.org/abs/2610.32060v1), 2026-10-23 | Анализ 3211 неудачных многораундовых trajectories: проблемы исправления ошибок и консенсуса, подавление правильного меньшинства. | Свежий preprint, выборка именно неудачных запусков. Не оценивает общую вероятность успеха; полезен для сохранения разногласий и проверки evidence. |

## Авторизация и трассировка

| ID | Источник и версия | Полезная основа | Ограничение |
| --- | --- | --- | --- |
| S25 | [IETF RFC 8693](https://www.rfc-editor.org/rfc/rfc8693), 2020 | OAuth token exchange различает delegation и impersonation. | Для внешней федерации можно сохранить исходного инициатора и исполнителя. Сам токен не определяет политику Pritha и не дает неограниченного права передоверия. |
| S26 | [W3C Trace Context](https://www.w3.org/TR/trace-context/), Recommendation 2021-11-23 | Стандарт переноса trace context между сервисами. | Trace ID помогает связать исполнение, но не является доказательством полномочий, качества или приемки результата. |
| S27 | [OpenTelemetry GenAI migration notice](https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-agent-spans/), [текущий репозиторий](https://github.com/open-telemetry/semantic-conventions-genai); просмотрено 2026-11-11 | Прежняя страница сообщает о переносе GenAI semantic conventions в отдельный репозиторий. | Конкретные agent span attributes и maturity не фиксировались. Перед реализацией выбрать точную revision; в v0 достаточно своих стабильных task/parent/trace identifiers. |

## Что из этого следует, а что остаётся гипотезой

Подтверждено: протоколы и SDK уже позволяют обмениваться задачами между
разными runtimes; несколько распространённых схем координации доступны;
эмпирические выигрыши зависят от задачи, контекста, модели и проверок.

Наше архитектурное предложение: применить это к небольшому приватному
каталогу семьи, добровольно выбранному communication module и делегированию
по конкретным capabilities. Польза, допустимые бюджеты и размер команды для
Pritha пока не измерены. Документ не разрешает установку зависимостей,
включение сервисов, сетевое открытие агентов или изменение accepted contracts.

Существенные пробелы для следующей фазы: реальные два peer workflows,
конкретные runtime adapters, schema/pin/conformance выбранного SDK,
authentication deployment, retention, испытания сбоев и equal-budget baseline.
