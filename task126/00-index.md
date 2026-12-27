# TASK-126 — Универсальные данные правил API 3 и исправление замены скриптов

[Техническое задание #126](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/126) · [Правила тестирования](../testing-rules/index.md)

## ID-126-00-0001. Результат для пользователя

Автор загружает один самостоятельный JS-файл. Критерий нарушения и диапазон замечания задаёт скрипт. Скрипт получает те же разобранные данные, которыми пользуются поставляемые проверки.

| Вызов из `check(context)` | Источник в текущем задании Worker | Что получает скрипт |
| --- | --- | --- |
| `analyzeBsl()` | `getBslAnalysis()` | Исходный `BslAnalysisResult` со всеми токенами и телами или причиной пропуска |
| `createBranchTracker(all, resolveFlag)` | `analysis/bsl/branchTracker.ts` | Независимый обработчик директив с масками скрипта |
| `analyzeBslCalls({resolve:'syntax'})` | Группы `callSyntax` | Все места по возрастанию `index`. При наличии фильтра действует прежний отбор |
| `analyzeBslFlow({section:'memberAccesses', select:'alternatives'})` | `chain → member → resolveVariant` | Звенья и варианты получателя до проверки `confirmed`. Без `select` остаётся прежняя выдача |
| `analyzeQueries()` | `getQueryAnalysis()` | Исходный `QueryAnalysisResult` с инструкциями пакетов и сведениями о пропусках |

## ID-126-00-0002. База и порядок

Реализация в текущей локальной `task-123` с результатом [#123](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/123) и [#124](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/124), до [#125](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/125). База — локальный коммит `f3c18aeb4cb746bac6deae4c4697bcee4d50dceb` с API 3 (#124) поверх `4a31f323` (#123). Не перезаписывать чужие изменения. Не создавать новую ветку реализации, не переключаться, не отправлять код и не открывать PR. После #125 будет общая сверка и отдельное решение владельца о слиянии с main. Публикация спецификации в `Tasks` ведётся отдельно.

Пути продукта далее от `src/features/codeStyle/`, пути тестов от `src/test/codeStyle/`. Работать по порядку, перед правками сверить карту [04](04-verification.md).

| Шаг | Реализация | Контрольная граница |
| --- | --- | --- |
| 1 | [Модель BSL, условия, вызовы и варианты обращений](01-bsl.md) | Новая проверка видит также конструкции, которые поставляемые правила пропускают |
| 2 | [Синтаксическая модель SDBL](02-sdbl.md) | Автор получает весь пакет в порядке исходника без чтения схем |
| 3 | [Обновление неактивного скрипта](03-migration.md) | Согласованы настройки, выполнена адресная проверка, прерывание не теряет файлы |
| 4 | [Документация, карта покрытия и приёмка](04-verification.md) | Внешний JS на публичных типах импортируется, показывает ожидаемые замечания и не требует доработки расширения |

## ID-126-00-0003. Решения для общего контракта

- В `contracts/rule.ts` вернуть в `RuleContext` и `RULE_CONTEXT_METHODS` три операции `analyzeBsl`, `createBranchTracker` и `analyzeQueries`, включить их в построение контекста `execution/targetRunner.ts`. Обновить типы соответствующих выборок, `docs/code-style-authoring/code-style.d.ts` и проверку `requires`. Методы доступны по тем же именам в **единственном API 3**. Экспорт с `apiVersion: 2` остаётся неисполняемым.
- Существующие вызовы API 3 из скриптов #124 сохраняют сигнатуры, отборы и порядок выдачи. 30 импортируемых и 6 встроенных проверок продолжают использовать свои текущие запросы.
- В `runTarget` использовать общие для цели кэши BSL, SDBL, индексы и `TargetMetadata`. Строить данные при первом запросе. Возвращать неизменяемые объекты внутри Worker. В каждой паре учитывать только её входы, ошибки и отмену. Формат сообщений Worker и расписание заданий остаются прежними.
- Для вызовов из таблицы указать `minPlatformToolsVersion: '0.9.40-rev24'` в документации и контрольных скриптах. В `package.json` обновить `version` с `0.9.40-rev23` до `0.9.40-rev24`, в `package-lock.json` — `version` и `packages[""].version`. Зависимости не менять, релиз и тег не создавать. Не поднимать минимумы скриптов, которым достаточно rev23, не менять их ID или схемы параметров ради задачи.

## ID-126-00-0004. Какие решения уточняет #126

[Начальная архитектура #1](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/1) и [импорт #9](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/9) позволяют добавлять проверку отдельно. [Общая модель #11](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/11), [директивы #39](../task39/04-bsl.md), [синтаксис #29](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/29), [семантика #30](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/30) и [типы #48](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/48) разделяют распознавание данных и решение о нарушении. В этой части #126 заменяет требование [#124](../task124/01-api.md) скрыть модели. Правила [#20](../task20/03-rule-settings-and-execution.md) распространяются на подтверждённую замену неактивного скрипта по [#124](../task124/04-migration.md). Остальные гарантии #123 и #124 сохраняются.
