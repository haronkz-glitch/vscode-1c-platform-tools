# 02 — Нейтральные данные и API

**ID-113-02-0001.** Одна новая опциональная capability `analyzeBslFlow`, а не дополнительный парсер. Причина отдельного имени: старые сборки уже имеют analyzeBslLayout/analyzeBslCalls, но не поддерживают новые поля; requires нового имени даёт штатный отказ импорта старой сборкой. Добавить метод в RuleContext/RULE_CONTEXT_METHODS (`src/features/codeStyle/contracts/rule.ts`), docs/code-style-authoring/code-style.d.ts, существующие контроли manifest/version/type registration и capabilities. Новые типы в contracts/bslFlow.ts (имена ниже нормативны); адаптер в ruleApi/targetBslFlow.ts. Старые analyzeBslLayout({section:'blocks'|'queries'}), analyzeBslCalls, analyzeBslNames, analyzeForm(..) не расширять по умолчанию, никаких новых полей в их результатах, старых require и sourceKinds. На Host worker-required до чтений.

```ts
type BslFlowSelection =
    | {readonly section:'calls'; readonly calls:BslCallsSelection;
       readonly excludeLoops?:true}
    | {readonly section:'mutations'; readonly methodNames:readonly string[]}
    | {readonly section:'controlFlow'; readonly kinds:readonly ('if'|'for'|'while'|'try')[];
       readonly topLevel?:true};
type BslFlowSkipped = {readonly status:'skipped'; readonly section:BslFlowSelection['section'];
    readonly reason:'not-applicable'|'incomplete'|'ambiguous-structure'|'unsupported-preprocessor'|'worker-required'};
```

Ready-проекции discriminated union с status:'ready', section, uri, sourceVersion, readonly records, для calls также providers и complete по принятой модели #111. Типы records ниже; из JS использовать только documented facts, никаких чтений текста/файлов, токенизации, AST/псевдопарсеров и Node. Проверка selection до IO: неизвестные поля/types/index/enum/неподдерживаемый resolve отвергать TypeError, case-insensitive names dedup, пустой фильтр = ready [] без IO. Для calls reuse normalizeBslCallsSelection, resolve:'direct' обязательный для v1; argumentIndexes/providerExports применяются как раньше. 'mutations' и 'controlFlow' только bsl, включая физический module.bsl формы в рамках bsl target как ранее #109 (B отдельно проверяет owner); вызов для source:'form' not-applicable. 'calls' поддерживает bsl и form, bsl target модуля формы not-applicable как #111, один form target. Не расширять маршрутизацию #111 в этой задаче.

**ID-113-02-0002.** Переиспользование. `src/features/codeStyle/execution/targetRunner.ts`: getBslAnalysis/существующий getter formBsl, moduleCalls, providerMethods, metadata и target-level memo. Единожды на соответствующую цель лениво получить результат BslModel из уже сохранённого исходника. `analysis/bsl/statementLayout.ts::buildStatementLayout` — существующий проход #109: добавить к внутренней строке Statement bodyIndex, statementOrdinal, methodKey, позицию непосредственной конструкции и диапазон; сохранять/откатывать индекс целиком **для метода**, если разделители/границы не подтверждены (как scanMethod сейчас). Пустые строки, комментарии, #Область, переменные без операции не превращаются в выполняемые команды. Для функций/процедур использовать BslBody.parentIndex/constructIndex/keyword boundaries. Одно накопление числа операторов снизу вверх по уже готовому дереву; без рекурсивного переподсчёта для каждого родителя. Опциональные факты рёбер, назначения и завершения строятся поверх индекса в Compute, не из строки в JS.
- Вынести общий ленивый accessor этого внутреннего индекса в targetRunner/targetBslLayout (переиспользовать тот же prepared, который видит #109); A и B/C обращаются к одному индексу цели, C не читает SDBL, B не читает XML. Отдельная самостоятельная цель form использует существующий formBsl; никакой повторной токенизации для трёх правил. Модель и индекс ограничены назначением цели, не правила, не глобальной картой модулей. Факты B/C возвращаются только для указанных метода/вида/уровня. Не создавать новую очередь, IPC, Data-кэш, реестр загрузок.
- `analysis/bsl/assignmentFacts.ts` содержит explicit()/binding()/collectVariableNameFacts (#104). Повторно использовать общую минимальную внутреннюю классификацию объявлений, членства в области, простых LHS/RHS, доступных точно (не публичные analyzeBslNames на каждый вызов, не менять DTO старых функций). Учитывать Перем, формальные параметры, модульные переменные (включая Экспорт), переменные циклов, отличия явной переменной от неявного члена контекста; case-insensitive RU/EN. 'none' не означает автоматически local в объекте/форме. Учитывать временные контекстные ограничения. Новую общую функцию держать в analysis/bsl, не выносить проверочную логику в Host.
- Переиспользовать metadataApi.ts / metadataApiMembers.ts (target caches+single-flight) для адресных запросов; отбор имён до I/O, отсортированные/уникальные запросы по известному набору членов. Не вызывать Data для каждого occurrence, синтаксически непригодных мест или C. Использовать публичные filtered MetadataApi.owner, members(...{select:'types',names}), resolveType/resolveMember с существующими provenance/source identities; не придумывать метаданные по совпадению имён.
- Сохранить используемые inputs/reads/dependencies (target, related provider module, metadata/schema, common flags, form context) каждого consuming rule, даже при cache-hit; не переносить все зависимости нескольких разных правил в одно. Cancellation: проверки на длинных циклах, target token для shared parse/index, rule token у собственных чтений/выдачи. Ошибка/cancellation одного не отравляет соседа, повтор допустим только для отменённого shared чтения; freezeSnapshot возвращает detached readonly DTO. Не кэшировать данные старой версии формы/модуля между назначениями.

**ID-113-02-0003.** Базовые neutral факты:
- methodKey — уникальный в модели ключ позиции метода (одноимённые неоднозначные объявления непригодны); methodName, methodKind:'procedure'|'function'; bodyId и ordinal — непосредственное тело и порядок *выполняемых* инструкций в нём, включая конструкции как один item. Для multi-clause IF различный bodyId на ветвь; нельзя склеивать через условие/цикл/Попытка/переход/условный препроцессор. ordinal непрерывный по прямым statement/construct; комментарии/пустые строки не разрывают соседство, посторонний исполняемый statement разрывает. Префиксная часть label/goto, неизвестная ветвь директив, незакрытые/неоднозначные границы — для требующего доказанного прямолинейного порядка участка unknown. region без изменения компиляции сам по себе не логическая ветвь. Не выводить доказанный факт из skipped/ambiguous.
- Простые полные присваивания: нейтральный факт целого LHS и RHS, когда RHS точно один call (не вызов внутри формулы/условия/аргумента, не вызов с хвостом .Member/индексированием). Классификация LHS `local` только подтверждённая локальная переменная (явная Перем либо заведомо локальная неявная в данном контексте), параметры/модульные переменные/поля контекста имеют отдельные состояния. Отбор по именам до metadata reads; для форм использовать существующее ограниченное readFormContext/проверку own root absence, включая платформенный контекст, иначе unknown. Для общих модулей scope proof существующего BSL reader, для object bare-name отсутствие собственного/платформенного члена и отсутствие explicit shadow; при недостатке данных не объявлять локалом.

**ID-113-02-0004.** Calls projection: использовать `analysis/bsl/callFacts.ts`, `callRouting.ts`, `ruleApi/targetBslCalls.ts::projectBslCalls/providerLookup`, `bslCallsSelection.ts`; для новой capability добавить внутренний opt-in enrichment, не менять внешний старый contract. 
```ts
interface FlowCall extends BslCallFact {
  readonly statement?: {
    readonly methodKey:string; readonly bodyId:number; readonly ordinal:number;
    readonly range:RangeDto;
    readonly wholeRhs:true;
    readonly target:{readonly name:string; readonly binding:'local'|'parameter'|'module'|'context'|'unknown'};
  };
  readonly flowArguments?: readonly {
    readonly index:number;
    readonly literal?: {kind:'string';value:string}|{kind:'boolean';value:boolean}|{kind:'undefined'};
    readonly referenceIdentity?: {readonly key:string; readonly bindingName?:string; readonly proof:'known-reference'};
  }[];
}
interface FlowProviderExport extends BslExportFact {
  readonly parameters?: readonly {readonly index:number; readonly byValue:boolean;
    readonly defaultValue?: {kind:'string';value:string}|{kind:'boolean';value:boolean}|{kind:'undefined'}|{kind:'unknown'}}[];
}
```
flowArguments только запрошенные argumentIndexes и доказанная literal/identity; пропущенный позиционный slot виден по отсутствию факта/старому args + argumentCount, не путать invalid required slot и явный Undefined. Дешёвые синтаксические filters + excludeLoops до provider/metadata чтений. excludeLoops означает **все** позиции внутри или заголовках for/foreach/while, включая header, который #111 не считает повтором; учитывать предков body, отсеять весь loop construct, не менять BslCallFact.loop старого API. providerExports only requested pairs; optional formals выбранных export индексировать при том же читателе деклараций (signature() в callFacts.ts уже различает literal defaults). Не исполнять выражения, не угадывать defaults/arity. Сохранить существующую узкую conditional availability #111 (простое NOT MobileStandaloneServer, совпадающие guard/сторона).
- route proof: exact actual common module receiver unshadowed и доступный уникальный экспорт на server-side, как #111, включая &НаСервере / &НаСервереБезКонтекста формы, доказанный server-only общий модуль, объектный/manager при доказанной серверной ветви #Если Сервер Тогда и подтверждённом owner. Не переопределять route на unknown caller, не объявлять объектный модуль автоматически server-only (толстый клиент, внешнее соединение). Только совпадающие scope/provider name/availability. Existing provider index one read per distinct module. Не расширять #111 для unguarded manager/object.
- Raw аргументы брать из уже выделенных positional spans callFacts; raw path не заменяет legacy bound(raw), который потеряет локал — для нового proof отдельно сохраняется syntactic identity. Поля не вычислять runtime. referenceIdentity — подтверждённый bare local, присвоенный один раз и без последующей записи/escape до группы из известного ref-источника в том же прямолинейном участке, либо непосредственно подтверждённый собственный reference-атрибут/Ссылка текущего объекта (без индексов/функций/составных цепочек), явный ЭтотОбъект если доказан контекст, либо bare локал из него. Адресный тип члена должен быть complete и только reference alternatives. Не опираться на суффикс «Ссылка» или неизвестный formal. Учитывать отсутствие изменения значения на конкретном участке, unknown by-ref escape, shadow и несовпадающий owner. Для известного manager resolver использовать небольшую нейтральную закрытую таблицу платформенных операций: Справочники/Catalogs.<actual name>.НайтиПоКоду/FindByCode, НайтиПоНаименованию/FindByDescription, ПустаяСсылка/EmptyRef; Документы/Documents.<actual name>.НайтиПоНомеру/FindByNumber, ПустаяСсылка/EmptyRef. Предикат: ровно такая цепочка на RHS, подтверждённый объект метаданных нужного kind, root не перекрыт локальным/контекстным именем. Речь о типе результата, не об успешном поиске. Можно переиспользовать тот же нейтральный минимальный resolver, не переносить старый JS type-flow и не править его. Ключ включает scope конкретного определения / owner + имя члена, а не просто текст; alias с неизвестным значением не связывать. Вызовы между определением локала и группой, способные менять его/состояние, прекращают доказательство, кроме подтверждённого собственного BSP чтения для фактической ссылки; используем documented API без преобразования predefined string. Никакого general reference inference. Не принимать строковое имя предопределённого (ByRef реального БСП).
- Данные A проецировать только для совместимых candidate call sites (до metadata доказать wholeRhs, порядок, literal field, приблизительную соседнюю группу), уникальные receiver/owner/manager candidates в metadata requests; не загружать всё содержимое provider/owner/формы на клиент скрипта. Не требовать доказательства полей, названных динамически, или полного анализа процедур БСП; это рекомендация по известному контракту, не проверка runtime.

**ID-113-02-0005.** Mutations projection (нейтральный write path, не policy):
```ts
interface BslMutationFact {
    readonly methodKey:string; readonly methodName:string; readonly methodKind:'procedure'|'function';
    readonly parameterCount:number; readonly requiredParameterCount:number; readonly location:IssueLocation;
    readonly target:{
      readonly rootKind:'bare'|'self'|'row';
      readonly rootName:string;
      readonly binding:'none'|'local'|'parameter'|'module'|'unknown';
      readonly memberName?:string;
      readonly rowOwner?:{readonly name:string;readonly explicitSelf:boolean; readonly binding:'none'|'unknown'};
    };
    readonly operation:'assign'|'call';
    readonly methodCalled?:string;
}
```
Отбор exact methodNames перед owner запросом. Публиковать только подтверждённые формы простого присваивания своего bare identifier / explicit ЭтотОбъект/ThisObject.member / table row field; либо вызов на непосредственном table-value. Для строк: explicit table[index].field (доказан синтаксис индекса) и table.Add/Insert(...).field, а также row-local, определённый через `Для каждого Строка Из Товары` с подтверждённой прямой коллекцией, либо из присваивания результату Add/Insert/индексу в одном прямом участке. Не вычислять индекс или содержание строки; нейтрально отразить принадлежность **именно** к таблице и имя поля. Отсутствие последующей смены iterator/alias или передачи неизвестному ByRef подтверждать локально до mutation site; при unknown пропуск. Для bare/self/table root отдавать факты только если явная область и контекст proof достаточно точны (ЭтоТОбъект не затенён, нединамический); local/module/parameter bindings не становятся собственным root. Не требовать отсутствия ВСЕХ ранее присваиваний bare root (в объектном модуле bare assignment может быть самим реквизитом). Не отдавать результат чтения, комментарии, `Товары.Итог`, чужие object paths, непрямое динамическое исполнение, цепочки через неизвестный вход. Поддерживать таблицу.Добавить() в любом выражении RHS и table.Add().field =... как один site: не размножать один факт на ту же lexical запись. Не проверять распространение мутаций через helper calls. 
В rule B использовать owner proof/filtered members/types/rowType из существующих Meta API (различать types vs presence — presence не отдаёт member.kind). Собрать уникальные candidate roots, одним запросом owner members(types); затем выбранные columns конкретной table row type batched на один table; решать политику persisted kind/операции в JS. В platform нет №465, имени ПриЗаписи или списка «плохих» реквизитов; filter передаёт скрипт.

**ID-113-02-0006.** Control flow projection:
```ts
interface BslControlFlowFact {
    readonly methodKey:string; readonly methodName:string; readonly methodKind:'procedure'|'function';
    readonly kind:'if'|'for'|'while'|'try'; readonly keywordRange:RangeDto;
    readonly topLevel:boolean; readonly branches:readonly ('then'|'elsif'|'else'|'body'|'try'|'except')[];
    readonly bodyOperatorCount:number;
    readonly tail:
      | {readonly kind:'method-end'}
      | {readonly kind:'sole-bare-return'}
      | {readonly kind:'sole-value-return';readonly range:RangeDto;
         readonly valueKind:'literal'|'initialized-local'|'parameter'|'unknown'}
      | {readonly kind:'other'|'unknown'};
}
```
Для пригодного IF без Else/ElseIf branches=['then']; считать обычные исполняемые команды и вложенные конструкции по одному с их содержимым, не root IF/закрывающие слова/комментарии/пустые/объявления; return/raise как обычные команды внутри тела, не финальный возврат вне IF. Многострочная инструкция = один оператор, несколько через ; = несколько. Не менять ordinaryCount для #109. TopLevel означает непосредственный method body (не внутри IF/loop/try), tail вычислять из полной последовательности этого же тела. Sole value return — единственный следующий оператор, expression простой литерал (Boolean, Undefined, Null, number, date, string) либо доказанный локал, инициализированный до IF на этом же прямом пути, или формальный параметр; read-only proof scope, не произвольный field/call/dynamic expression. Не выводить tail из nominal range, если unknown conditional preprocessor/goto/label/неполный method. Достаточно консервативной проверки границ, не строить весь control flow graph. For/while/try branches могут использовать те же нейтральные факты для будущего SDK, без новых диагностик сейчас.
