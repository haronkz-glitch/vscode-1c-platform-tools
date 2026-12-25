# 02 — Нейтральный API вызовов и маршрутов

## Публичная форма

**ID-111-02-0001.** Добавить `contracts/bslCalls.ts`, новый метод `RuleContext.analyzeBslCalls`, запись `RULE_CONTEXT_METHODS`, публичные типы в `docs/code-style-authoring/code-style.d.ts`. API2, не меняет существующие signatures или DTO. Пример точного контракта (readonly всех полей/коллекций; RangeDto/IssueLocationDto существующие типы).

~~~ts
type BslCallSide = 'client' | 'server' | 'both' | 'unknown';
type BslCallTransfer = 'client-to-server-context' | 'client-to-server-no-context' | 'same-side' | 'unknown';
type BslCallKind = 'formMethod' | 'commonModule' | 'other' | 'unknown';
type BslLoopKind = 'for' | 'while';
type BslCallFilter = {
  callerMethods?: readonly string[];
  calleeNames?: readonly string[];
  receiverNames?: readonly string[];
  callerSides?: readonly BslCallSide[];
  loopKinds?: readonly BslLoopKind[];
  transfers?: readonly BslCallTransfer[];
  calleeKinds?: readonly BslCallKind[];
};
type BslCallsSelection = {
  resolve: 'none' | 'direct';
  filter?: BslCallFilter;
  argumentIndexes?: readonly number[]; // explicit positional indexes, zero-based
  providerExports?: readonly { receiverName: string; methodNames: readonly string[] }[];
};
type BslExportFact = {
  name: string;
  kind: 'function' | 'procedure';
  parameterCount: number;
  requiredParameterCount: number; // 1 + last required position, 0 if no required positions
};
type BslCallFact = {
  key: string; // stable within saved module version: existing call anchor
  callerMethod: string; callerSide: BslCallSide;
  calleeName: string; receiverName?: string;
  calleeKind: BslCallKind; transfer: BslCallTransfer;
  location: { uri: string; range: RangeDto }; // callee identifier, not argument
  loop?: { id: number; kind: BslLoopKind; keywordRange: RangeDto; phase: 'body' | 'condition' };
  // nearest loop that actually repeats this evaluation; absent outside repeated part
  argumentCount: number; // positional slots; zero when empty parentheses
  arguments?: readonly { index: number; range: RangeDto; literalString?: string }[];
  providerName?: string; // only for proven resolved direct common module
};
type BslCallsResult =
 | { status:'ready'; complete:boolean; records: readonly BslCallFact[];
     providers: readonly { name:string; exports:readonly BslExportFact[] }[] }
 | { status:'skipped'; reason:'not-applicable'|'incomplete'|'ambiguous-structure'
     |'unsupported-preprocessor'|'worker-required' };
~~~

Normalize strict (known own keys only; enum values; arrays nonempty strings or empty array, nonnegative safe integer indexes; case-insensitive identifier match, enum exact; selected literal strings not normalized). Reject invalid/unknown options with TypeError before IO. Filter keys AND, entries OR, omission means no constraint, [] means empty ready with no IO. If no filter, returns all lexical calls in supported saved module. resolve:'none' performs no semantic reads, transfer/kind='unknown', not allowed to request providerExports/transfer/calleeKinds filters. resolve:'direct' attempts only supported direct routes; exact filters never convert an unknown route/side to a match. No full list of provider methods; providerExports is opt-in selection for actual matching direct receivers only, names requested per receiver. Duplicate names normalized by case. Providers grouped once by canonical name, no repeated declarations in every call. Only proven unique unconditional exported methods with completely understood signature appear in exports; absent/unknown signatures simply not included; this is NOT a complete list of all exports. Return deterministic order (call sites by lexical location, grouped providers/exports stable canonical order), frozen DTO, no raw token/AST/body/source bytes. Empty/unsupported targets do not cause Data reads. Filter fields and ranges are neutral, no rule criteria or messages.

## Готовые синтаксические сведения

**ID-111-02-0002.** В `analysis/bsl/callFacts.ts` использовать существующие indexModel/methodScope/callFacts и сохранённый BslModel. Сохранить call site даже если args.length===0 (сейчас if(args.length) теряет его); не создавать call sites для объявления метода, конструктора Новый, строки/комментария, доступа через вычисляемый/составной receiver как будто это direct commonModule. Сохранить существующую структуру args и старый shadowed для #102/#107. Добавить neutral calleeRange, positional argumentCount, optional literalString только для единственного корректного однострочного токена строкового литерала (снятие внешних кавычек, штатное BSL удвоение кавычки; не конкатенация/вычисляемый текст). Не публиковать текст аргументов целиком; только явно выбранные индексы, отсутствующие позиции не создают аргумент. Добавить к внутреннему method index kind и count/required count над уже найденными границами параметров; не определять тип. Неполная/неоднозначная сигнатура не доказывает экспорт с подходящей сигнатурой. Поддерживать русские/английские ключевые слова и регистронезависимые имена.

Новый direct receiver proof дополнительно учитывает потенциальное затенение имени переменной (параметр, Перем, модульная переменная, любая явная запись/переменная цикла с этим именем в текущем методе, в том числе после места вызова). Переиспользовать pre-scan methodScope вместо CFG; старую семантику shadowed не менять. Вызов с `ОбщегоНазначения = ДругойОбъект` после места внутри цикла тоже не доказан.

**ID-111-02-0003.** Заполнить loop с общей структурой body (BslModel.bodies, parentIndex/constructIndex, headerStart/headerEnd/boundary), не из числа строк/не через RegExp. Сканировать границы и call positions в порядке токенов, O(tokens+bodies+calls), без поиска всех блоков на каждый call. Повторяемый участок FOR/FOR EACH — только тело после Цикл/Do до КонецЦикла/EndDo; выражение коллекции/границ в заголовке однократно для этого цикла. WHILE: условие и тело потенциально повторны. Если заголовок внутреннего FOR расположен в теле внешнего цикла — принадлежит внешнему повторяемому участку. Выбрать ближайший повторяющийся loop. Внутри IF/TRY/глубокой вложенности наследовать применимый внешний цикл. Не экстраполировать через другие процедуры/функции. Один факт на lexical call даже при вложенности и нескольких args. Повтор не означает доказанное число итераций. Область метода/директивы/препроцессор как в старом индексе; неизвестные/неполные ветви не превращать в definite. Новые JS никогда не обходят AST.

## Подтверждённые прямые маршруты

**ID-111-02-0004.** Из `analysis/forms/callArguments.ts` извлечь переиспользуемые простые neutral helper-ы local route/common descriptor/verified declaration (при необходимости `analysis/bsl/callRouting.ts`); не переписывать старый route и не менять существующие callArguments output либо старый порядок фильтра arg types → metadata. Для новой проекции сначала дешёвые caller/callee/receiver/loop filters и разрешённость direct target; только потом IO. `form` использует существующий readRelated(moduleUri) + formBsl/formCalls memo, bare local route из unique nonconditional form method: клиент→сервер с контекстом / без контекста, same-side отдельно. Метод без директивы в управляемой форме — серверный по существующему compileSide. Двойная сторона + неподтверждённый препроцессор → unknown, `&НаКлиентеНаСервереБезКонтекста` с клиентской стороны same-side. bare local на adopted form: не подтверждать до собственного/полного контекста; unresolved/extension interception → unknown. Для qualified call — clean simple receiver (без computed/лексического затенения), подтверждённая собственная управляемая форма и отсутствие одноимённого корневого реквизита, динамического неопределённого контекста; переиспользовать Data projection readFormParts (внутренний callArguments с selected names, без вызова argumentType): существующая ownership, rootsComplete, dynamicAttributes, compatibilityMode проверки. Не читать всю форму ради local route в own form без кандидатов с receiver; один адресный projection нужных имён на consumer. #102 сохраняет те же проверки и не получает zero-arg facts.

Для обычного BSL (`bsl`) exclude форма (через moduleInfo.kind; возвращать skipped not-applicable). Для resolve:'direct' никогда не назначать сервер всем по compileSide(''). Подтверждённая серверная сторона common module — evidence source-local readCommonModuleFlags, однозначность владельца; server=true, clientManagedApplication=false, clientOrdinaryApplication=false и externalConnection=false; если контекст смешанный, неизвестен или флаги неполны — side=unknown (если существующий строгий side proof не устанавливает единственную сторону). Другие доказанные серверные модули — только явный session/service, а также object/manager/recordset при подтверждённом owner.moduleKind, серверной семантике платформы и отсутствующем одноимённом корне (полная metadata.members presence по выбранным именам + отсутствие неопределённых форм/расширений). Не применять heuristics по суффиксу метода. Для unsupported module context не строить проектный граф, возвращать unknown. Никаких утверждений «сервер» из kind:'other'. Если owner/provenance не обеспечивает подтверждение, молчать. Доказанную часть фактов возвращать, неизвестная не создаёт предупреждения.

CommonModule: metadata.properties('CommonModule.' + receiver,{select:['commonModule.server','commonModule.serverCall','commonModule.clientManagedApplication','commonModule.clientOrdinaryApplication','commonModule.externalConnection','commonModule.global']}) на каждый уникальный отфильтрованный receiver. Подтвердить actual exact metadata identity, expected complete flag, одну непротиворечивую provenance (без неоднозначных layers); если provider global или есть неопределённость контекста, unknown. Клиент→сервер требует server=true/serverCall=true/нет клиентского выполнения. Сервер→сервер допускает serverCall=false (routes same-side); не открывать все такие provider modules для клиента/#102. По moduleFileOf/readRelated проверить фактическое уникальное unconditional exported объявление callee и side, для providerExports только запрошенные имена. readRelated optional missing, incomplete method declaration, nonexport/conflicting/conditional → unknown/no matching diagnostic, no name-based guessing. Нельзя утверждать, что модуль именно поставка БСП только по имени; скрипту достаточно стандартно именованного совместимого API, без сканирования всех подсистем, без версии как подстроки комментария.

**ID-111-02-0005.** `execution/targetRunner.ts`: выбрать helper `ruleApi/targetBslCalls.ts` (normalize, projection, вызов resolver) с ленивой memo Bsl CallFacts на assignment (bslAnalysis/getBslAnalysis для bsl; formBsl/formCalls для form вместе с #102/#107). Общие peer providerMethods по (uri,version) как сейчас, не новый глобальный индекс. Не копировать форму через другой XML parser и не выполнять полный BslModel заново для двух новых rules. Общие call facts и provider index содержат только структурные сведения; authorization/resolution и учёт зависимостей каждого consuming rule отдельны: RuleMetadata/readRelated вызываются для его актуальных входов даже при memo hit. Передавать только нужные имена, оптимально один запрос context на форму и один metadata.properties + один индекс provider на уникальный выбранный receiver, не по каждому CallSite; опциональный metadata.owner один раз и presence в одной выборке для доказанных object targets. Не повторять provider parse при двух потребителях задания, без межзаданийного кэша. Для `resolve:none` не читать provider/form metadata.

Новый метод worker-only: `requiresWorker` по actual isMainThread/ref.kind, skipped worker-required до чтения; поддерживаемые sourceKinds bsl/form, остальные unsupportedSource как действующие API. `track`/assertActive до и после await, при общей memo вычислять на assertTargetActive (не cancellation одного consumer); прерывать длинные циклы через штатный check. Каждый потребитель регистрирует target/form dependency, metadata reads/related URIs включая cached reads; проверить ревизию модуля/флагов/слоёв/формы/экспортов на повторном проходе штатной инвалидацией. Отмена/ошибка инфраструктуры — как в существующих API (не скрывать), неполные доказательства — skipped/complete false, не выдавать ложные findings. Не вводить новые IPC endpoints, при необходимости использовать существующий internal readFormParts selection с именами; Data provider сохраняет старую форму результата. Если оба правила отключены — ноль вызовов новой проекции и новых чтений.

**ID-111-02-0006.** Документировать public selection, unknown/not-applicable, exact range, rule-independent facts, providerExports only requested actual exports. Синхронизировать contracts/docs/RuleContext method allowlist/WorkerRules штатно. Никаких изменений старого callArguments API, отдельное правило №487 не вызывает analyzeForm(callArguments) или argumentType(), отдельное №436 не вызывает metadata API самостоятельно, оба вызывают новый API один раз.
