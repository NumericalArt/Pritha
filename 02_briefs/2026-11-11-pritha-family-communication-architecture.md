---
id: 2026-11-11-pritha-family-communication-architecture
type: brief
status: draft
created: 2026-11-11
updated: 2026-11-11
topics: [agent-family, agent-communication, capability-discovery, delegation, a2a, contracts]
tools: [Pritha, A2A Protocol, MCP, JSON Schema]
agent_platforms: [Pritha, Codex-native agents, external agents]
model_context: model-independent boundary; model-specific routing evals required
runtime_environment: [local, CLI, service, external runtime]
config_surfaces: [agent-contract, agent-outcome-spec, AGENTS.md, manifests, private registry]
portability: adapter-needed
sources:
  - 03_reviews/2026-11-11-agent-communication-source-map.md
  - 03_reviews/2026-11-11-agent-family-communication-assessment.md
  - 04_standards/child-agent-identity.md
  - 04_standards/agent-team-operating-model.md
  - 05_decisions/2026-07-02-a2a-optional-child-agent-communication-layer.md
related:
  reviews:
    - 03_reviews/2026-11-11-agent-family-communication-assessment.md
    - 03_reviews/2026-11-11-agent-communication-source-map.md
  standards:
    - 04_standards/agent-a2a-interoperability.md
    - 04_standards/agent-minimal-core-extension-surface.md
    - 04_standards/child-agent-identity.md
    - 04_standards/agent-result-type.md
  workflows:
    - 07_workflows/agents-mother.md
    - 07_workflows/agent-a2a-communication-selection.md
supersedes: []
superseded_by: []
source_published: see linked source map
source_updated: see linked source map
source_version: architecture proposal v0.1; Pritha checkout 5670b44
retrieved: 2026-11-11
verified: 2026-11-11
freshness_status: current
temporal_status: version-bound
valid_for: discussion; requires approved implementation scope and runtime verification
memory_domain: agent-building-knowledge
memory_domains: [agent-building-knowledge, pritha-self, governance]
subject:
  kind: brief
  id: pritha-family-communication
privacy: public
retention: durable
review_status: draft
confidence: medium
---

# Proposal: коммуникатор семьи Pritha

Версия 0.1 для обсуждения. Первый сценарий — один агент поручает узкую задачу
специалисту. Дальнейшие ступени — supervisor и ограниченная самостоятельная
сборка команды. Поля, имена операций и схемы ниже являются проектом;
их нет в действующем parser/API только потому, что они записаны здесь.

## Архитектурная идея

Сохранить существующие фабрику, identity, approvals, runtime placement и
delivery. Добавить contract-selected communication module, который дает
агенту два умения: найти разрешенную возможность и заказать проверяемый
результат через адаптер к существующему исполнителю.

Pritha ведёт состав семьи, reviewed capability descriptions и правила
участия. Она может координировать конкретную задачу, но не обязана выполнять
LLM-посредничество для каждого обращения между peers.

```mermaid
flowchart LR
  P[Pritha: создание и сопровождение] --> D[Каталог возможностей и grants]
  A[Агент-заказчик] -. поиск .-> D
  B[Агент-специалист] -. описание и версия .-> D
  A --> CA[Коммуникатор заказчика]
  CA -->|A2A: задача и task ID| CB[Коммуникатор специалиста]
  CB --> G[Локальный допуск и бюджет]
  G --> R[Существующий runtime специалиста]
  R -->|артефакт и evidence| CB
  CB --> CA
  CA --> V[Проверка результата заказчиком]
```

Логическая прямая связь не исключает технический gateway. Gateway может
обслуживать транспорт, auth и маршрутизацию без вызова модели Pritha.
Отсутствие orchestration agent также не означает отсутствие владельца задачи,
проверки полномочий или общего бюджета.

## Минимальные части

| Часть | Ответственность | Размещение |
| --- | --- | --- |
| Проекция семейного каталога | Доступные peers/capabilities и свежесть доказательств | В собственном instance state, на основе существующей identity |
| Capability descriptor | Что принимает и возвращает специалист, ограничения и версия | Reviewed declaration + private runtime binding |
| Communication adapter | Discovery, отправка, получение task state/result, отмена | Опциональный модуль выбранного агента или host gateway |
| Receiver admission | Auth, scope, resource access, budget, deduplication | Детерминированная доверенная часть получателя |
| Task projection | Связь peer task с локальным job/run и evidence | Существующий authoritative executor/store; минимальный mapping рядом |

Новая общая база знаний, новый agent framework и отдельный broker в v0 не
требуются. Если существующий runtime не дает durable ownership, его readiness
остается pending до реализации нужного адаптера. In-memory demo не считается
проверкой восстановления после рестарта.

## Что значит «знать семью»

Вместо всех контрактов, prompts и memories агент получает короткое объяснение
своего членства, правило поиска и доступ к permission-filtered каталогу.
Подробный descriptor подгружается после выбора нескольких кандидатов.

Предлагаемые уровни раскрытия:

1. Краткая инструкция: где искать помощь, когда делегировать, кто отвечает за результат.
2. Поисковая выдача: несколько подходящих capabilities, ID, краткое назначение, ограничения, freshness.
3. После выбора: точная schema, examples, version, verification requirements и invocation binding.
4. При выполнении: только необходимые данные конкретной задачи и разрешенные артефакты.

Число кандидатов, например 3, и контекстный лимит, например 1000 токенов на
описания, — параметры будущего пилота, не измеренные оптимумы. Каталог должен
уметь вернуть «подходящего доступного специалиста нет». Нельзя превращать
неуверенный semantic match в право выполнить неизвестную capability.

Короткий пример будущей инструкции:

> Если подзадача требует специализации, проверь разрешенный каталог семьи.
> Сравни вход, результат, ограничения и свежесть проверки capability.
> Делегируй в пределах текущей задачи и ее бюджета. Передай только нужные данные.
> Сохрани task ID, дождись результата и проверь evidence. За общий ответ отвечаешь ты.
> При недоступности специалиста используй только явно выбранный fallback или сообщи blocker.

Это собственный проект инструкции, не активированный skill.

## Capability descriptor

Минимально полезные сведения о возможности:

- стабильный `capability_id`, версия и короткое описание результата;
- accepted input/output schema, media types и один маленький пример;
- ограничения области применения и явно неподдерживаемые действия;
- side-effect class и допустимые категории данных;
- deadline/size/concurrency limits и политика повторов;
- verification method, evidence format, дата и ревизия последней проверки;
- readiness, observed_at и срок актуальности наблюдения;
- поддерживаемые protocol/binding versions и private endpoint reference.

A2A Agent Card — внешняя проекция выбранных возможностей. Внутренняя запись
может дополнительно содержать проверенность, ownership и policy. Эти
внутренние поля не объявляются стандартными полями A2A. Селектор capability
и structured payload должны иметь явно описанный application contract;
нельзя просто добавлять выдуманный обязательный skillId в стандартный wire API.

AgentSkill в A2A описывает предоставляемую возможность. Skill pack/SKILL.md
обучает процедуре внутри runtime. Совпадение слова skill не делает их одним
объектом и не дает права устанавливать skill pack из полученной карточки.

## Изменения на уровне создания агента

При проектировании Pritha сначала решает, действительно ли нужна автономная
компетенция внутри нового агента. Затем сравнивает три варианта: реализовать
локально, подключить общую library/skill, делегировать существующему peer.
Это расширяет обычный research этап; копирование соседних child projects
не становится начальным шагом сборки.

| Вопрос | Куда вписать после обсуждения |
| --- | --- |
| Участвует ли агент в семье и на каком уровне? | Optional communication selection: disabled / discovery-only / client / provider / both |
| Что предлагает и что потребляет? | Уже существующие A2A selected skills, consumed/provided peers; capability contracts |
| Какой каталог и какая область видимости? | A2A discovery/trust registry + membership reference |
| Может ли инициировать работу? | Delegation policy: только в текущей разрешенной задаче или отдельные approved triggers |
| Может ли специалист передоверять дальше? | Max depth/fan-out, root budget, scoped grants |
| Какие данные передаются? | Existing memory/untrusted-input policy + per-capability data scope |
| Как справляться с недоступностью и новой версией? | Task policy, fallback, compatibility/freshness rules |
| Как доказать полезный outcome? | Отдельный Outcome Spec с пользовательским journey и failure Trials |

Старые accepted Contract/Outcome, IDs, approvals, locks и verifier не
переписываются ради новых defaults. Для существующего агента связь подключается
явной ревизией/дополнением по текущему lifecycle. Неподключенный агент сохраняет
работу. Добавление discovery не должно неявно включать provider endpoint.

Пример компактной **неисполняемой** записи для обсуждения:

```yaml
communication_proposal:
  mode: client
  directory_ref: approved-family
  prefer_capabilities: [document.table-extraction.v1]
  initiation: within-authorized-task
  max_delegation_depth: 1
  budget: reserve-from-parent
  data_scope: task-minimum
  fallback: report-unavailable
```

Конкретные agent IDs, endpoint URLs и grants разрешаются локально. Они не
должны застывать в шаблоне или копироваться из другого instance.

## Пример задания специалисту

Иллюстрация использует вымышленные роли, а не утверждает наличие этих
capabilities у существующих агентов.

Агент «Отчеты» строит сводку по предоставленному документу. Он находит
«Извлечение таблиц», читает descriptor и заказывает JSON с колонками, единицами
измерения, номерами страниц и признаком неуверенного извлечения. Специалист
получает разрешенный документ, без истории разговоров и остальных файлов.
Заказчик проверяет schema, полноту и согласованность чисел, затем использует
таблицу в отчете. Ошибка распознавания остается видимой, не подменяется выдумкой.

В delegation brief нужны: цель, выбранная capability/version, входные ссылки
с hashes, ожидаемый результат, ограничения, deadline, parent task, budget
reservation, idempotency key, verifier и разрешенный data scope. Секретные
значения не передаются через model-visible payload.

## Предлагаемая поверхность для модели

Ниже роли операций, не существующие CLI-команды:

| Операция | Результат |
| --- | --- |
| Найти capability | Permission-filtered shortlist с причинами совпадения |
| Прочитать descriptor | Версия, schemas, ограничения, evidence freshness |
| Делегировать | Admission result и durable task reference либо typed rejection |
| Прочитать статус/результат | Текущее состояние, разрешенные artifacts, usage, blocker |
| Запросить отмену | Подтвержденное состояние либо cancel pending/unsupported |

MCP может предоставлять эти инструменты вызывающему агенту; A2A адаптер может
доставлять работу самостоятельному специалисту. Так внешний tool surface
caller не диктует внутренний framework specialist.

## Доставка, состояние и восстановление

1. Отправитель выбирает descriptor revision и фиксирует self-contained brief.
2. Его host резервирует долю родительского бюджета; параллельные дети не могут каждый получить весь остаток.
3. Получатель аутентифицирует peer, проверяет grant, capability, данные, limits и повторы.
4. Задание durable записывается и связывается с существующим local executor до выдачи admission receipt.
5. Повтор после потерянного ответа с тем же scoped key и payload hash возвращает прежний task; другой payload с тем же key отклоняется.
6. Timeout означает неизвестный статус доставки, пока reconciliation не установит результат. Слепой повтор побочного эффекта запрещён.
7. Receiver сообщает progress и artifact; caller проверяет результат и отдельно фиксирует acceptance.

Отображение A2A state и локального job state должно быть явным. A2A completed
не равно passed verifier, пользовательскому accepted, merge-ready или
deployment-ready. Терминальная задача не оживляется под тем же task ID;
исправление получает новую связанную задачу.

При доставке возможны повторы. Effectively-once для действия требует durable
deduplication, transactional outbox/inbox либо отдельного side-effect ledger
у получателя; «exactly once по сети» не обещается. Внешнее API без idempotency
может потребовать reconciliation или ручного решения.

Приёмник — источник истины о выполнении своей задачи. Отправитель хранит
receipt и наблюдаемую проекцию, а не конкурирующую очередь исполнения.
SSE/уведомления ускоряют отображение; durable state восстанавливается отдельно.
Cancellation — запрос, не доказательство остановки; уже выполненное действие
может требовать компенсирующего шага. Cascade cancel для потомков входит в policy.

Для offline/CLI агентов каталог различает registered, invocable-on-demand,
running, unavailable. Папка с AGENTS.md не является работающим endpoint.
Wrapper может вызвать только выбранный структурированный entrypoint через
существующий admission. Общий shell endpoint и запуск arbitrary command из
Agent Card недопустимы. Service/watchers включаются отдельно по operations policy.

## Доверие и ограниченная самостоятельность

Предложение для пилота: caller сам выбирает специалиста в рамках текущей
пользовательской задачи и заранее разрешенной capability. Дополнительный
LLM-раунд Pritha не требуется. Специалист пока не переделегирует дальше.
Самостоятельное создание новых целей вне активной задачи — другой режим
проактивности и отдельно обсуждаемое разрешение.

Дальнейшее передоверие может только сужать полномочия: пересечение исходного
grant, политики отправителя и получателя, resource scope, deadline и остатка
budget. Исходный пользователь, caller и executor сохраняются в audit.
Сообщение «мама разрешила» не является approval evidence.

Проверки выполняются вне модели: allowlist peer/capability, schema/size/media
validation, expiration/revocation, quotas, artifact access. Prompt-injection
scanner — вспомогательная мера; очищенный текст не становится доверенной
командой. Peer result не изменяет curated memory, правила доступа или tools.
Ссылки на artifacts требуют контролируемого fetch: без произвольного доступа
к внутренним адресам, local files и перенаправлениям. Ключи и полномочия
хранятся в host boundary.

На общей машине без OS isolation эти проверки не защищают от произвольного
кода с правами того же пользователя. Runtime isolation выбирается отдельно;
registry policy нельзя называть sandbox.

## Как поддерживать сведения при росте агента

Использовать существующий стабильный agent_id и private identity binding.
Отдельно версионировать implementation, capability schema, contract revision,
protocol и evidence. Изменение названия или endpoint не создает нового агента.
Для federation экспортируется reviewed opaque identity, без state-root paths
и внутренних instance keys.

После approved изменения agent publishes/exports descriptor delta. Изменения
извне обнаруживаются при явном refresh, открытии карточки или перед вызовом;
периодический watcher не включается автоматически. Возможность замечать любое
изменение мгновенно без работающего наблюдателя не обещается.

Schema breaking change требует новой capability version и проверки клиентов.
Изменение реализации с прежней schema также может сделать прежние quality
Trials устаревшими. Новые permissions никогда не наследуют старый grant молча.
Health, claimed capability и verified evidence отображаются раздельно.

Внешний агент проходит enrollment: ownership, identity binding, declaration,
auth, data policy и минимальный conformance/behavior test. До этого он candidate,
после — доступен только в явно разрешенной области. Отзыв grant прекращает
новые вызовы; поведение уже запущенных задач задается отдельно. Каталог другой
Pritha не сканируется и не объединяется автоматически.

## Память и хранение

Общие знания об архитектуре остаются authored Markdown. Live descriptors,
bindings, trust grants, receipts, queued payloads и execution logs принадлежат
выбранному external state-root; при его отсутствии действует предусмотренный
gitignored fallback. Резолверы root/state/agent-parent остаются каноническими.

Есть три разные области: личная память агента, минимальное пространство
артефактов конкретной задачи и curated знания Pritha. Доступ к одной не
открывает остальные. У task artifacts есть owner, scope, retention и удаление;
для private данных выбирается политика до первого вызова.

## Outcome и испытания

Outcome Spec выбранного пилота должен описывать наблюдаемый путь:
«заказчик находит разрешенного специалиста, делегирует, показывает состояние,
получает проверенный результат или понятную причину невозможности».
Contract описывает устройство; Outcome Spec остается отдельным документом.

| Trial | Что должно быть доказано |
| --- | --- |
| Happy path | Одна узкая capability выполнена, результат прошел независимую от исполнителя проверку |
| Нет подходящего специалиста | Честный typed blocker/fallback, без выдуманного делегирования |
| Forbidden peer/capability | Запрос отклонен до model/tool execution |
| Retry после потери ответа | Нет второго задания или второго побочного эффекта |
| Restart | Task/receipt и результат восстанавливаются в пределах выбранной retention |
| Cancel/deadline | Видна подтвержденная остановка или явно незавершенная отмена |
| Budget/fan-out | Лимит считается по дереву, reserved usage не расходуется повторно |
| Изменение capability | Несовместимость обнаружена до исполнения; evidence freshness видима |
| Malicious artifact/card | Данные не активируют tools, не расширяют grants и не записывают curated memory |
| Instance boundary | Чужой peer/path не становится доступным из-за совпадения имени |
| Старый агент без модуля | Существующий workflow и approvals сохраняют прежнее поведение |

Пилот сравнивается с single-agent baseline. Продвижение определяется качеством
проверенных результатов, временем, overhead и операционной ясностью. Успешный
транспортный smoke не является пользовательской приемкой.

## Порядок возможного внедрения

1. Обсудить этот proposal, выбрать реальных caller/specialist и capability.
2. Подготовить отдельно согласуемые Contract/Outcome изменения и небольшой набор Trials.
3. Реализовать каталог/adapter и deterministic fixtures без long-lived service.
4. Проверить реальное делегирование в выбранных runtimes, recovery и baseline.
5. После evidence добавить несколько специалистов; затем orchestration для общего результата.
6. Только при отдельном полезном сценарии — bounded peer delegation depth, временные команды и external federation.

Открытые вопросы: какая конкретная пара агентов и подзадача; какие данные можно
передавать; достаточна ли самостоятельность внутри активной задачи; что должен
видеть пользователь при ожидании/ошибке; нужен ли offline fallback; кто отвечает
за сопровождение capability. Это выбор продукта, а не предложение установить
очередной framework до обсуждения.
