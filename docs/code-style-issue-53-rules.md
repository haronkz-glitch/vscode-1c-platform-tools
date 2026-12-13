# Code Style #53. Совместимость правил

## С1. Что нужно обновить

Все 15 файлов [user-rules](../user-rules) совместимы с API 2. Для каждого результат сверки с [9a6ba83](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/9a6ba8362bad49c88230f48cd19b0221cf49ee4b/user-rules) один и тот же — адаптация не нужна. `git diff 9a6ba83 -- user-rules` пуст. Сохранены ID, настройки, версии, `requires`, `changes` и предметные решения. Повторный импорт не требуется. Проверки новых путей свойств, `scalars` и сочетаний семантических фактов остались в тестовых потребителях.

## С2. Матрица вызовов

Имя файла совпадает с ID до расширения `.js`. В колонке «Версии» указаны версия правила и минимальная ревизия Platform Tools 0.9.40. Все правила используют `checkCancellation`. В таблице опущены префиксы `context.` и `context.metadata.`. Для четырёх правил запросов указан аргумент `analyzeQuerySemantics`. Каждый файл имеет [свой набор проверок](../src/test/codeStyle) с суффиксом `.user.test.ts`.

| Файл | Версии | Фактические вызовы и основание сохранить их | Проверенный сценарий |
| --- | --- | --- | --- |
| [alignment.js](../user-rules/alignment.js) | 1.0.0 / rev2 | Только `analyzeBsl()` | Выравнивание и отмена без метаданных |
| [block-blank-lines.js](../user-rules/block-blank-lines.js) | 1.0.0 / rev2 | `analyzeBsl()` даёт границы блоков | Общий снимок BSL, параметр `maxCompactLines` |
| [method-description.js](../user-rules/method-description.js) | 1.0.0 / rev2 | Достаточно `analyzeBsl()` | Описания методов и пороги без SDBL и метаданных |
| [bsp-predefined-values.js](../user-rules/bsp-predefined-values.js) | 1.1.0 / rev9 | `analyzeBsl()`, `moduleInfo()`, `createBranchTracker`, по необходимости `readCommonModuleFlags()` | Клиентская ветвь, собственный и заимствованный модуль, неизвестный контекст |
| [bsp-user-messages.js](../user-rules/bsp-user-messages.js) | 1.1.0 / rev9 | Те же четыре вызова, флаги нужны только при неопределённом контексте | Ранний выход, смена базовых флагов, зависимости двух правил и отмена |
| [read-attributes-by-reference.js](../user-rules/read-attributes-by-reference.js) | 1.2.0 / rev9 | `analyzeBsl()`, `owner()`, `resolveType`, `resolveMember` для шагов цепочки | Выбор альтернативы, переход к объекту, строки ТЧ через `rowType`, неизвестный вариант и известные члены |
| [temp-table-index.js](../user-rules/temp-table-index.js) | 1.1.0 / rev8 | Без аргументов, также `unwrapQueryGroups` | Индексы временных таблиц и порог, базовый режим без схем |
| [query-ambiguous-field.js](../user-rules/query-ambiguous-field.js) | 1.2.0 / rev9 | `{ facts: ['nameProblems'] }` | Самосоединение, конфликт псевдонимов и раскрытие `*` |
| [virtual-table-filters.js](../user-rules/virtual-table-filters.js) | 1.2.0 / rev9 | `{ facts: ['conditions'] }`, также `unwrapQueryGroups` | Аргументы виртуальной таблицы, объявление типа, перенос или копирование отбора, неопределённость |
| [query-composite-reference-field-coverage.js](../user-rules/query-composite-reference-field-coverage.js) | 1.1.0 / rev9 | `{ facts: ['memberAccesses'] }` | Сужения, неполный состав, один диапазон для поля одного из двух регистраторов |
| [right-interactive-delete.js](../user-rules/right-interactive-delete.js) | 1.1.0 / rev9 | `roleRights({ names: ['InteractiveDelete'] })` | Явное право и подтверждённое умолчание |
| [right-delete.js](../user-rules/right-delete.js) | 1.1.0 / rev9 | `roleRights({ names: ['Delete'] })` | Независимое умолчание и действительно неизвестное право |
| [right-predefined-data-deletion.js](../user-rules/right-predefined-data-deletion.js) | 1.1.0 / rev9 | `roleRights({ names })` только для включённых из четырёх прав на предопределённые данные | Отбор строк и сохранение результата при совместной работе с полным снимком |
| [right-subordinate-register-update.js](../user-rules/right-subordinate-register-update.js) | 1.1.0 / rev9 | `roleRights` по включённым Update/Edit, для регистра сведений `properties` по `register.writeMode`, затем `relations` по `documentPostingRegisters` в направлении `incoming` и `properties` по идентичности документа | Для каждого регистратора нужны `document.posting`, `document.postInPrivilegedMode`, `document.unpostInPrivilegedMode`. Пустой или неполный список сохраняет причину |
| [right-related-role-consistency.js](../user-rules/right-related-role-consistency.js) | 1.1.0 / rev9 | Локальный `list('Role')`, полные `roleRights()` и `roleRights(younger)` для сравнения всех применимых прав | Выбор пары в одном источнике, право Read вне выборок соседей, ранний выход и неполнота |

## С3. Сопоставление результатов

[Сценарий измерений](../src/test/codeStyle/issue51Benchmark.test.ts) загружает базовые JS через `CODE_STYLE_ISSUE51_LEGACY_RULES`. На подготовленных выгрузках Designer проверены две группы по виду цели — десять правил на модуле BSL и пять на роли. В Host и Worker результат каждого из 15 правил при совместном запуске совпал с одиночным, включая зависимости, статусы, замечания и непроверенность. Для сопоставимости с замером #51 в исполнитель напрямую передано `minRowsForIndex=0`. В настройках пользователя минимальное значение равно 1.

Для Worker тест развернул список в задании после сортировки по ID. Результаты каждого правила совпали в обоих порядках исполнения. В частности, #45 получило одинаковую выдачу до и после полного чтения роли правилом #47. При двух выданных правах отключён `checkInteractiveDeleteMarked`, из трёх проверяемых прав замечание осталось только по `InteractiveDeletePredefinedData`. Оба порядка, включая неполный снимок и число сообщений, отдельно проверены [независимыми потребителями](../src/test/codeStyle/roleRights.test.ts).

### Изменение одних метаданных

- [Общие модули БСП](../src/test/codeStyle/adoptedFlagsFormats.ts). При отсутствии базового описания оба скрипта сохраняют `common-module-flags`. После появления клиентских флагов правило предопределённых значений выдаёт замечание. При смене флагов на серверные замечание исчезает и меняется рекомендация для сообщения. BSL и локальные флаги заимствованного модуля остаются прежними.
- [Самосоединение](../src/test/codeStyle/issue52Composition.test.ts). При изменении только CFE сверены диапазоны замечаний #35 в запросе к одному справочнику под двумя псевдонимами. [Отдельный вызов #35](../src/test/codeStyle/query-ambiguous-field.user.test.ts) после помещения `Н.*` во временную таблицу и повторного использования `Н` при её самосоединении даёт одно замечание на `Код` с указанием обоих псевдонимов `Н` и `М`.
- [Регистраторы и права](../src/test/codeStyle/issue53Recorder.test.ts). В тестовых выгрузках Designer и EDT документ Sale движется по AccumulationRegister.Stock. После добавления движения Other только в CFE у регистра два регистратора. Поле `OnlyOther` есть только у второго. При неизменном тексте запроса #50 переходит от нуля замечаний к одному на `OnlyOther`. У Other отключено привилегированное проведение, поэтому #46 снимает два замечания по Stock, общее число меняется с четырёх на два. Удаление движения возвращает прежний результат. В EDT отдельно меняется только `Base-Project`, при отключении от исходной базы обе проверки теряют зависимость от описания Other в CFE. Host и Worker дают одинаковые результаты.
- [Удаление](../src/test/codeStyle/planner.test.ts). На [базовой версии](code-style-issue-53-sources.md) из-за пропуска DefinedType у Document.Sale получалось `Delete=unknown`. Теперь в Designer при `setForNewObjects=true` и достоверном списке документов факт равен `true` по умолчанию. По прежнему критерию #44 выдаёт замечание с ключом `document.sale:delete`. Если удалить файл прав, замечаний нет, сохраняется причина `role-rights-unavailable`.
- [Субконто1](../src/test/codeStyle/virtual-table-filters.user.test.ts). На синтетических схемах два плана видов характеристик раскрываются в `xs:string`. Рекомендация для `Учет.Субконто1 = &Товар` появляется только при совпадении исходного объявления с планом в аргументе виртуальной таблицы.

### Публикация и границы проверки

[Сквозной сценарий #50](../src/test/codeStyle/issue50Workspace.ts) связывает изменение движений с адресной перепроверкой одного модуля, полным сканированием, деревом, переходом к полю `Организация`, Problems и командой MCP. Отдельный [тест страниц MCP](../src/test/codeStyle/mcpCommands.test.ts) использует синтетическую запись IssueStore. При лимите 1 первая страница содержит замечание, вторая — причину `role-rights-source-unverified` и ключ `catalog.goods:read`.

Встроенные [common-module-type](../src/test/codeStyle/common-module-type.test.ts), [db-object-anyref-type](../src/test/codeStyle/db-object-anyref-type.test.ts) и [db-object-ref-non-ref-type](../src/test/codeStyle/db-object-ref-non-ref-type.test.ts) проверяются отдельно. Они анализируют локальные исходные объявления. Для общего модуля это флаги самого описания, для типов — объявление конкретного поля и ключ его свойства. Состав исходников CF/CFE не определяет активность расширений в информационной базе.

Проверка минимальной версии у [#50](../src/test/codeStyle/query-composite-reference-field-coverage.user.test.ts) подставляет ревизию rev8 в валидатор и подтверждает отказ до выполнения скрипта с требованием rev9. [Восстановление импортированных копий](../src/test/codeStyle/userRuleImport.test.ts) проверяет загрузку без оригинала, [проверки замены](../src/test/codeStyle/userRuleUpdate.test.ts) — необходимость подтверждения при смене версии. В замерах использованы файлы из базовой ревизии проекта, пользовательские установки не изменялись.

Проверки относятся к указанным входам. [Ограничения поставщика](code-style-issue-51-handoff.md) сохраняются для нераскрытых типов, неподтверждённых связей и наследования прав. Полный перебор всех 15 JS на каждом сочетании Designer/EDT и CF/CFE не выполнялся.
