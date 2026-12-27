# BSL. Операции `ctx.bsl`

[Оглавление](00-index.md) · [SDBL](02-sdbl.md) · [Проверки](04-verification.md)

## ID-126-01-0001. Модель модуля, разметка и имена

В `BslApi` объявить следующие операции, подключить в `execution/targetRunner.ts` и SDK по [00](00-index.md).

```ts
model(): Promise<BslModelResult>;
createBranchTracker(
    all: number,
    resolveFlag: (lowerName: string) => readonly [yes: number, no: number] | undefined
): (directive: BslToken) => number;
moduleInfo(): BslModuleInfo;
readCommonModuleFlags(): Promise<CommonModuleFlags | undefined>;
```

В `contracts/bslLayout.ts` определить `BslModelResult`. Ветвь `ready` содержит `status`, `uri`, `sourceVersion`, `text`, `lines`, `nonBlankPrefix`, `tokens`, `codeTokens` и `bodies` из `BslModel`. Использовать `BslToken`, `BslKeyword`, `BslBodyKind`, `BslBody` из `analysis/bsl/types.ts` и действующего контракта разметки. Ветвь `skipped` сохраняет причину `incomplete`, `ambiguous-structure` или `unsupported-preprocessor`.

Для `model()` при лишних аргументах отклонить обещание с `TypeError` до чтения. Использовать `trackAnalysis` и `assertActive` до и после ожидания, `unsupportedSource` вне `bsl`. Формировать ответ из `getBslAnalysis()`, общего с выборками и SDBL. Учитывать `target` у каждого потребителя. Сохранить повтор после отменённого чтения. Сам запрос не строит индекс операторов, Flow, места вызовов или SDBL, не запрашивает метаданные. `moduleInfo` и `readCommonModuleFlags` сохраняют действующую реализацию и область действия.

Следовать [#11, правила тел и границ](../task11/02-bsl-analysis.md). Выдавать все распознанные тела в исходном порядке, включая пустые, однострочные и смешанные. Сохранить `parentIndex`, `constructIndex`, `inlineStart`, `inlineEnd`. Имя метода, начало и конец заголовка, граница тела должны ссылаться на те же токены, что элементы общей модели. Отбор `bodySpacing` для пустых строк оставить прежним.

**Пример независимого правила.** Для `Если А Тогда Действие(); Иначе Б(); КонецЕсли;` в методе найти тело `kind === 'else' && inlineStart` и выделить `headerStart.range` слова `Иначе`. Для варианта с `Б();` на следующей строке и для пустого `Иначе` этот критерий ложен, сами ветви доступны.

### Границы обычных операторов

Добавить `bsl.layout({section:'statements'})` в `contracts/bslLayout.ts` и `ruleApi/targetBslLayout.ts`, включая `normalizeBslLayoutSelection` и ветвь `collect`. В `BslLayoutResult<'statements'>` дополнить обычный `ready` полем `methods` только для этой секции. Один раз по запросу получить из `indexFor(model)` и сохранить в `lightweight` замороженные данные.

- `records: readonly BslStatement[]` в порядке `index.statements`. Из каждой записи явно взять только `from`, `end`, `bodyId`, `ordinal`, `segment` (числа) и `methodKey` (строка). Поля readonly. `codeTokens.slice(from, end)` даёт оператор без завершающей точки с запятой. `bodyId` — индекс непосредственного тела в `bodies`. `ordinal` идёт от нуля внутри тела с пропусками на дочерние конструкции. `segment` идёт от нуля внутри метода и меняется на условной директиве.
- `methods: readonly BslStatementMethod[]` в порядке `bodies`, только процедуры и функции. Поля readonly — `bodyId: number` для самого метода, `methodKey: string` по существующей `methodKey(body)` из `flowIndex.ts`, `valid`, `unsafe`, `jumps` — результаты `has(methodKey)` у одноимённых наборов индекса. Вынести функцию ключа в `statementLayout.ts` и использовать в обоих местах. Для остальных внутренних потребителей сохранить её реэкспорт из `flowIndex.ts`. Ключи относятся к одному снимку.

Сохранить границы `buildStatementLayout`. В выдачу входят обычные операторы методов, включая `Возврат` и последний оператор перед `Иначе` без разделителя. Заголовки, конструкции управления, объявления `Перем` и инициализация модуля вне методов не входят. У пустого корректного метода `valid:true`, у отброшенного из-за неоднозначной границы — `false`. `jumps` отмечает метки и переходы, `unsafe` дополнительно учитывает условные директивы. При `valid:false` флаги `unsafe` и `jumps` могут описывать только просмотренное начало. Не применять отсев Flow по `unsafe` или `jumps`. Использовать существующий общий индекс с `blocks`, `queries` и Flow, не запускать сами эти выборки.

### Отмена чтения и общий индекс

В `ruleApi/targetBslLayout.ts` слоты `prepared`, `blocks` и `queries` сейчас удерживают в том числе отклонённые обещания. Вынести предикат `retryCancelled` из `targetRunner.ts` в `core/sourceError.ts` и использовать в обоих местах. При первой установке каждого обещания добавить обработчик отказа. Если причина — `SourceDataError` с `code:'cancelled'` и слот всё ещё содержит именно это обещание, очистить только этот слот. Исходный отказ передать потребителю. Повтор возможен при следующем запросе. Не сбрасывать успешную подготовку, готовые секции, индекс или результаты других ошибок. Отмена всей цели по-прежнему прекращает работу.

### Как совместить выборки

`layout({section:'methods'})` даёт исходные области и комментарий. `names({section:'methods'})` даёт классификацию области и лексику имени. Сопоставлять `nameRange` и `range` с `bodies[i].name.range` по координатам в одном снимке. Блок `layout({section:'blocks'})` может объединять несколько тел. Для `names({section:'variables',names,rhs})` сохранить отдельные `declarations` и `assignments`.

В `contracts/bslNames.ts`, `contracts/bslFlow.ts` и `BslApi` дать такой же вывод результата по литералу `section`, как у `layout`. Для каждого литерала сузить и `ready`, и `skipped.section`. Для `memberAccesses` дополнительно учитывать `select` по п. 0003. После точных перегрузок сохранить общую для переменной-объединения. В `FlowCall` и связанных объявлениях сделать вложенные `kind` и `value` у `literal` и `defaultValue` readonly, как в возвращаемых объектах. Отборы остальных секций #124 не меняются.

## ID-126-01-0002. Директивы и вызовы

Подключить существующую фабрику из `analysis/bsl/branchTracker.ts`. Сохранить [#39, контракт масок](../task39/04-bsl.md). Биты и интерпретацию имён задаёт скрипт. Общей остаётся лексика директивы, у каждого вызова фабрики собственные стек и активная маска. Пропускать через обработчик все токены `preprocessor` по порядку, включая переходы между ветвями. Возврат `undefined` у обработчика флага оставляет обе возможности. Это оценка возможных контекстов, без обещания точного результата компиляции.

В `contracts/bslCalls.ts`, `ruleApi/bslCallsSelection.ts`, `ruleApi/targetBslCalls.ts` и `execution/targetRunner.ts` разделить два множества. Сохранить приоритеты #124 у `unsupportedSource` вне BSL и форм, `worker-required` и `not-applicable` для неприменимого варианта.

**`bsl.callSites(options?: BslCallSitesSelection): Promise<BslCallSitesResult>`.** Цель `bsl`, включая модуль формы. Для цели `form` — `not-applicable`. Вместо `BslCallSyntaxSelection` в новом типе разрешить только `readonly filter?: {readonly calleeNames: readonly string[]}`. Добавить `readonly resolve?:never` для отказа и при передаче прежнего запроса через переменную. Проверку фактического присутствия снятого ключа, даже со значением `undefined`, выполняет нормализатор. Результат `BslCallSyntaxResult` назвать `BslCallSitesResult`, сохранить все поля `BslCallSyntax`. Вынести `normalizeBslCallSitesSelection`.

| Запрос | Результат |
| --- | --- |
| Без параметра либо `{}` | Все распознанные `global`, `qualified`, `constructor`, включая код вне методов и `Новый Имя` без скобок |
| `{filter:{calleeNames:['X','x']}}` | Отбор без учёта регистра и повторов |
| `{filter:{calleeNames:[]}}` | Пустые `records` до чтения модуля |
| `filter:{}`, `filter:undefined`, `resolve`, лишние ключи, лишние аргументы, неверные типы | `TypeError` до чтения |

Отсутствующий параметр и `callSites(undefined)` равнозначны. В `projectCallSyntax` использовать один индекс `callSyntax`. Для полной выдачи собрать ссылки из всех групп в отдельный список и отсортировать по `index`, не изменяя исходные группы. Для узкой брать только нужные группы. `index` — позиция в `codeTokens`. Не сканировать повторно токены, не читать поставщиков или метаданные.

**Пример независимого правила.** Пройти `codeTokens` один раз, сопоставляя `index` синтаксической позиции и текущую маску. Для демонстрации двух взаимоисключающих сред установить `all = 3`, `вебклиент → [1, 2]` и `тонкийклиент → [2, 1]`. Одинаковый `Новый МойКласс` внутри двух отдельных `#Если` даст маски 1 и 2. Правило для веб-клиента выбирает только первое место. Массивы `branchContexts` и `possibleSides` остаются полезными для штатных проверок БСП и не ограничивают такую интерпретацию.

**`bsl.calls(selection: BslCallsSelection): Promise<BslCallsResult>`.** Вызовы внутри методов. Для модуля формы запрашивать от цели `form`, на самой цели `bsl` такого модуля результат `not-applicable`. Сохранить `projectBslCalls`, `complete`, сведения об аргументах и циклах. Разделить `BslCallsSelection` на объединение.

- `BslLocalCallsSelection` с `resolve:'none'` — без разрешения маршрута. Допустимы `argumentIndexes` и `filter` по `callerMethods`, `calleeNames`, `receiverNames`, `callerSides`, `loopKinds`. Исключить через `?:never` поля `transfers` и `calleeKinds` в фильтре, `providerExports` и `includeSimpleConditionalExports` в запросе.
- `BslDirectCallsSelection` с `resolve:'direct'` — прежние поля целиком, включая четыре перечисленных дополнения. Сохранить адресное разрешение и зависимости. В `bsl.flow({section:'calls',calls:…})` разрешён только этот тип. У `analyzeForm` секция `callArguments` сохраняет свой `FormCallFilter`.

В `BslFlowSelection` и SDK для `section:'calls'` сохранить `calls.resolve:'direct'`, флаги исключений и `assignmentRun.minLength` при наличии `assignmentRun`. Типизировать разрешённые сочетания полей тремя ветвями, исключив недопустимые поля через `?:never`.

| `assignmentRun` | `calls.argumentIndexes` |
| --- | --- |
| Нет или только `minLength` | Необязателен |
| Есть `referenceArgumentIndex` без `literalStringArgumentIndex` и `minDistinctLiteralValues` | Обязателен |
| Есть `literalStringArgumentIndex`, дополнительно возможны `referenceArgumentIndex` и `minDistinctLiteralValues` | Обязателен |

В `ruleApi/bslFlowSelection.ts` оставить проверку числовых границ и вхождения каждой запрошенной позиции в `calls.argumentIndexes` до чтений.

В `execution/targetRunner.ts` для `bsl.flow` секции `calls` на цели `form` при `emptyFlow(s)` вернуть `ready` с `uri:targetUri` и `sourceVersion` самой формы, `records:[]`, `providers:[]` и `complete:true`. Это пустой отбор до обращения к модулю. Если модуль анализировался для этой выборки, брать оба значения из `ix.model` в `ruleApi/flowCalls.ts`, в том числе при нуле найденных вызовов. Связывать версию формы с URI её модуля нельзя.

Для `calls` сохранить `normalizeBslCallsSelection` с двумя ветвями и отказом при `resolve:'syntax'`. Пустой список в фильтре даёт пустые результаты, `argumentIndexes:[]` оставляет вызовы с `arguments:[]`, при отсутствии `argumentIndexes` поле `arguments` опускается. `bsl.exports({requests})` оставляет контракт `BslExportsSelection → Promise<BslExportsResult>`. Для проверки видимости или экспорта в заданной позиции использовать `sites[].position` и собственный `sites[].key`. Пустые `requests` не требуют чтения.

## ID-126-01-0003. Обращения к полям до применения критерия #25

У `bsl.flow({section:'memberAccesses', select})` обязателен выбор. В `contracts/bslFlow.ts`, `ruleApi/bslFlowSelection.ts`, `ruleApi/targetBslFlow.ts`, `execution/targetRunner.ts` и SDK добавить два варианта входа и соответствующие перегрузки. В `ready` вернуть то же значение `select`. Отсутствие выбора, иные значения и лишние ключи дают `TypeError` до чтения. Условия применимости и `skipped` прежние.

- `'referenceAttributes'` → `Promise<BslMemberAccessesResult>`. В `MemberAccessesReady` добавить `readonly select:'referenceAttributes'`. Сохранить подтверждённые обращения по ссылке с прежней полнотой, позициями и различием чтения и записи.
- `'alternatives'` → `Promise<BslMemberAlternativesResult>`. Включить `BslMemberAlternativesReady` в `BslFlowResult`. Типы `BslMemberAccess`, `FlowReady`, `BslFlowSkipped` и метаданных оставить существующими.

```ts
export interface BslReceiverAlternative {
    readonly mode: 'ref' | 'object' | 'row' | 'section' | 'manager' | 'structure' | 'literal' | 'unknown';
    readonly object?: {
        readonly kind: string;
        readonly name: string;
        readonly sourceKey?: string;
        readonly targetKey?: string;
        readonly view?: 'local';
        readonly section?: string;
    };
    readonly state: MetadataMemberState;
    readonly receiverType?: MetadataValueType;
    readonly member?: MetadataMember;
    readonly reasons?: readonly MetadataIncomplete[];
}
export interface BslMemberAccessWithAlternatives extends BslMemberAccess {
    readonly receiverRange: RangeDto;
    readonly alternatives: readonly BslReceiverAlternative[];
}
type BslMemberAlternativesReady =
    FlowReady<'memberAccesses', BslMemberAccessWithAlternatives> & {
        readonly select: 'alternatives';
        readonly incomplete: readonly UncheckedReason[];
    };
export type BslMemberAlternativesResult = BslFlowSkipped<'memberAccesses'> | BslMemberAlternativesReady;
```

В `ready` сохранить `uri`, `sourceVersion` исходной модели и общую `incomplete`. Для `receiverRange` использовать начало `tokens[start]` и конец `tokens[receiverEnd - 1]`. Поля `range`, `name` и `receiverText` взять из текущих `chain` и `report`. Для точки это диапазон имени, для индекса — `positionRange` выражения ключа после снятия внешних скобок, у одиночной строки без кавычек. `access = 'write'` только при `write && index === end`, иначе `'read'`. Не передавать `Map`, `Set`, внутреннее окружение и функции. Известные вид и имя объекта сохранять даже без ключей. Заполнять `sourceKey`, `targetKey`, `view`, `section` только из подтверждённых данных. В `reasons` конкретной альтернативы оставить имеющиеся причины неполноты этого шага (ключ и текст), включая причины неизвестной альтернативы. При отсутствии причин поле опустить.

Сохранить ссылки на уже полученные типы. В `receiverType` передавать фактический тип получателя, в том числе тип строки табличной части и тип, найденный внутри `resolvedType`. В `member` передавать подтверждённый член вместе с `kind`, `origin`, `owner`, `type` и доступным `rowType`. Если результата нет, поле не заполнять. Не копировать и не сериализовать эти объекты. Сохранить штатное распознавание типов в `TargetMetadata.known` через `read/remember` даже при повторном получении готовых фактов другим правилом. Не принимать от скрипта произвольный объект за подтверждённый тип. Вызванные впоследствии самим скриптом операции метаданных принадлежат только этому скрипту.

| Вариант | `state` |
| --- | --- |
| `ref`, `object`, `row` | В зависимости от разрешения конкретного варианта — `present` с подтверждённым `member`, подтверждённое `absent`, `unknown` либо `not-applicable` |
| `structure` | `present` при `value.fields.has(name)` даже при неопределённом значении, иначе `unknown` |
| `literal`, `manager`, `section` | `not-applicable` — механизм доступа к полям объекта или строки к ним не применяется |
| `unknown` | `unknown`, в том числе когда нет уточняющей причины |

В `analysis/bsl/memberAccesses.ts` для `select:'alternatives'` на каждый завершённый вызов `member(values, name)` в `chain` сформировать ровно одну запись, в том числе при `confirmed === false`. Порядок записей — порядок обработки звеньев. `alternatives[i]` соответствует `values[i]` и результату `resolveVariant` с тем же индексом. Если `values` нет или код прошёл мимо `member` (вызов метода, выбор строки таблицы или неизвестное имя индекса), записи нет.

На путях `resolveMembers` и `resolveMember` взять данные до `acceptMemberResult`. Для `ref/object/row` при `ready` и `presenceComplete=true` использовать `state` и подтверждённый `member` однозначно соответствующей альтернативы `MetadataMemberResolution`. Если соответствие не установлено, тип не разрешён, ответ `skipped` или `presenceComplete=false`, вернуть `unknown`. Неполный тип значения поля (`typeComplete=false`) не отменяет подтверждённое `present`. Ошибки транспорта и отмену пробрасывать. Использовать только текущие чтения `resolveVariant`.

`fieldValues`, `sameVariant`, `merge`, переход `next` и критерий `results.every(...)` для узкого ответа #25 сохраняют текущие результаты. Уже сведённый к `unknown` получатель остаётся `unknown`. Известные `primitive`, `null` и `undefined` доступны в `member.type.alternatives` предыдущего звена, если оно было прослежено.

**Совместное использование.** Оставить общий `memberAccessIndex` и действующий путь `projectMemberAccesses` с индивидуальным `ruleMetadata` и отменой. Конкретный запрос выбирает форму ответа из текущего прохода. Не строить вторую проекцию или дополнительные DTO для узкой выборки. Передавать типы по ссылке из чтений этого контекста. Не заводить новый кэш готовых семантических результатов. Повторные запросы используют уже существующие общие индекс и кэш чтений #124. В том числе при двух обращениях из одного `check` не дублировать построение индекса. За каждым потребителем учитывать `target` и только его фактические ключи `usedMetadataReads`, включая попадания в кэш. Индивидуальная отмена даёт `cancelled`, сосед получает пригодные общие данные, отмена всей цели прекращает работу.

**Пример независимого правила.** В одной ветви переменная содержит ссылку на справочник А, во второй на Б. В чтении `Ссылка.КодПартнёра` поле есть у А и доказанно отсутствует у Б. Ожидаются две различимые альтернативы и одна позиция имени в расширенной выдаче. Скрипт отмечает частичное присутствие. В контрольном случае сведения о Б неполны, вторая альтернатива `unknown`, а подтверждённого частичного присутствия нет. Штатная проверка #25 в обоих случаях не выдаёт замечания по этому полю. Когда обе ссылки содержат обычный реквизит, #25 сохраняет исходное замечание, а проверка частичного присутствия молчит.
