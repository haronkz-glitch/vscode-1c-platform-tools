# BSL. Общая структура и выборки для собственных проверок

[Оглавление](00-index.md) · [SDBL](02-sdbl.md) · [Проверки](04-verification.md)

Пути продукта ниже приведены от `src/features/codeStyle/`. Все контракты относятся к API 3. Сохранить быстрые выборки и скрипты #124. Автор новой проверки выбирает объём данных. Если достаточно сведений о методах или вызовах, получать всю модель в скрипте не требуется.

## ID-126-01-0001. Доступ к разобранному модулю

Добавить в `contracts/rule.ts`, `RULE_CONTEXT_METHODS` и автономный `docs/code-style-authoring/code-style.d.ts` два метода.

```ts
analyzeBsl(): Promise<BslAnalysisResult>;
createBranchTracker(
    all: number,
    resolveFlag: (lowerName: string) => readonly [yes: number, no: number] | undefined
): (directive: BslToken) => number;
```

Переиспользовать `analysis/bsl/types.ts` со всеми полями `BslAnalysisResult`, `BslModel`, `BslToken`, `BslKeyword`, `BslBodyKind`, `BslBody`. Не дублировать эти типы внутри продукта. Во внешних декларациях описать весь доступный граф readonly, без импортов из проекта. Для `ready` выдавать `model` с `uri`, `sourceVersion`, `text`, `lines`, `nonBlankPrefix`, `tokens`, `codeTokens` и `bodies`. Для `skipped` сохранить исходную причину `incomplete`, `ambiguous-structure` или `unsupported-preprocessor`.

В `execution/targetRunner.ts` пропустить запрос каждой проверки через `trackAnalysis` и `assertActive` до и после ожидания. Для неподходящего источника — `unsupportedSource`. При `args.length !== 0` отклонить Promise с `TypeError` до `getBslAnalysis()`. Вернуть существующий результат `getBslAnalysis()`. Повторные запросы и вызовы из Layout, Flow, Names, Calls и запросов SDBL должны использовать тот же снимок. Сохранить учёт `target` у каждого потребителя, повтор после отменённого чтения, один успешный разбор и отсутствие изменений в IPC. Структура сама по себе не требует `flowIndex`, поиска вызовов, SDBL или метаданных.

Следовать [#11, правила тел и границ](../task11/02-bsl-analysis.md). Выдавать все распознанные тела в исходном порядке, включая пустые, однострочные и смешанные. Сохранить `parentIndex`, `constructIndex`, `inlineStart`, `inlineEnd`. Имя метода, начало и конец заголовка, граница тела должны ссылаться на те же токены, что элементы общей модели. Отбор `bodySpacing` для пустых строк оставить прежним.

**Пример независимого правила.** Для `Если А Тогда Действие(); Иначе Б(); КонецЕсли;` в методе найти тело `kind === 'else' && inlineStart` и выделить `headerStart.range` слова `Иначе`. Для варианта с `Б();` на следующей строке и для пустого `Иначе` этот критерий ложен, сами ветви доступны.

## ID-126-01-0002. Директивы и вызовы без списка имён

Подключить существующую фабрику из `analysis/bsl/branchTracker.ts`. Сохранить [#39, контракт масок](../task39/04-bsl.md). Биты и интерпретацию имён задаёт скрипт. Общей остаётся лексика директивы, у каждого вызова фабрики собственные стек и активная маска. Пропускать через обработчик все токены `preprocessor` по порядку, включая переходы между ветвями. Возврат `undefined` у обработчика флага оставляет обе возможности. Это оценка возможных контекстов, без обещания точного результата компиляции.

В `contracts/bslCalls.ts` для `BslCallSyntaxSelection` изменить только обязательность `filter`. Синхронизировать `ruleApi/bslCallsSelection.ts`, `targetBslCalls.ts`, `targetRunner.ts` и декларации.

| `analyzeBslCalls` с `resolve: 'syntax'` | Результат |
| --- | --- |
| поле `filter` отсутствует | Все распознанные `global`, `qualified` и `constructor` в порядке исходника, включая места вне методов и `Новый Имя` без скобок |
| `filter: {calleeNames: ['X', 'x']}` | Прежний нечувствительный к регистру отбор, без дубликатов из-за повторённого имени |
| `filter: {calleeNames: []}` | Прежний пустой ответ до чтения модуля |
| `filter: {}`, явно переданный `undefined`, посторонние поля, неверные типы | Ошибка аргументов до чтения |

Использовать один индекс `callSyntax`. Для полной выборки взять ссылки из его групп, упорядочить отдельный список по `index` без нового индекса. Принимать ровно то, что уже распознаёт `callSyntax`. Не менять узкую выборку, не сканировать токены второй раз, не сортировать группы на месте. `index` — позиция в `model.codeTokens`. Сохранить `worker-required` и `not-applicable`, прежние отборы `none/direct`, запрет `syntax` во вложенных запросах Flow и формы. Для разрешения синтаксических мест не читать модули поставщиков и метаданные.

**Пример независимого правила.** Пройти `codeTokens` один раз, сопоставляя `index` синтаксической позиции и текущую маску. Для демонстрации двух взаимоисключающих сред установить `all = 3`, `вебклиент → [1, 2]` и `тонкийклиент → [2, 1]`. Одинаковый `Новый МойКласс` внутри двух отдельных `#Если` даст маски 1 и 2. Правило для веб-клиента выбирает только первое место. Массивы `branchContexts` и `possibleSides` остаются полезными для штатных проверок БСП и не ограничивают такую интерпретацию.

## ID-126-01-0003. Обращения к полям до применения критерия #25

У `analyzeBslFlow({ section: 'memberAccesses' })` оставить подтверждённые обращения по ссылке с прежней полнотой, позициями и различием чтения и записи. Ввести точную дополнительную выборку `{ section: 'memberAccesses', select: 'alternatives' }`. Новое значение отличать по полю `select` в готовом результате. Добавить отдельную перегрузку до узкой, обновить объединения входа и результата в `contracts/bslFlow.ts`, типы `RuleContext`, авторский SDK, `ruleApi/bslFlowSelection.ts`, `ruleApi/targetBslFlow.ts` и `execution/targetRunner.ts`. Не принимать иные значения и лишние ключи. Сохранить условия применимости и `skipped`.

`BslMemberAccess`, `FlowReady`, `BslFlowSkipped` и типы метаданных использовать из действующих контрактов. Включить `BslMemberAlternativesReady` в `BslFlowResult`. Для выбора с `select` в перегрузке возвращать `Promise<BslMemberAlternativesResult>`, без него — прежний `Promise<BslMemberAccessesResult>`.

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
