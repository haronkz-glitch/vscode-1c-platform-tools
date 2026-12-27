# SDBL. Одна коллекция `ctx.sdbl.packages`

[Оглавление](00-index.md) · [BSL](01-bsl.md) · [Проверки](04-verification.md)

## ID-126-02-0001. Контракт автора

В `contracts/query.ts`, `SdblApi` и автономном SDK оставить две операции. `packages(options?: QueryPackagesSelection)` асинхронно возвращает `QueryPackagesResult`. `unwrapGroups<T extends QueryExpression | null | undefined>(expression:T)` синхронно возвращает исходный вложенный узел без внешних групп либо сохраняет `null` или `undefined`, условный тип прежний.

```ts
interface QueryPackagesSelection {
    readonly filter?: {
        readonly instructionKinds?: readonly ('select' | 'destroy')[];
        readonly hasLayout?: boolean;
    };
    readonly include?: {
        readonly layout?: true;
        readonly summary?: true;
        readonly semantics?: QuerySemanticOptions;
    };
}
interface QueryPackageRecord {
    readonly packageIndex: number;
    readonly range: RangeDto;
    readonly instructions: readonly QueryInstruction[];
    readonly layout?: QueryLayout;
    readonly summary?: QuerySummary;
    readonly semantics?: QueryPackageFacts;
}
```

`QueryPackagesResult` — объединение `skipped` и `QueryReady<QueryPackageRecord>` с уточнением полей по `include`. В `contracts/query.ts` открыть `QueryInstruction` и достижимые типы из `analysis/sdbl/syntax/types.ts` по явному списку. `QuerySelect` используется и для вложенных запросов, у которых номера инструкции нет.

| Данные | Гарантия |
| --- | --- |
| `status: 'ready'` | `uri` и `sourceVersion` снимка BSL, `packages` в порядке успешных литералов, `skippedPackages` с исходными диапазонами и причинами `parse-error` или `unsupported-syntax` |
| `QueryPackageRecord` | `packageIndex`, `range` и неизменяемые `instructions` в порядке текста, включая повторы, без сортировки, группировки и удаления операций |
| `QueryInstruction` | `instructionIndex:number` и `kind: 'destroy'` с диапазоном инструкции и `name.text`, `name.range` либо `QuerySelect` с `kind: 'select'`, `first`, `unions`, `target`, `index` и `additionalClauses` |
| Ветви, источники, поля и выражения | Все поля существующих именованных и вложенных типов, включая `branchIndex` там, где он задан, виды объединений и соединений, аргументы, подзапросы, группы, операторы, исходные диапазоны и дополнительные секции |
| `status: 'skipped'` | Причина пропуска всего анализа BSL или `worker-required` для оформления. Пустая модель, пакет с ошибкой и пропуск модуля различаются |

Следовать [модели #29](../task29/04-sdbl-parser.md). Координаты с нуля в UTF-16 относятся к исходному BSL, включая переносы строк литерала и экранированные кавычки. `packageIndex` — позиция среди успешно разобранных литералов, `instructionIndex` — позиция в исходной последовательности пакета. Оба с нуля, до всех отборов. `createInstructionIndex` ссылается на этот же номер. `skippedPackages` неизменен. `filter.instructionKinds` ограничивает **только** массив инструкций. При `[]` или отсутствии совпадений пакет остаётся с пустым массивом. `filter.hasLayout` ограничивает сами пакеты по наличию оформления. Номера и ссылки не меняются.

| Запрошенное дополнение | Данные |
| --- | --- |
| `layout:true` | `QueryLayout` с `statementRange`, `statementAnchor`, `comments` прежнего `BslLayoutQuery` при доказанном операторе, иначе поля нет. Диапазон литерала — `record.range` |
| `summary:true` | `QuerySummary` с `sourceCount`, `tempTableNames`, `subqueryAliases`, `joinConditionSubqueries` из `querySyntaxFacts`. Диапазон уже на записи |
| `semantics:{facts:[]}` | Базовые `scopes` и `tempTables` без чтений схем |
| `semantics:{facts:[…]}` | Текущие адресные факты `nameProblems`, `conditions`, `memberAccesses`, `expressionBindings`, `selects`. `conditions` уточняет контекст без одноимённого поля |
| `semantics:{metadata:true}` | Полное разрешение, обязательные сведения из `QueryMetadataAnalysisResult`, прежние `metadataMode:'query-tables'` и `nameResolutionVersion:1` на общем ответе |

Заполнять только запрошенные дополнения. Тип `PackageWithFacts<F>` строить на `QueryPackageFacts` без `package` и `range`. У адресных фактов сохранить `metadataMode` и `nameResolutionVersion` из семантического ответа на верхнем уровне, включая версию разрешения имён при запросе `nameProblems`. Отбор инструкций не меняет сводку, жизненный цикл временных таблиц и семантические области. Семантика по-прежнему запрашивается для всего снимка, включая случаи с `hasLayout`. Виды чтений определяет именно `include.semantics`. Без него нет обращения к семантике, а без `layout` и `hasLayout` не нужен индекс операторов.

### Подсказки и нормализация

В `SdblApi.packages` по литералу `include` обеспечить обязательность `summary`, `semantics` при их запросе и `layout` при `include.layout:true` с `filter.hasLayout:true`. Для общего типа параметра оставить дополнения опциональными. Не обещать наличие данных по динамическому списку.

У `QuerySemanticOptions` задать взаимоисключающие ветви `{readonly metadata:true, readonly facts?:never}` и `{readonly facts:readonly QuerySemanticFact[], readonly metadata?:never}`. Повторить исключения в перегрузках. В точной перегрузке `packages` захватывать литерал списка `facts` как readonly-кортеж, включая пустой. В `F` для типа `PackageWithFacts<F>` включать только факты, гарантированные хотя бы одной позицией. Для каждого возможного имени `K` проверять элемент целиком через `[T[I]] extends [K]`, без распределения по объединению внутри позиции. У `[x]` с `x: 'selects' | 'nameProblems'` нет гарантированных дополнительных полей. Для объединения разных кортежей распределять тип **результата** по вариантам. Для переменной `QuerySemanticOptions` либо массива произвольной длины не гарантировать дополнительных полей сверх `QueryPackageFacts`. Из `ruleApi/targetQuerySemantics.ts` выделить чистую нормализацию `include.semantics` с удалением повторов и отказом для смеси ключей, `{}` и неверных значений. Выполнять в составе проверки всего запроса до первого `getQueryAnalysis`, в том числе при `filter.hasLayout` и `include.layout`. Использовать нормализованное значение при разрешении. Лишние аргументы отклонять в `execution/targetRunner.ts`.

## ID-126-02-0002. Как выполнить запрос

1. В `execution/targetRunner.ts` подключить `packages` через `track`. Проверить параметры, доступность источника и Worker до `trackAnalysis(unsupportedQuery, ...)`, поскольку он сразу регистрирует `target`. Вне `bsl` — `unsupportedSource`. Для оформления и отбора по нему сохранить `worker-required` прежнего `layout.queries` до чтения. Обычный синтаксис и семантика не получают такого ограничения. Проверять `assertActive` до и после ожидания. У каждого потребителя вход `target` независимо от попадания в кэш.
2. Оставить один `getQueryAnalysis()` для всех операций, включая Flow. В `analysis/sdbl/syntax/adaptQuery.ts` при существующем `statements.map` присвоить `instructionIndex` объекту верхнего уровня, в типах пересечь `QueryInstruction` с readonly-полем. Не затрагивать вложенный `QuerySelect`. `analyzeQueries.ts` по-прежнему отвечает за извлечение литералов, однократный разбор, освобождение ресурсов, изоляцию ошибок пакетов и заморозку.
3. В `ruleApi/queryResults.ts` заменить отдельные публичные проекции общей сборкой записи. Для полного списка использовать `pkg.instructions` по ссылке. При первом фильтре по виду разделить ссылки на `select/destroy` за один проход на пакет. Два вида берут полный список. Никаких обходов вложенных запросов для этого отбора. На одинаковом снимке повторные запросы переиспользуют пакет, инструкции и запрошенные дополнения, меняется лишь необходимая обёртка результата.
4. Для `layout` или `hasLayout` один раз взять `targetBslLayout.indexFor` общей модели BSL. Для каждого пакета один раз вычислить `statementFor(pkg.range)`, запомнить также отсутствие. Применить `hasLayout` до построения запрошенной сводки. В `analysis/sdbl/syntax/querySyntaxFacts.ts` использовать уже существующий кэш по ссылке пакета. Изменить его `syntax` на `QuerySummary`, сохранив внутренние `tableNames`. Потребители оформления, сводки и поиска имён таблиц используют общий сбор.
5. При `include.semantics` вызвать прежний `targetQuerySemantics` с фактическим `ruleId` и его `usedQueryReads`. Сохранить нормализованные наборы, объединение готовых фактов и расчёт только недостающих частей на действующих условиях #124. При попадании в кэш передавать зависимости и регистрировать типы через `metadata.remember`. Не переносить их в синтаксический запрос. Для каждого пакета использовать результат по исходному `packageIndex`. Проекцию `QueryPackageFacts` без служебного `package` сохранять по исходному результату. `scope.branch` и узел модели тождественны, как и соответствующие `select` и выражения. У `destroy` нет отдельной области выборки. Не копировать граф и не передавать его в Host или Store.
6. Для одинаковой нормализованной заявки на цель сохранять весь замороженный ответ. Ключ состоит из маски `instructionKinds`, состояния `hasLayout`, флагов `layout` и `summary`, режима семантики (нет, базовый, полный либо маска фактов). Хранить только востребованные комбинации. Проверять кэш ответа после получения общей структуры и, если запрошено, получения семантического результата через `collect` с зависимостями текущего правила. Между проверкой, сборкой и записью готового ответа нет ожиданий. При повторе, у другого правила и при `Promise.all` возвращается тот же объект ответа. При смене снимка кэш новый.
7. Сохранять общий успех независимо от последующей отмены одного потребителя. При отказе чтения с отменой повторить запрос другого правила на штатном пути [01](01-bsl.md). Не удерживать отклонённые обещания в слоте прежнего `layout.queries`.

## ID-126-02-0003. Контрольный потребитель

Независимый JS проверяет повторное уничтожение временной таблицы в пределах одного пакета. Использовать шаблон автора API 3 и `requires: ['sdbl.packages', 'checkCancellation']`. Текст на входе анализатора — корректный строковый литерал запроса в BSL, например следующий пакет.

```sql
ВЫБРАТЬ 1 КАК Код ПОМЕСТИТЬ ВТ_Список;
УНИЧТОЖИТЬ ВТ_Список;
УНИЧТОЖИТЬ ВТ_Список
```

Ожидать `select, destroy, destroy`. С `filter:{instructionKinds:['destroy']}` вернутся те же два узла с номерами 1 и 2. Для самой проверки запросить все инструкции, так как создание таблицы влияет на вывод. Тестовый скрипт обходит `instructions` с проверкой отмены и сравнивает имена без учёта регистра. При повторном `destroy` выделяет `name.range` только у второй операции уничтожения. Новое создание этой же таблицы через `target.kind === 'into'` между операциями сбрасывает признак. Между пакетами состояние не переносится. Контрольные входы — та же последовательность с `DROP` и пакет с ошибкой рядом с успешно разобранным. Не добавлять этот критерий в анализатор или в поставляемый набор правил.

Для сводки и семантики сохранить независимые результаты #124. `destroy` не попадает в список объявлений временных таблиц, вложенные выражения сохраняют контекст условия соединения, счётчики источников не удваиваются при повторном использовании одного узла.
