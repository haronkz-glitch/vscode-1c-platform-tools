# BSL. Операции `ctx.bsl`

[Оглавление](00-index.md) · [SDBL](02-sdbl.md) · [Проверки](04-verification.md)

## ID-126-01-0001. Токены, тела, имена и операторы

Подключить методы `BslApi` в `execution/targetRunner.ts`. Все входы проверить до чтения, каждый вызов провести через `track` или `trackAnalysis`. Вокруг ожидания и при отборе проверять `assertActive`, при построении общих индексов — `assertTargetActive`. Внутренний `getBslAnalysis()` один на цель, в том числе для SDBL. Зарегистрировать `target` у каждого фактического потребителя. Сохранять `uri`, `sourceVersion` снимка и причины `incomplete`, `ambiguous-structure`, `unsupported-preprocessor`. Вне BSL у перечисленных в этом пункте операций — `unsupportedSource`. До `trackAnalysis` проверить источник, ограничение Worker и ранний возврат без чтений. Для `tokens` и `bodies` с базовыми полями, включая `spacing`, Worker не обязателен. При `include.layout`, `include.naming`, `filter.regions` и для `variables`, `statements`, `blocks`, `alignment` сохранить `worker-required` в прежнем порядке. Сам доступ к токенам и телам не строит Flow, вызовы, индексы операторов, SDBL или метаданные.

В `contracts/bslLayout.ts` задать по одной паре типов `BslTokensSelection/Result` и `BslBodiesSelection/Result`. Ответы асинхронны. Доступные узлы — `BslToken`, `BslKeyword`, `BslBodyKind` и `BslBody` со всеми полями из `analysis/bsl/types.ts` и контракта разметки. Данные `ready` описаны ниже. В `skipped` вернуть `reason`.

### `bsl.tokens({filter:{kinds}}?)`

Без фильтра выдать `text`, `lines`, `nonBlankPrefix` и исходные массивы `tokens` и `codeTokens`. `kinds: readonly BslToken['kind'][]` ограничивает только состав обоих массивов, `codeTokens` всегда без комментариев. `[]` даёт два пустых массива, текст и строки остаются доступны. В `tokenize.ts:emit` проставить каждому токену, кроме комментария, `readonly codeIndex:number` с нуля в **полном** `codeTokens`. У комментария поле отсутствует.

В `ruleApi/targetBslLayout.ts` при первом отборе по видам собрать за один проход группы ссылок на токены. В `methodLayout.ts` для `commentPositions` использовать эту же группу комментариев, независимо от порядка запросов. Полный вызов не требует индекса. У нескольких групп порядок сравнивать по началу токена. Шаблон читает `tokens({filter:{kinds:['comment']}})`, длина — `token.text.length`. Удалить отдельную проекцию `comments`.

### `bsl.bodies(options?)`

```ts
interface BslBodiesSelection {
    readonly filter?: {
        readonly kinds?: readonly BslBodyKind[];
        readonly regions?: readonly MethodRegion[];
        readonly exported?: boolean;
        readonly hasSpacing?: boolean;
    };
    readonly include?: { readonly layout?: true; readonly naming?: true };
}
interface BslBodyRecord {
    readonly bodyId: number;
    readonly body: BslBody;
    readonly parent?: BslBody;
    readonly firstBranch?: BslBody;
    readonly spacing?: BslBodySpacing;
    readonly exported?: boolean;
    readonly layout?: BslMethodLayout;
    readonly naming?: MethodDeclarationFact;
}
```

`records` — массив `BslBodyRecord` в исходном порядке по [#11](../task11/02-bsl-analysis.md), включая пустые, однострочные и смешанные тела. `bodyId` — индекс в полном `model.bodies`, `body` — сам узел. Сохранить `parentIndex`, `constructIndex`, `inlineStart`, `inlineEnd` и тождество токенов. `parent` заполнить при наличии родителя (`parentIndex !== null`, включая 0), `firstBranch` — при `constructIndex !== bodyId`. В обоих случаях дать прямую ссылку из `model.bodies`. Только для методов заполнить `exported` по `headerEnd.keyword === 'export'`. Имя и диапазон — `body.name.text` и `body.name.range`.

- В `analysis/bsl/bodySpacing.ts` преобразовать прежний проход в вычисление `spacing` одного тела по `nonBlankPrefix`. Условие — оба `inline` ложны и `boundary.range.start.line > headerEnd.range.end.line + 1`. Оставить в `BslBodySpacing` только `nonBlankLines`, `blankAfterHeader`, `blankBeforeBoundary`. При нуле непустых строк сведения тоже есть. `hasSpacing` отбирает по наличию этих данных.
- `include.layout` запрашивает у `methodLayout` поля `regions`, `parameters`, `nonBlankLines` и `comment?`. `include.naming` запрашивает у `collectMethodFacts` поля `region`, `conditional`, `hasAnnotations`, `hasLocalNameLiteral` и `firstWord`. Оставить в двух публичных типах этих дополнений только перечисленные поля. Привязать по `bodyId` в точке обработки заголовка. Не сопоставлять по имени или номеру в отобранном массиве. Различать исходный стек областей и классификацию `MethodRegion`.
- `filter.exported` и `filter.regions` выбирают только методы. Для `regions` требуется успешная классификация даже без `include.naming`. Если она недостоверна, при таком фильтре вернуть `skipped` с её причиной. При запросе `include.naming` добавить на уровне результата `namingStatus:{status:'ready'} | {status:'skipped',reason:string}`. При успешном отборе по `regions` статус именования всегда `ready`. В случае пропуска без такого отбора оставить `body` и запрошенный `layout`, опустить `naming`. Вне методов оба дополнения отсутствуют. При `kinds:[]` или `regions:[]` до чтений вернуть `ready` с пустыми `records`, URI и версией цели, при запросе именования — `namingStatus.status:'ready'`.
- В `targetBslLayout` при первом запросе тел создать базовую запись один раз на тело и индекс по `kind`. Дополнения вычисляют разные действующие алгоритмы. Каждый вызывается максимум один раз на цель, по потребности. В `targetNamingAnalysis.ts` сохранить единый необрезанный расчёт `collectMethodFacts`, доступный обходу тел. Сначала отбор по дешёвым условиям, затем по регионам. Обёртки для четырёх комбинаций `include` создавать по мере выдачи по `bodyId`. У двух фильтров с одним составом дополнений совпадающие записи тождественны, с разными — совпадают ссылки на `body`, `spacing` и общие дополнения.

**Пример независимого правила.** Для `Если А Тогда Действие(); Иначе Б(); КонецЕсли;` в методе найти тело `body.kind === 'else' && body.inlineStart` и выделить `body.headerStart.range` слова `Иначе`. Для варианта с `Б();` на следующей строке и для пустого `Иначе` этот критерий ложен, сами ветви доступны.

### `bsl.variables(options?)`

Сохранить в `contracts/bslNames.ts` вход `{names?:boolean,rhs?:boolean}` и ответ `declarations`, `assignments` без секции. У пропущенного поля значение `true`, без параметров запросить обе части. Оба `false` — пустой ответ до чтения. Прежний `getScopes` общий на модель. В `targetNamingAnalysis.ts` использовать данные `collectVariableNameFacts` по фактическим частям. Отдельно сохранить объявления при `names:true`, отдельно базовые присваивания и их вариант с `rhsForm/nameWords` при `rhs:true`. Не распознавать повторно правые части при переключении одного `names`. Для `rhs:false` не вычислять расширенные данные специально и не выдавать поля из более широкой заявки. Сохранить проверку корректности `expression` даже при `rhs:false` и отказ `incomplete` при повреждённой правой части.

### `bsl.statements()`, `bsl.blocks()`, `bsl.alignment()`

В `contracts/bslLayout.ts` дать `BslStatementsResult`, `BslBlocksResult`, `BslAlignmentResult` с `records`, без `section`. Блоки и выравнивание сохраняют данные #124, `BslLayoutBlock.id` связан с `constructIndex` и может объединять несколько тел. Для `statements` дополнить `ready` полем `methods`. В `targetBslLayout.ts` один раз по запросу получить из `indexFor(model)` и заморозить данные.

- `records: readonly BslStatement[]` в порядке `index.statements`. Из каждой записи явно взять `from`, `end`, `bodyId`, `ordinal`, `segment` (числа) и `methodKey` (строка). Также дать `body:model.bodies[bodyId]` и `range` от начала `codeTokens[from]` до конца `codeTokens[end-1]`. Не раскрывать внутренние `first/last/leading/inlineScope`. Поля readonly. `codeTokens.slice(from, end)` даёт оператор без завершающей точки с запятой. `bodyId` — индекс непосредственного тела в `bodies`. `ordinal` идёт от нуля внутри тела с пропусками на дочерние конструкции. `segment` идёт от нуля внутри метода и меняется на условной директиве.
- `methods: readonly BslStatementMethod[]` в порядке `bodies`, только процедуры и функции. Поля readonly — `bodyId: number` для самого метода, `methodKey: string` по существующей `methodKey(body)` из `flowIndex.ts`, `valid`, `unsafe`, `jumps` — результаты `has(methodKey)` у одноимённых наборов индекса. Вынести функцию ключа в `statementLayout.ts` и использовать в обоих местах. Для остальных внутренних потребителей сохранить её реэкспорт из `flowIndex.ts`. Ключи относятся к одному снимку.

Сохранить границы `buildStatementLayout`. В выдачу входят обычные операторы методов, включая `Возврат` и последний оператор перед `Иначе` без разделителя. Заголовки, конструкции управления, объявления `Перем` и инициализация модуля вне методов не входят. У пустого корректного метода `valid:true`, у отброшенного из-за неоднозначной границы — `false`. `jumps` отмечает метки и переходы, `unsafe` дополнительно учитывает условные директивы. При `valid:false` флаги `unsafe` и `jumps` могут описывать только просмотренное начало. Не применять отсев Flow по `unsafe` или `jumps`. Использовать существующий общий индекс с `blocks`, оформлением пакетов и Flow, не запускать сами эти выборки.

### Совпадающие выборки и отмена чтения

В `targetBslLayout.ts` хранить на цель готовые замороженные ответы `tokens`, `bodies`, `blocks`, `statements` и `alignment`. Ключи для `tokens` и `bodies` — маски фактически запрошенных конечных наборов видов и регионов, значения `exported` и `hasSpacing` с учётом отсутствия, флаги `include`. Нормализовать повторы и порядок списков. Отличать отсутствие отбора от пустого списка и от явно заданного полного набора регионов, который требует классификации. Для остальных трёх методов достаточно отдельного слота. Повтор того же запроса на том же снимке даёт тот же объект ответа, в том числе у соседнего правила и при `Promise.all`. Входы и отмену учитывать независимо до выдачи готового ответа. Для других операций тождество узлов не требует хранения обёрток произвольных фильтров по именам.

В `targetBslLayout.ts` перенести проекцию `queries` в [02](02-sdbl.md). Убрать удержание отклонённых обещаний в `prepared`, `blocks` и бывшем `queries`. После успешного `await getBslAnalysis()` запоминать только синхронно построенные индекс, блоки и данные оформления. Отказ чтения до построения результата передавать потребителю. Повтор после `SourceDataError('cancelled')` обеспечивает штатный `retryCancelled` у `getBslAnalysis/getQueryAnalysis`. Сохранить успешные результаты и порядок обработки прочих отказов. Отмена всей цели прекращает работу.

## ID-126-01-0002. Директивы, вызовы и управление

```ts
moduleInfo(): BslModuleInfo;
readCommonModuleFlags(): Promise<CommonModuleFlags | undefined>;
createBranchTracker(
    all: number,
    resolveFlag: (lowerName: string) => readonly [yes: number, no: number] | undefined
): (directive: BslToken) => number;
```

В `BslApi` оставить действующие определение модуля и чтение флагов. Подключить существующую фабрику из `analysis/bsl/branchTracker.ts`. Сохранить [#39, контракт масок](../task39/04-bsl.md). Биты и интерпретацию имён задаёт скрипт. Общей остаётся лексика директивы, у каждого вызова фабрики собственные стек и активная маска. Пропускать через обработчик все токены `preprocessor` по порядку, включая переходы между ветвями. Возврат `undefined` у обработчика флага оставляет обе возможности. Это оценка возможных контекстов, без обещания точного результата компиляции.

В `contracts/bslCalls.ts`, `ruleApi/bslCallsSelection.ts`, `ruleApi/targetBslCalls.ts` и `execution/targetRunner.ts` различать два исходных множества. В обеих операциях, включая `calls` с `flow`, после проверки аргументов применять прежний порядок `analyzeBslCalls`. Сначала `unsupportedSource` вне BSL и форм, затем `worker-required`, затем `not-applicable` для неприменимого варианта. Это заменяет порядок бывшей секции Flow `calls`. В обе публичные записи добавить `readonly callee:BslToken` по оригинальному токену имени. Для совпадающего места в одном разборе это одна ссылка. Сохранить `calleeName` и `location` для диагностики.

### `bsl.callSites(options?: BslCallSitesSelection): Promise<BslCallSitesResult>`

Цель `bsl`, включая модуль формы. Для цели `form` — `not-applicable`. Вместо `BslCallSyntaxSelection` в новом типе разрешить только `readonly filter?: {readonly calleeNames: readonly string[]}`. Добавить `readonly resolve?:never` для отказа и при передаче прежнего запроса через переменную. В `normalizeBslCallSitesSelection` отклонять присутствие снятого ключа даже со значением `undefined`. В `BslCallSitesResult` оставить поля `BslCallSyntaxResult` с `records` типа `readonly BslCallSyntax[]`.

- Полная выдача — все распознанные `global`, `qualified` и `constructor` во всём модуле, включая инициализацию и `Новый Имя` без скобок. По `calleeNames` отбирать без учёта регистра, `[]` — пустой результат до чтения.
- В `analysis/bsl/callSyntax.ts` перед добавлением голого имени в `global` исключить служебные слова перед скобкой. Вынести именованные предикаты из двух текущих проверок `analysis/bsl/callFacts.ts` — список `возврат|return|новый|new|…|ждать|await` и `neutralExcluded` (`из|по|in|to|выполнить|execute`), использовать их в обоих файлах. Сохранить условия их применения внутри `callFacts` и не распространять новый отсев `callSyntax` на `qualified` и `constructor`. Для `Возврат (Ф());` остаётся только `Ф`.
- При создании каждой записи поместить одну ссылку в `ordered` и группу `byName`. `projectCallSyntax` возвращает для всех `ordered`, для одного имени готовую группу, для нескольких — слияние выбранных групп по `index` в порядке исходника. Не сканировать повторно токены, не сортировать полный набор и не читать модули поставщиков или метаданные. `index === callee.codeIndex`.

**Пример независимого правила.** Пройти `codeTokens` один раз, сопоставляя `index` синтаксической позиции и текущую маску. Для демонстрации двух взаимоисключающих сред установить `all = 3`, `вебклиент → [1, 2]` и `тонкийклиент → [2, 1]`. Одинаковый `Новый МойКласс` внутри двух отдельных `#Если` даст маски 1 и 2. Правило для веб-клиента выбирает только первое место. Массивы `branchContexts` и `possibleSides` остаются полезными для штатных проверок БСП и не ограничивают такую интерпретацию.

### `bsl.calls(selection: BslCallsSelection)` и `bsl.exports({requests})`

`calls` работает внутри методов. Для модуля формы запрашивать от цели `form`. На самой цели `bsl` такого модуля результат `not-applicable`. Сохранить сведения об аргументах, циклах и доступности. Тип выбора и ответ связаны.

- `BslLocalCallsSelection` с `resolve:'none'` — без маршрута. Допустимы `argumentIndexes` и `filter` по `callerMethods`, `calleeNames`, `receiverNames`, `callerSides`, `loopKinds`. Исключить через `?:never` поля `transfers` и `calleeKinds` в фильтре, `providerExports`, `includeSimpleConditionalExports` и `flow` в запросе.
- `BslDirectCallsSelection` с `resolve:'direct'` и `flow?:never` — прежние поля, включая дополнительные отборы маршрута и экспорта. Обе ветви без `flow` возвращают `Promise<BslCallsResult>`, без построения Flow.
- `BslFlowCallsSelection` на общей базе прямого вызова без `flow?:never`, с `resolve:'direct'` и `flow:{excludeLoops?:true,excludeProtectedTryBody?:true,assignmentRun?:…}` — `Promise<BslFlowCallsResult>`. Из старой секции Flow `calls` перенести сведения о `FlowCall`, `statement`, `flowArguments` и `FlowProviderExport`, `uri` и `sourceVersion`. Снять `section`. Оставить прежние условия применимости и причины пропуска. В `BslApi` и SDK после точных перегрузок дать общую для переменной-объединения. `flow:{}` допустим, выбирает позиции с доказуемым контекстом по `flowCalls.candidates`. Это ограничение множества до маршрутизации, даже когда исключения не указаны.

`flow.assignmentRun` требует `minLength`. Типизировать сочетания полей тремя ветвями, исключив недопустимые поля через `?:never`.

| `assignmentRun` | `argumentIndexes` |
| --- | --- |
| Нет или только `minLength` | Необязателен |
| Есть `referenceArgumentIndex` без `literalStringArgumentIndex` и `minDistinctLiteralValues` | Обязателен |
| Есть `literalStringArgumentIndex`, дополнительно возможны `referenceArgumentIndex` и `minDistinctLiteralValues` | Обязателен |

В `ruleApi/bslFlowSelection.ts` оставить проверку числовых границ и вхождения каждой запрошенной позиции в `argumentIndexes` до чтений.

В `execution/targetRunner.ts` пустой список условия в `filter` даёт пустые `records`, `providers` и `complete:true` до чтений. Для цели `form` с `flow` вернуть в этом случае `uri:targetUri` и `sourceVersion` самой формы. Если для запроса использовался модуль, брать оба значения из `ix.model` в `ruleApi/flowCalls.ts`, в том числе при нуле совпадений. Во всех ветвях `calls` поле `argumentIndexes?: readonly number[] | 'all'` определяет состав аргументов. Отсутствие опускает `arguments`, `[]` сохраняет вызовы с `arguments:[]`. Значение `'all'` выбирает все уже распознанные `site.args` по порядку, без расчёта максимальной арности и повторной заявки. Пропущенные позиции не создавать и не перенумеровывать, сохранить `argumentCount`. В нормализаторах `bslCallsSelection.ts` и `bslFlowSelection.ts` для `'all'` считать любую корректную позицию `assignmentRun` запрошенной. Фактическое наличие позиции по-прежнему проверяет `candidates`.

В `projectBslCalls` создавать по мере выдачи аргумента единственную публичную запись `{index,range,literalString?}` по ссылке на исходный аргумент `site.args`, не раскрывать `expression`. Повторный или пересекающийся отбор использует её же в пределах `CallFacts`. В `flowCalls.ts` при построении `flowArguments` брать диапазон из уже выбранного аргумента, не искать его снова через `site.args.find` для каждой позиции. Применять прежние доказательства `referenceIdentity` только для явно указанной позиции серии. Выбор `'all'` сам по себе не запускает Flow, не расширяет чтение метаданных и не меняет разрешение маршрута.

В `analysis/bsl/callFacts.ts` сохранить на `CallSite` ссылку `calleeToken` на токен имени, отдельно от внутреннего строкового `callee`. На `getModuleCalls` один ленивый индекс по `calleeNames`, у полного запроса уже есть `facts.calls`. Кандидаты — одни и те же ссылки. Сохранить предварительный отсев до `projectBslCalls`, в том числе `ix.usable`, границы серий и исключения перед `projectBslCalls(...,true)`. Не менять состав соседей, участвующих в доказательстве серии, из-за индекса имён. Поэтому в режиме `flow` сначала оставить действующий `candidates` на полном входе, затем его отбор. Для `analyzeForm` секция `callArguments` сохраняет собственный `FormCallFilter`. Связь в пределах цели — `callKey` с `key` вызова, а не с индексом токена.

`bsl.exports({requests})` оставляет `BslExportsSelection → Promise<BslExportsResult>`. Для проверки в заданной позиции использовать `sites[].position` и свой `sites[].key`. Пустые `requests` не требуют чтения. Оба метода разделяют существующие `getCallerIndex`, `readIndex`, индексы поставщиков и кэш метаданных. Для каждой заявки отдельно учитывать реальные зависимости, вычислять доступность, `complete` и запрошенные поля. Не переносить готовую выдачу по одному имени или позиции между условиями разрешения.

### `bsl.flow(selection)`

В `contracts/bslFlow.ts`, `ruleApi/bslFlowSelection.ts` и `ruleApi/targetBslFlow.ts` оставить четыре секции. Сохранить действующие результаты, пропуски, `section`, литеральные перегрузки и общую для объединения. Связи `methodKey` и `bodyId` действуют в одном снимке. Сделать readonly также вложенные `kind`, `value` у `FlowCall.flowArguments[].literal` и `FlowProviderExport.parameters[].defaultValue`.

- `controlFlow` — `filter?:{kinds?,topLevel?:true}`, все четыре вида по умолчанию. `branchTails` — без дополнительных полей, одна замороженная выдача на `FlowIndex`.
- `localPatterns` — собрать `kinds?` и поля прежнего фильтра в одном `filter`, без `kinds` выбрать все три поддерживаемых вида. Применять прежние ограничения и сохранять общий распознаватель #123.
- `mutations` — `filter?:{methodNames?,methodCalledNames?}`. Без `methodNames` рассматривать все методы, при явном пустом списке не читать модуль. `methodCalledNames` отбирает `operation:'call'`. В `flowMutations.ts` для `assign` через уже распознанный вызов метода получения строки сохранить `methodCalled` при `chain` независимо от этого фильтра. `rowSourceMethodNames?` оставить на верхнем уровне как сведения об источниках строк, без него список источников пуст. Сохранить ранний выход при отсутствии подходящего метода без построения Flow.

Типы списков из #124. Фильтры нормализовать до текущих внутренних условий. Оставить ленивые индексы `flowIndex`, `getScopes`, `getLocalFacts` и единственное распознавание кандидатов каждого востребованного вида по #123. Для `controlFlow` в `flowIndex.ts` один раз сгруппировать имеющиеся конструкции по виду и `topLevel`, сохраняя исходную позицию. Классификацию `tail` с учётом предшествующих присваиваний вычислять лишь для запрошенных конструкций, сохранять `BslControlFlowFact` по `constructIndex` и возвращать прежние ссылки. При отборе сохранять контекст полного тела для `prior` и `next`.

В `flowMutations.ts` делить `aliasRisks` одного индекса. В его замыкании использовать проверку активности цели (`ix.patterns.check`, полученная из `assertTargetActive`), не захватывать `services.check` первого правила. У текущего правила оставить собственные проверки до выдачи и в циклах. Публиковать кэш метода только после завершения его расчёта. Для `mutations` сначала ограничить методы. Обрабатывать в прежнем порядке только ещё не рассчитанные методы. Сохранять записи по `methodKey` и входному набору `rowSourceMethodNames` (уникальные имена в нижнем регистре в стабильном порядке). Смена входных сведений допускает другой результат. Применять `methodCalledNames` к уже распознанным вызовам. Обычные фильтры по именам методов и вызовов не являются ключами этого расчёта.

В этой группе не принимать `section:'calls'` и `section:'memberAccesses'`.

## ID-126-01-0003. Одна коллекция обращений к полям

`bsl.memberAccesses(options?: BslMemberAccessesSelection): Promise<BslMemberAccessesResult>` заменяет прежнюю специальную секцию. В `contracts/bslFlow.ts` и SDK определить одну форму. В `options` разрешить только `filter?:{access?:readonly ('read'|'write')[], names?:readonly string[]}`. Имена непустые, без учёта регистра. Условия применимости и причины `skipped` прежние, без `section`. В `ready` — `uri`, `sourceVersion`, `records:readonly BslMemberAccess[]` и `incomplete:readonly UncheckedReason[]`. Пустой список в фильтре даёт пустые массивы до чтения. Для остальных фильтров `incomplete` отражает весь расчёт, даже если записи не подошли.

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
    readonly resolution?: MetadataMemberResolution;
    readonly reasons?: readonly MetadataIncomplete[];
}
export interface BslMemberAccess {
    readonly access: 'read' | 'write';
    readonly range: RangeDto;
    readonly receiverRange: RangeDto;
    readonly receiverText: string;
    readonly name: string;
    readonly alternatives: readonly BslReceiverAlternative[];
}
```

Для `receiverRange` использовать начало `tokens[start]` и конец `tokens[receiverEnd - 1]`. Поля `range`, `name` и `receiverText` взять из текущих `chain` и `report`. Для точки это диапазон имени, для индекса — `positionRange` выражения ключа после снятия внешних скобок, у одиночной строки без кавычек. `access = 'write'` только при `write && index === end`, иначе `'read'`. Не передавать `Map`, `Set`, внутреннее окружение и функции. Известные вид и имя объекта сохранять даже без ключей. Заполнять `sourceKey`, `targetKey`, `view`, `section` только из подтверждённых данных. В `reasons` конкретной альтернативы оставить имеющиеся причины неполноты этого шага (ключ и текст), включая причины неизвестной альтернативы. При отсутствии причин поле опустить.

Сохранить ссылки на уже полученные типы. В `receiverType` передавать фактический тип получателя, в том числе тип строки табличной части и тип, найденный внутри `resolvedType`. В `resolution` передавать `result.member` из готового ответа, даже если он неполный. В `resolution.present[i].member` доступен подтверждённый член с `kind`, `origin`, `owner`, `type` и доступным `rowType`. Если результата нет, поле не заполнять. Не копировать и не сериализовать эти объекты. Сохранить штатное распознавание типов в `TargetMetadata.known` через `read/remember` даже при повторном получении готовых фактов другим правилом. Не принимать от скрипта произвольный объект за подтверждённый тип. Вызванные впоследствии самим скриптом операции метаданных принадлежат только этому скрипту.

| Вариант | `state` |
| --- | --- |
| `ref`, `object`, `row` | В зависимости от разрешения конкретного варианта — `present` с подтверждённым `member`, подтверждённое `absent`, `unknown` либо `not-applicable` |
| `structure` | `present` при `value.fields.has(name)` даже при неопределённом значении, иначе `unknown` |
| `literal`, `manager`, `section` | `not-applicable` — механизм доступа к полям объекта или строки к ним не применяется |
| `unknown` | `unknown`, в том числе когда нет уточняющей причины |

В `analysis/bsl/memberAccesses.ts` на каждый завершённый вызов `member(values, name)` в `chain` сформировать ровно одну запись, до применения критерия #25. Порядок записей — порядок обработки звеньев. `alternatives[i]` соответствует `values[i]` и результату `resolveVariant` с тем же индексом. Если `values` нет или код прошёл мимо `member` (вызов метода, выбор строки таблицы или неизвестное имя индекса), записи нет.

На путях `resolveMembers` и `resolveMember` взять данные до `acceptMemberResult`. Для `ref/object/row` при `ready` и `presenceComplete=true` использовать `state` и подтверждённый `member` однозначно соответствующей альтернативы `MetadataMemberResolution`. Если соответствие не установлено, тип не разрешён, ответ `skipped` или `presenceComplete=false`, вернуть `unknown`. Неполный тип значения поля (`typeComplete=false`) не отменяет подтверждённое `present`. Ошибки транспорта и отмену пробрасывать. Использовать только текущие чтения `resolveVariant`.

Сохранить `fieldValues`, `sameVariant`, `merge` и переход `next`. Уже сведённый к `unknown` получатель остаётся `unknown`. Известные `primitive`, `null` и `undefined` видны в `member.type.alternatives` предыдущего звена. В `read-attributes-by-reference.js` запрашивать `{filter:{access:['read']}}`. Перенести критерий из `results.every` в JS, используя тот же выбор первого подтверждённого члена, что и `acceptMemberResult`. Оставить формирование сообщения и `unchecked` без изменений.

```js
const matches = row.access === 'read' && row.alternatives.length > 0 &&
    row.alternatives.every(a => {
        const m = a.resolution?.presenceComplete && a.resolution.present[0]?.member;
        return a.mode === 'ref' && !!m && m.kind !== 'table';
    });
```

### Как разделить семантический расчёт

1. В `execution/targetRunner.ts` на цель оставить существующий `memberAccessIndex` и один `createSourceCache` с записью `{result:Promise<…>,reads:Set<string>}` для неотфильтрованного расчёта `memberAccesses`. В `ruleApi/targetBslFlow.ts` отделить его от проекции. Ввести запись через `getOrCompute` до ожидания. Один успешный проход для совпадающих, разных и параллельных заявок в одном `check` и для следующих правил на этой цели.
2. В начале вычисления создать отдельный `TargetMetadata.forRule` на тех же службах для фактического `ruleId`, со своим `reads`, пустым набором ролей, `assertActive` и `track` инициатора. Он нужен только вычислению. Не захватывать его в готовом результате. Оставить путь пакета #79, порядок, текущие сужения типов и регистрацию `known`. Набор принадлежит расчёту, не содержит посторонние обращения JS.
3. Для каждой заявки отметить `target` и в `finally` после ожидания перенести `reads` в её `usedMetadataReads`, включая попадания в кэш. Отказ или отмена во время расчёта уходят инициатору, повтор другим правилом использует его собственный `forRule`, готовый индекс и успешные чтения. Оставить штатное исключение для `staleSource` у `createSourceCache`. При отмене потребителя после готовности данных сохранить общий успех. Смена цели завершает срок жизни результата.
4. Внутри расчёта хранить позиции звеньев и готовые сведения для `alternatives`. Отбирать по имени и виду доступа только при выдаче, не пропускать промежуточное разрешение и `next`. Построить группы по имени и доступу на тех же позициях. При первой выдаче звена собрать `receiverText` прежним `report`, заморозить запись и сохранить её у этой позиции. Следующий фильтр возвращает ту же ссылку. Не хранить в данных функций, контекстов или токенов отмены.

**Пример независимого правила.** В одной ветви переменная содержит ссылку на справочник А, во второй на Б. В чтении `Ссылка.КодПартнёра` поле есть у А и доказанно отсутствует у Б. Ожидаются две различимые альтернативы и одна позиция имени в общей выдаче. Скрипт отмечает частичное присутствие. В контрольном случае сведения о Б неполны, вторая альтернатива `unknown`, а подтверждённого частичного присутствия нет. Штатная проверка #25 в обоих случаях не выдаёт замечания по этому полю. Когда обе ссылки содержат обычный реквизит, #25 сохраняет исходное замечание, а проверка частичного присутствия молчит.
