---
id: 2026-11-11-agent-family-communication-assessment
type: assessment
status: draft
created: 2026-11-11
updated: 2026-11-11
topics: [agent-communication, agent-family, delegation, swarm, multi-agent-systems, capability-discovery]
tools: [Pritha, A2A Protocol, MCP, JSON Schema]
agent_platforms: [Pritha, Codex-native agents, external agents]
model_context: runtime-independent architecture; model-bound evaluations
runtime_environment: [local, CLI, service, external runtime]
config_surfaces: [agent-contract, agent-outcome-spec, AGENTS.md, Agent Card, private registry]
portability: adapter-needed
sources:
  - 03_reviews/2026-11-11-agent-communication-source-map.md
  - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
  - 04_standards/agent-team-operating-model.md
  - 04_standards/child-agent-identity.md
  - 04_standards/agent-minimal-core-extension-surface.md
related:
  intakes:
    - 00_inbox/texts/2026-11-11-agent-family-communication.md
  signals:
    - 01_sources/signals/2026-11-11-agent-family-communication-signal.md
  reviews:
    - 03_reviews/2026-11-11-agent-communication-source-map.md
    - 03_reviews/2026-07-02-a2a-protocol-child-agent-communication-review.md
  briefs:
    - 02_briefs/2026-11-11-pritha-family-communication-architecture.md
  standards:
    - 04_standards/agent-a2a-interoperability.md
    - 04_standards/agent-untrusted-input-security.md
  decisions:
    - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
supersedes: []
superseded_by: []
source_published: see source map
source_updated: see source map
source_version: research snapshot 2026-11-11; local checkout 5670b44
retrieved: 2026-11-11
verified: 2026-11-11
freshness_status: current
temporal_status: version-bound
valid_for: design discussion before a bounded communication pilot
recommendation: experiment
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self, governance]
subject:
  kind: assessment
  id: pritha-agent-family-communication
privacy: public
retention: durable
review_status: draft
confidence: medium
---

# Assessment: семейная коммуникация и коллективная работа агентов

Рекомендация — спроектировать и затем проверить опциональный слой связи
с первым сценарием **«агент поручает узкую задачу специалисту»**. Обсуждается
рой и командная работа; экономическая отдача не является отдельной темой
исследования. Стоимость остается одной из метрик выбора архитектуры.

Это исследование и proposal для обсуждения. Runtime, scaffold templates,
accepted contracts и production не изменены. Готовность работающего
коммуникатора не заявляется.

## Что уже есть в Pritha

Проверены curated memory retrieval, исходные стандарты, решения, шаблоны и
поиск по исполняемым файлам checkout `5670b44`.

| Существующая часть | Наблюдение | Отношение нового материала |
| --- | --- | --- |
| Решение от 2026-07-02 об A2A | Accepted: опциональный модуль, private-direct по умолчанию, explicit contract selection | **confirms**; новая семья не включает сеть всем автоматически |
| Agent A2A Interoperability | Draft с discovery, auth, task/memory policy и readiness | **refines**: требуется компактный каталог capabilities и свежесть сведений |
| Agent project contract | Уже содержит раздел A2A, selected skills и consumed/provided peers | **refines**: нужен исполняемый capability/delegation contract, а не ещё одна параллельная анкета |
| Team operating model | Уже требует durable handoff, owner/lease, verifier, atomic claim, recovery | **confirms**; общение сообщениями не заменяет durable task record |
| Identity catalog | Стабильный authored agent_id, строгий instance ownership, registry как проекция | **confirms**; внешних peers нельзя объединять по имени или пути |
| Minimal core | Модульность и progressive discovery; тяжелые компоненты выбираются контрактом | **confirms**; полный список семьи в каждом prompt не нужен |
| Код A2A | В поиске по scripts/interfaces/tests нет реализации A2A task endpoint/client; совпадения agent-card относятся к UI | Ограниченный вывод по проверенному checkout, не аудит всех внешних child runtimes |

Главный пробел — связать декларации с обнаружением подходящего исполнителя,
проверкой допуска, запуском в выбранном runtime и наблюдаемым результатом.
Сведения о здоровье проекта, право выполнить действие и качество результата
должны оставаться разными фактами.

Проверка Good State Alignment выполнена для communication/research/memory.
Новые knowledge artifacts согласованы с сохранением optional A2A, privacy,
instance isolation и отдельных approval/acceptance gates. Промоция draft
архитектуры в стандарт в этой работе не выполняется.

## Из каких отдельных задач состоит коммуникация

| Слой | Вопрос | Предлагаемая минимальная форма |
| --- | --- | --- |
| Идентичность | Кто этот агент и кто за него отвечает? | Стабильный ID, owner/trust domain, local binding |
| Обнаружение | Кто решает такую подзадачу? | Поиск по типизированным capabilities в разрешенном каталоге |
| Семантика | Что именно заказывается? | Версия capability, вход/выход, ограничения, критерий результата |
| Допуск | Может ли этот отправитель заказать это действие? | Проверка на стороне получателя и отдельный grant |
| Доставка | Дошла ли заявка; не повторилась ли она? | A2A adapter, receipt, idempotency, timeout/reconciliation |
| Исполнение | Какая очередь/runtime выполняет работу? | Адаптер к существующему admission/executor получателя |
| Координация | Кто делит работу, разрешает конфликты и собирает ответ? | Инициатор задачи; Pritha или временный координатор по необходимости |
| Проверка | Можно ли использовать полученный результат? | Schema, evidence, verifier, отдельная приемка |

«Коммуникатор» здесь — небольшая программная граница и правила работы,
а не обязательный новый LLM-агент. Семья — долговременное объединение известных
агентов. Команда — временный набор участников конкретной задачи. Рой — один
из способов динамически формировать и координировать такую команду.

## Выбор протоколов

Основной кандидат для самостоятельных peer agents — A2A. Для вызова узкой
операции через уже доступный tool surface допустим MCP, а для простой
детерминированной функции — обычный API/CLI. Протокол и topology независимы:
A2A может обслуживать как supervisor, так и прямую связь peers.

В актуальном MCP есть Tasks extension; поэтому выбор A2A нельзя объяснять
только тем, что работа долгая. Важно, моделируется ли другая сторона как
самостоятельный агент со своим task contract или как предоставляемый tool.
Сравнение основано на [A2A](https://a2a-protocol.org/latest/specification/) и
[MCP Tasks](https://modelcontextprotocol.io/extensions/tasks/overview).

Agent Communication Protocol BeeAI уже объединён с A2A. Agent Client Protocol
с той же аббревиатурой ACP относится к editor/agent interaction. AG-UI относится
к интерфейсу пользователя. ANP заслуживает наблюдения для открытой федерации,
но добавляет лишние для первого приватного пилота компоненты. Версии и
первоисточники перечислены в [карте источников](2026-11-11-agent-communication-source-map.md).

Нижний транспорт не решает организационную задачу: HTTP переносит запросы,
SSE сообщает прогресс, broker переносит события. Ни один из них не выбирает
верификатор и не решает, кому разрешено тратить общий бюджет. Для первого
пилота нет основания добавлять Kafka, Redis, NATS или отдельный orchestration
framework только ради названия «рой».

## Сравнение способов коллективной работы

| Схема | Полезна когда | Цена и главный риск | Pritha fit |
| --- | --- | --- | --- |
| Один агент + tools/skills | Контекст и инструменты помещаются; задача короткая | Мало организационных затрат; возможен tool/context sprawl | Контрольный baseline |
| Агент вызывает специалиста и получает результат | Есть повторно используемая узкая компетенция | Зависимость от доступности и качества специалиста | **Первый пилот** |
| Handoff | Другой агент должен стать текущим владельцем диалога | Нужно точно передать ответственность и право отвечать пользователю | Позже, по отдельному сценарию |
| Supervisor / orchestrator-workers | Задача естественно распадается на части | Задержка и стоимость координатора, потеря деталей при сжатии | Следующая ступень |
| DAG / pipeline | Зависимости и последовательность известны заранее | Больше описания процесса, меньше свободы | Хорош для повторяемых цепочек |
| Общая доска задач с claim/lease | Много независимых элементов и общий проверяемый результат | Конфликты записей, потеря lease, интеграция результатов | Узкий эксперимент позже |
| Peer mesh / динамический рой | Специалисты могут найти неизвестную заранее зависимость | Циклы делегирования, fan-out, размытая ответственность | Только с ограничениями и измерениями |
| Debate / voting | Нужны независимые альтернативы или критика | Коррелированные ошибки, ложный консенсус | Дополнительная проверка, не универсальный executor |

Эти паттерны представлены в документации
[LangChain](https://docs.langchain.com/oss/python/langchain/multi-agent),
[Microsoft Agent Framework](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/)
и [Google ADK](https://adk.dev/workflows/). Их существование не является
основанием переводить на соответствующий framework уже работающую Pritha.

Полностью связанная направленная сеть из N агентов имеет до N×(N−1)
потенциальных направлений общения. Это подсчет возможных связей, не прогноз
фактических сообщений. Поиск специалиста по задаче и ограничение fan-out
оставляют реальную кооперацию разреженной.

## Что показывают результаты, а что остаётся мнением

Эмпирические работы поддерживают осторожную гипотезу: команда полезна, когда
добавляет независимый контекст, специализацию или параллелизм, а расходы
согласования ниже полученного выигрыша. Результат одной конфигурации не
предсказывает результат другой модели или другого типа задач.

[Scaling Agent Systems v3](https://arxiv.org/abs/2512.08296v3) изучает 260
конфигураций и отмечает насыщение выигрыша, overhead и распространение ошибок.
Числа ранней версии из поисковой выдачи нельзя выдавать за актуальные выводы.
[MAST v3](https://arxiv.org/abs/2503.13657v3) полезен как перечень причин сбоев:
дизайн, рассогласование, проверка. Свежая работа
[Communication Failures v1](https://arxiv.org/abs/2610.32060v1) исследует
неудачные траектории и предупреждает о проблемах восстановления и консенсуса;
общую долю неудач она не устанавливает.

Наш инженерный вывод: независимые результаты сначала стоит фиксировать,
потом сравнивать; сохранять обоснованное несогласие и проверять evidence.
Количество согласных агентов само по себе не является доказательством.

Vendor case studies показывают применимость, но не измеряют наш эффект.
[Research system Anthropic](https://www.anthropic.com/research/multi-agent-research-system)
и [компилятор с параллельными агентами](https://www.anthropic.com/research/building-c-compiler)
относятся к конкретным моделям, задачам и harness. Они не обосновывают
неограниченный фоновый рой в Pritha.

## Делегировать, переиспользовать skill или дублировать

Делегировать разумно, когда у специалиста есть отдельный набор инструментов,
поддерживаемая компетенция, проверяемый интерфейс и несколько потребителей.
Например, генератор отчета заказывает извлечение таблицы из документа у
специалиста, получает структурированный результат и проверяет его.

Общий skill/library лучше, когда нужна одинаковая процедура без собственной
автономии и состояния. Локальный fallback оправдан, когда работа должна
продолжаться offline, latency критична или данные нельзя передавать соседу.
Fallback должен быть явным; незаметная замена эксперта слабой общей моделью
искажает обещанное качество. «Избежать любого дублирования» не является
самостоятельной целью.

## Знание о семье и внешние изменения

Агенту полезно знать доступные возможности и правила обращения. Копировать
в него внутреннюю память всех родственников не нужно. Каталог должен
возвращать только разрешенную проекцию: кто, что делает, вход/выход, ограничения,
свежесть проверки, доступность и способ получить подробный contract.

Три состояния необходимо разделить: capability **заявлена**, capability
**проверена**, endpoint **доступен сейчас**. Все три могут различаться.
Измененный снаружи агент остается тем же агентом, но прежние доказательства
качества не автоматически действуют для нового кода или схемы.

Для внешнего участника нужен reviewed enrollment с identity binding и
доступными capabilities. Происхождение (создан Pritha / присоединен) —
сведения о lineage; доверие задается отдельно. Публичная Agent Card и родство
не дают разрешения на вызов, доступ к памяти или передоверие.

## Проверяемый пилот

Выбрать одного caller, одного specialist, одну capability и фиксированный
формат результата. Сначала fixtures и детерминированный adapter; model-backed
исполнение — в следующем согласованном шаге. Сравнить с выполнением тем же
caller без делегирования на одинаковых входах, критериях и бюджете.

Оценивать: долю результатов, прошедших verifier; полное время; токены/стоимость
на успешный результат с учетом неудачных попыток; число обращений к человеку;
качество recovery; правильность выбора специалиста. Отдельно оценить
долгосрочную пользу переиспользования и цену обслуживания зависимости.

Нужны негативные сценарии: неизвестный peer, измененная capability, таймаут
после фактического принятия задачи, повтор сообщения, рестарт получателя,
отмена, превышение бюджета, подмена артефакта и инструкция внутри результата
«вызови другой tool». Эти испытания проверяют границу доверия и recovery,
а не способность двух моделей поговорить.

## Экспертная оценка

Оценки являются редакционными суждениями, не benchmark scores.

| Измерение | 0–5 | Обоснование |
| --- | --- | --- |
| Programming relevance | 5 | Типизированные границы, версии, retries и admission непосредственно относятся к реализации |
| Agent engineering / agent fit | 5 | Связывает specialization, context, delegation и verification |
| Novelty для Pritha | 3 | A2A уже выбран концептуально; семейный discovery/lifecycle слой расширяет его |
| Practicality | 4 | Узкий пилот реалистичен; всеобщая федерация существенно сложнее |
| Leverage | 4 | Повторное использование специалиста потенциально снижает дублирование |
| Evidence | 4 | Есть primary specs и исследования; собственного измерения пока нет |
| Freshness | 4 | Проверены текущие версии; часть live docs не имеет точной даты |
| Temporal context | 4 | Версии протокола, SDK и исследований разделены |
| Risk | 3 | Новые права, данные и распределенные отказы; ограничиваются модулем и Trials |

- **Programming:** сделать один adapter к admission/runtime, не параллельный исполнитель.
- **Agent Engineering:** краткий discovery и self-contained delegation brief; память доменов остается раздельной.
- **DX:** единый contract vocabulary и небольшая проекция capabilities; меньше новых обязательных полей.
- **Security:** полномочия проверяются кодом получателя, а не текстом сообщения или обещанием соседнего агента.
- **Evidence:** спецификация подтверждает формат, запуск подтверждает interoperabilty, Trials подтверждают outcome; это три разные проверки.
- **Product Pragmatism:** первым должен заработать понятный заказ специалисту, включая ошибку и возврат результата.

## Pritha / Agents Mother fit

**experiment**. Ориентировочная сложность узкого локального пилота — средняя;
операционная сложность сильно зависит от наличия подходящих runtime entrypoints.
Для always-on federation она высокая. Сроки до выбора реальных двух агентов
и их adapters не оцениваются.

Новое знание **confirms/refines** июльское решение, а не supersedes его.
Ни один действующий стандарт не объявляется устаревшим целиком. Июльские
SDK snapshots остаются историческими; при реализации использовать новую
версионную проверку. Следующий артефакт — обсуждение
[архитектурного proposal](../02_briefs/2026-11-11-pritha-family-communication-architecture.md),
затем отдельный согласованный план ограниченного пилота.
