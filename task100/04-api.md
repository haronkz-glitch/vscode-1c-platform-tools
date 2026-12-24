# 04. API 2, отбор, доставка и актуальность

**ID-100-04-0001 — public API.** Добавить в существующий `context.analyzeForm(selection)` одну явную семантическую секцию `contextAssignments`. Не новый API для одного правила: секция возвращает готовые *факты присвоения и привязки* в том числе корректные/неопределённые и локальные для будущих проверок. Контракт добавить в `contracts/form.ts`, mirror в `docs/code-style-authoring/code-style.d.ts`, описание в `docs/code-style-user-rules.md`. Только существующий requires analyzeForm, новых публичных require/capability нет. Отбор по именам LHS и имён методов массивами (без регистра, AND между заполненными полями, OR внутри массива; `[]` означает ноль). Пустой `selection.select` — ноль, не читать форму и модуль. Неизвестные поля/секции/отборы — штатная ошибка некорректной заявки. Семантические факты не урезать fields; как у bindings/dataPaths допустимо omitted либо fields:[].

```ts
// Фрагмент расширенного discriminated union:
{ readonly section:'contextAssignments';
  readonly fields?: readonly [];
  readonly filter?: { readonly names?: readonly string[];
    readonly methodNames?: readonly string[]; }; }
interface FormContextAssignmentFact extends FormRecord {
  readonly name: string;
  readonly location: { readonly uri:string; readonly range:RangeDto };
  readonly methodName?: string;
  readonly context:'client'|'server'|'client-server-context'|'no-context'|'unknown';
  readonly explicitBinding:'parameter'|'module-variable'|'local-variable'|'none'|'unknown';
  readonly binding:'form-attribute'|'platform-property'|'local'|'not-resolved'|'unknown';
  readonly expectedTypes?: readonly string[]; // канонические типы, если достоверны
  readonly actualType?: string; // только доказанный RHS
  readonly access:'read-only'|'read-write'|'unknown';
  readonly compatibility:'compatible'|'incompatible'|'unknown';
  readonly memberId?: string; // стабильный ID каталога либо корневого реквизита
  readonly reason?: string; // неопределённость, не готовый текст диагностики
}
```
Для этой секции `parts` использует существующий FormPart с record-типа FormContextAssignmentFact и part.status/coverage. Общая identity формы есть в FormAnalysisResult, location относится к **Module.bsl**. Canonical DTO types: Array, Structure, Boolean, String, Number, Date и прочие только подтверждённые нормализованные альтернативы; original имя в name, канонический ID в memberId. Не путать `unknown` и not-resolved; known local/no-context/отсутствие не являются проблемой. Coverage частичное при неизвестной области, RHS или неполном составе, если потенциальная проверяемая цель ещё не разрешена или её тип неизвестен. Полный scope — по запрошенным кандидатам, а не утверждение о полноте всей платформы. В `normalizeFormSelection` сохранить историческое no-arg поведение: `analyzeForm()` выдаёт ровно прежние восемь секций #97 в том же порядке, новая более тяжёлая семантика только с явным выбором. Это уточнение API по #100, Task97 исторически не переписывать. `select:[]` и остальные существующие выборки сохраняют поведение.

```js
const r = await context.analyzeForm({
    select:[{section:'contextAssignments'}]
});
// Другой скрипт может выборочно запросить:
// select:[{section:'contextAssignments',filter:{names:['ПараметрыВыбора'],methodNames:['ПриОткрытии']}}]
```
Никакой сырой BSL/XML, полного token/index/DTO или текста замечаний.

**ID-100-04-0002 — существующий Data transport.** Изменить только наш `execution/targetRunner.ts`, `analysis/forms/analyzeForm.ts`, `analysis/forms/selection.ts`, `formSelection.ts`, `formModel.ts`, `contracts/form.ts`, `execution/targetSources.ts` и перечисленные модули/типовые guard при необходимости.
1. `runTarget` по `sourceKind:'form'`, новый раздел перед Data лениво получает BSL анализ через уже существующий `readRelated(target.form.moduleUri,{optional:true})`. Использовать один promise BSL на назначение. При вызове любого потребителя, в том числе после попадания в cache готовых фактов, **снова регистрировать зависимость для этого ruleId** через existing readRelated (не повторять чтение/анализ). Построить список bare candidates из 02, отобрать по names/methodNames, не читать форму/конфигурацию ради пустого результата либо только доказанно local/no-context. Отсутствующий модуль — zero facts без технической ошибки и отрицательная зависимость; неполный BSL — partial, не known good. Если names:[] / methodNames:[] делают всю section заведомо пустой, не читать даже BSL. Если список кандидатов оказался пуст или состоит только из доказанных local/no-context после анализа модуля, не посылать Data request только ради неё; вернуть готовые пустые/локальные факты, сохранить usedRelatedUris/negative dependency модуля, но не отмечать usedInputs.add('target') без фактического подтверждающего readFormParts/readTarget. Перенести существующее выставление usedInputs.add('target') в ветку после решения о действительном Data-чтении (в том числе при смешанном запросе или другой запрашивающей чтение секции). Иначе `TargetSources.dependencies` сообщает workerFailed о неподтверждённом target-входе. 
2. В рамках того же `SourceRequest {kind:'readFormParts',selection}` отправить одним пакетом остальным выбранным секциям и contextAssignments только **нужные имена**, чтобы Data выбрал подтверждённые корни, main attribute, completeness/ownership и необходимые скалярные сведения. Для contextAssignments внутреннюю форму отбора построить из кандидатов (публичный names/methodNames фильтр не означает отправку полного снимка); `filter.names` = дедуплицированные имена реальных кандидатов; если нет применимых кандидатов, `[]`. В Data `selectFormParts` добавить одну ветку для этого section. Допустимо расширить внутренний FormPartsReply компактной section-projection (ниже); никакого отдельного transport/request kind, запроса на каждое имя, Java-read заново или обращения к Host. Для смешанной заявки новая секция передаётся с другими в том же Data request; пустая новая часть не мешает остальным.
```ts
// Внутренний ответ этой секции (не часть API JS):
{section:'contextAssignments';
 attributes: readonly { key:string; name:string; types?:MetadataTypeDescription }[];
 main?: {key:string; name:string; types?:MetadataTypeDescription};
 rootsComplete:boolean; mainCertain:boolean; own:boolean;
 compatibilityMode?: string; coverage:FormCoverage}
```
`attributes` исключительно matched корни; main может иметь другое имя и нужен только для применимых платформенных типов. Неполные/несколько main не превращать в один достоверный. Версию совместимости при необходимости взять лениво внутренним existing `TargetSources.readConfiguration` в обработчике readFormParts через `FormsReader` и shared root cache. Не пробрасывать весь configuration DTO; если известный root binding уже решил все имена или не требуется версионный член, не читать конфигурацию ради галочки. Не ломать чтение конфигурации прочих целей; отсутствие optional compat у старого DTO допустимо/unknown. Исключить optional internal context из прежних structural replies. При необходимости валидировать shape в существующих `workers/workerProtocol.ts`, `workers/dataProtocol.ts`, request constraints из `core/requests/targetData.ts`; не ослаблять sourceKey/URI проверки. 
3. Объединить projection с BSL assignment facts в `analysis/forms/analyzeForm.ts` через новый `contextAssignments.ts`, который делает разрешение имён/типов из 03. Один общий вызов compact type resolution для необходимых alt (с действующим `metadata.resolveType`, `resolveMembers` где нужно) — применение generic helper, не на каждый токен. Ленивый индекс на назначение, не новый долговечный кэш. В публичном parts вернуть факты в порядке исходных присваиваний, форму результата глубоко заморозить. Регистрация типовых dependencies для каждого потребителя сохраняется. 
4. `DataSession`/admission ожидает действующий form provider; использование `readTarget` для form не должно переносить исходный DTO, не префетчить target. `AnalyzeBsl` как публичный метод по-прежнему только для bsl target, его не вызывать с form из JS. Existing #97 bindings и dataPaths используют один общий связанный BSL snapshot при одновременном запросе. Не вводить публичный standalone метод контекста с произвольным путём/Uri. Не менять Host/Dispatcher/Store, поток результатов, Git.

**ID-100-04-0003 — актуальность.** `execution/targetSources.ts` сейчас записывает optional ENOENT и actual URI связанного модуля в зависимость, form source имеет версии content/config/descriptor, `forms/formReads.ts` проверяет saved/current и existing MetadataReadCache; применять их, а не новый хэш или кэш. Нужный конфигурационный DTO читать с существующим target.configurationVersion/меткой environment текущего источника; чтение для contextAssignments должно быть учтено в действующих учёте использованных входов/derived configuration dependency для каждого ruleId, а не невидимой зависимостью. При изменении/удалении/создании модуля формы, формы, конфигурации (и редком изменении подтверждённой среды при наличии факта) старые результаты не могут показываться актуальными: использовать существующие токены/версионирование/invalidation. `core/events.ts` уже планирует связанную форму при изменении модуля, `core/eventProjects.ts` выбирает активный sourceKind независимо от built-in. Не добавлять второй watcher, не сканировать всё дерево при сохранении. Отмена проверок и stale rejection действуют штатно. Git scope не расширять самовольно, исключённые источники не читать. Отдельно проверить режим когда установлен только новый JS, built-in формы выключены: полная и единичная проверки, исправление/удаление замечания на URI модуля работают.