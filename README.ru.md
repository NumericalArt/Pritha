# Pritha

## Скачать настольную Приту

Выберите установщик для своего компьютера. В нём уже есть Node.js и полный Control Center. Терминал, Codex и Claude для запуска не нужны.

| Компьютер | Скачать | Как открыть |
| --- | --- | --- |
| macOS 13.5+ с чипом Apple M-серии | [Прита для Apple silicon](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-mac-arm64.dmg) | Откройте DMG, перетащите Pritha в «Программы» и откройте приложение. |
| macOS 13.5+ с процессором Intel | [Прита для Intel Mac](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-mac-x64.dmg) | Откройте DMG, перетащите Pritha в «Программы» и откройте приложение. |
| Windows 10/11 x64 | [Прита для Windows](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-win-x64.exe) | Откройте установщик. Прита появится в меню «Пуск». |
| Ubuntu / Debian x64 | [Прита для Linux](https://github.com/NumericalArt/Pritha/releases/download/v0.2.0/Pritha-linux-x64.deb) | Откройте пакет в установщике программ, нажмите «Установить» и запустите Приту. |

При первом запуске откроется **Agents**. В разделе **Knowledge** введите `bootstrap` и откройте найденный документ. Поиск работает офлайн. Для переписки с моделью откройте **OpenRouter chat** и введите свой ключ OpenRouter и идентификатор модели. Для этого чата отдельные приложения не нужны. Для агентских задач в **Task Chat** и для **Voice** действуют требования выбранного провайдера.

У версии v0.2.0 для Mac и Windows пока нет сертификата издателя. При первом открытии Gatekeeper или SmartScreen может остановить запуск. [Страница выпуска](https://github.com/NumericalArt/Pritha/releases/tag/v0.2.0)

## Скачать исходники и запустить из терминала

[Скачать Приту с GitHub (ZIP)](https://github.com/NumericalArt/Pritha/archive/refs/heads/main.zip) · [канонический README](README.md)

1. Установите [Node.js 24 или новее](https://nodejs.org/en/download) на macOS или Linux.
2. Распакуйте ZIP (на macOS — двойным щелчком в Finder) и откройте терминал в папке с `package.json`.
3. Подготовьте базу и попробуйте поиск.

```sh
npm start
npm run search -- bootstrap
```

Поиск покажет фрагменты и пути к Markdown-файлам. После загрузки он работает
офлайн. Для этого режима достаточно Node.js с npm, без Git, Python, Codex, Claude
или API-ключа. Базу знаний можно читать прямо на GitHub.
[Тематические обзоры](02_briefs/) · [Стандарты](04_standards/)
Чтобы скачать конкретную ветку на GitHub, выберите её и нажмите **Code → Download ZIP**.

Для работы через Git скачайте проект этими командами и выполните те же две
команды запуска.

```sh
git clone --depth 1 https://github.com/NumericalArt/Pritha.git
cd Pritha
```

В поставке один готовый пример — Brief Desk. Новые агенты, их контракты,
реестр и рабочая история хранятся у владельца экземпляра. Для семантического
поиска, веб-интерфейса и задач с моделью выберите соответствующий профиль.
[Профили установки](START_HERE.md) · [Первый CLI-агент](docs/getting-started.ru.md) · [Пример Brief Desk](examples/brief-desk-nd/project/README.md)

## Назначение

Pritha сохраняет проверяемые знания и создаёт отдельных агентов по задаче пользователя.
Материалы проходят intake, проверку источников и сопоставление с памятью; полезные
результаты оформляются как brief, review, standard или decision. Markdown — источник
знаний, SQLite и embeddings — восстанавливаемые локальные индексы.

## Создание агента и Outcome

Начните с наблюдаемого результата: кому нужен агент, что он получает на входе,
что выдаёт и по каким примерам будет проверяться. Pritha предлагает архитектуру
и оформляет два документа: Contract описывает устройство и права, Outcome Spec —
пользовательский результат. Их подтверждения раздельны.

```sh
node scripts/pritha.mjs interview
node scripts/pritha.mjs outcome init <accepted-contract-path>
node scripts/pritha.mjs outcome approve <outcome-spec-path> --approved-by user
node scripts/pritha.mjs deliver <outcome-spec-path> --project <clean-git-project>
node scripts/pritha.mjs delivery accept <run-id> --accepted-by user
```

Сначала нужны accepted Contract и необходимый research. Scaffold сохраняет выбранный
runtime: Codex workspace, headless CLI или явный API process. Невыбранные модули
памяти, tools и skills не добавляются. API process scaffold содержит заглушки до
реализации Outcome; успешная проверка структуры не означает готовность сервиса.

Delivery работает в отдельном Git worktree, сохраняет расход и результаты попыток.
Продление бюджета продолжает тот же run; неизвестный расход не считается нулевым.
Независимые Trials проверяют конкретную ревизию. `verified` означает машинную
проверку, `accepted` — отдельную приёмку пользователем.

## Тесты и передача

У новых детей есть `npm test`. Структурные и инженерные тесты ребёнка дополняют
защищённые Outcome Trials. Handoff сохраняет текущий результат тестов, первый
сценарий и ограничения; ошибки тестов видны как warning и не блокируют подготовку
руководства. Для запуска npm-скриптов используется точный reviewed plan:

```sh
node scripts/pritha.mjs probe-plan <agent-id-or-project> --purpose test
node scripts/pritha.mjs handoff <project> --run-tests --approved-by user --plan-lock <reviewed-plan-lock>
```

Повторный handoff использует результат для той же ревизии. Изменение проекта
требует свежей проверки. Передача, приёмка, Git publication и запуск постоянного
сервиса — отдельные действия.

## Локальная работа и Control Center

```sh
node scripts/bootstrap.mjs prepare --profile local
node scripts/self-test.mjs
node scripts/control-center-runtime.mjs status --json
```

Control Center объединяет Voice, Agents, Task Chat и Settings. История Codex и
состояние экземпляров сохраняются раздельно. `PRITHA_STATE_ROOT` определяет приватную
память, очереди, отчёты и логи; `PRITHA_AGENT_PARENT` — каталог детей этого экземпляра.
Credentials и runtime-состояние не копируются в создаваемых агентов или GitHub.

Обновление работающего Control Center выполняется через
[staged release](07_workflows/control-center-staged-release.md), с проверкой страниц,
JavaScript chunks, идентичности экземпляра и возможностью отката. Постоянный запуск
и Tailscale Serve требуют явного операторского действия.

Для NeuralDeep действует [отдельный roadmap](07_workflows/2026-09-05-pritha-neuraldeep-improvement-roadmap.md):
Codex CLI executor, собственный provider и учёт расхода; совместимость с native
App Server/Goal RPC матери не подразумевается.
