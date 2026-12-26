# 04 — Индексирование ключевых измерений регистров (правило C)

**ID-115-04-0001.** Требование проекта: предупредить разработчика/AI-агента при проектировании регистров накопления и сведений, если важные измерения не обеспечены индексом для отбора. Это **проверка метаданных**, не анализ использования запросов, BSL, СКД или статистики базы. Не утверждать, что любой индекс ускорит любой запрос. Основание для идеи — [№652 «Несоответствие индексов и условий запроса»](https://its.1c.ru/db/content/v8std/src/300/200/i8100652.htm), но список имён и эвристика не требование стандарта. [Индексы платформы 8.3.27](https://its.1c.ru/db/content/metod8dev/src/admins/i8101590.htm) описывают автоматические/добавляемые индексы; [пояснение 1С о селективности](https://1c-dn.com/library/optimizing_client_server_applied_solutions_for_SaaS_mode/) объясняет стоимость обслуживания индексов. В каталогах [BSL LS](https://1c-syntax.github.io/bsl-language-server/diagnostics/) и [EDT Code Style](https://github.com/1C-Company/v8-code-style/blob/master/docs/checks/check_index.md) точной аналогичной проверки нет. Два прежних правила A/B не менять.

- Только самостоятельные локальные объявления регистров `AccumulationRegister` и `InformationRegister`; основная конфигурация и собственные новые (не заимствованные) объекты расширений в штатных выбранных источниках. Если схема/принадлежность/заимствование не подтверждены, состояние непроверенности, не считать их самостоятельными. Не проверять чужие модификации, реквизиты, ресурсы, стандартные поля, общие реквизиты, бухгалтерские/расчётные регистры; не смотреть наличие измерения в регистре другого вида. Не требовать создавать отсутствующее измерение. В обычном полном проходе проверять все применимые выбранные цели; в режиме текущих изменений — штатно только соответствующие цели, без собственной Git-проверки.
- По умолчанию точные внутренние имена: `Организация`, `Склад`, `Подразделение`, `СтруктурноеПодразделение`. Сопоставление полных имён case-insensitive, как метаданные 1С, без морфологии/транслитерации, без подстрок, синонимов, типа ссылки и смысловых догадок. Имена в настройке разделены запятой, пробелы по краям убираются, пустые сегменты игнорируются, дубликаты после нормализации — один элемент. Очищенный список = [] без чтения. Пользователь может добавить/исключить свои точные имена, например `Номенклатура, ОрганизацияОтправителя`, английские имена (правило не добавляет их автоматически).
- Не делать обязательного наличия флага `Индексирование` при доказанном автоматически или явно создаваемом подходящем индексе. Для регистра накопления целевой минимум — индекс по измерению как первому ключевому полю основной таблицы **движений** (стандартные системные разделители не считаются при анализе первого объявленного поля). Включённый штатный флаг даёт такой индекс и там, где применимо, индексы итогов; сам по себе порядок измерений не создаёт такого ключа движений. Для регистра сведений целевой минимум — индекс, начинающийся этим измерением (основная таблица). Периодически фильтровать отдельно по дате, рассчитывать применимость планов, оптимальную селективность, состав дополнительного ключа, полноту покрытия итоговых таблиц — за рамками. Дополнительные индексы учитываются при подтверждённом начале ключа целевой таблицы; первая версия доказывает это для точного имени основной таблицы и простого имени ведущего поля. Виртуальный/иной источник, который потенциально создаёт ключ движений/РС и начинается выбранным измерением, но не имеет подтверждённого mapping, означает unknown, не отсутствие. Включённая неключевая колонка и измерение в середине ключа не считаются заменой. Не проверять производительность и не менять порядок измерений автоматически.

**ID-115-04-0002.** Отдельный импортируемый JS `user-rules/register-key-dimension-index.js`, самостоятельный CommonJS `// @ts-check`, документация и changes как в A/B.

| Поле | Значение |
| --- | --- |
| apiVersion | 2 |
| id | register-key-dimension-index |
| version | 1.0.0 |
| minPlatformToolsVersion | 0.9.40-rev18 (минимум сборки разработки, требуемые capabilities должны присутствовать; опубликованный rev18 может не содержать новый capability) |
| requires | [metadata.storageStructure, checkCancellation] |
| execution | worker |
| title | Индексирование ключевых измерений регистров |
| description | Рекомендует проверить индексацию выбранных измерений регистров, когда подходящий ключ не предусмотрен метаданными. |
| area | metadata |
| category | performance |
| sourceKinds | [metadata] |
| defaultSeverity | warning |
| defaultEnabled | true |
| showSuccessBadge | false |
| supportsMetadataObjectType | только AccumulationRegister, InformationRegister, в текущем формате SDK |
| options.dimensionNames | string / «Организация, Склад, Подразделение, СтруктурноеПодразделение» / «Ключевые измерения» |
| options.checkAccumulationRegisters | boolean / true / «Проверять регистры накопления» |
| options.checkInformationRegisters | boolean / true / «Проверять регистры сведений» |

Параметры только данного правила. В README — один новый раздел, ссылка на JS и примеры настроек. Никаких автоправок, автоматического включения отсутствующего пользовательского скрипта, изменения реестра встроенных правил, настроек A/B/прочих правил, версий пакета/зависимостей, релиза. Не заявлять официальную обязательность списка.

**ID-115-04-0003.** Правило вычисляет отсутствие из подтверждённых структурированных метаданных (описание доступа — 04-0005). Следующие условия оцениваются в порядке: явно подтверждённый подходящий ключ → безопасно пропустить, даже если другие факты неизвестны; доказанное отсутствие всех соответствующих ключей → warning; в остальных случаях unknown → не предупреждать. Отсутствующая/непонятная строка enum, невалидная схема, не удалось прочитать дополнительные индексы, неподтверждённые данные о виде регистра / порядке измерений или заимствовании не должны превращаться в отсутствие индекса. Факты продолжительно не хранить в глобалах JS. В одном вызове на цель проверить все подходящие измерения; cancellation до чтения, после и в цикле. Ошибку/отмену не глотать.

| Вид/случай | Подтверждённый существующий ключ (достаточно одного) |
| --- | --- |
| РН (остатки и обороты), любое измерение | штатный флаг Индексировать; явный подтверждённый дополнительный индекс основной таблицы движений |
| РС непериодический (независимый/подчинённый) | первое или единственное измерение (автоиндекс); иначе флаг Индексировать либо Ведущее; явный подходящий дополнительный индекс |
| РС периодический, кроме По позиции регистратора | первое или единственное измерение (автоиндекс по измерениям); иначе флаг Индексировать либо Ведущее; явный дополнительный индекс |
| РС По позиции регистратора | первое или единственное измерение (автоиндекс по измерениям); иначе Индексировать; Ведущее отдельно не является доказательством; явный дополнительный индекс |

Для периодического РС первое измерение при явном флаге может давать дополнительный вариант ключа с Периодом, но для целей этого правила уже существующий ведущий ключ достаточен. Для первого измерения РН флаг не добавляет ещё один ненужный ключ итогов, однако формирует ключ движений. Наличие поля в составном автоматическом индексе после другого измерения не приравнивается к ведущему ключу; первая физическая колонка с общим разделителем не меняет семантику "первое измерение". В режиме РН отсутствие флага не покрывается первым измерением; при наличии дополнительного индекса, начинающегося выбранным измерением и покрывающего движения, требование выполнено независимо от порядка измерений. Не считать отсутствие дополнительных индексов в диагностике вообще доказанным только по отсутствию данных в сыром DTO: они могут быть описаны отдельно. Поддержка явных дополнительных индексов с 8.3.26 (КОРП, [1С 8.3.27](https://its.1c.ru/db/content/metod8dev/src/admins/i8101590.htm)); анализ показывает проектную структуру, не наличие живой КОРП-лицензии или реальные физические индексы.

**ID-115-04-0004.** Одно предупреждение на нарушенное измерение в объявлении регистра, динамический текст: «Регистр накопления “ТоварыНаСкладах”, измерение “Склад”: не предусмотрен отдельный индекс по измерению для отбора записей. Проверьте необходимость индексирования и включите свойство “Индексировать”, если поле используется для частых отборов (соглашение проекта)». Для РС соответственно «Регистр сведений …»; не утверждать, что запрос существует или медленный. В первой версии location = `context.target.uri`, range `{start:{line:0,character:0},end:{line:0,character:1}}` (как существующие metadata checks; точных координат у нового DTO нет; отдельную подсветку элемента в авторской панели не реализовывать). `anchor: 'dimensions[' + JSON.stringify(name.toLowerCase()) + '].indexing'` отделяет несколько находок в одном файле. **Не выдумывать** координаты и не разбирать XML в скрипте ради них. Один warning только при доказанном отсутствии, ссылка №652 как рекомендация, не нормативная обязательность. Не отдавать fix. Для неизвестного результата возвращать `{issues, unchecked, checkedPropertyKeys, unverifiedPropertyKeys}` штатного `PropertyCoverage`: ключ `dimensions[<JSON-string нормализованного имени>].indexing`, причина `register-storage-incomplete`, одна запись общей причины при недоступном объекте без списка ключей; доказанные независимые findings сохранять. `skipped` означает только неприменимость, не отсутствие ошибки; пустой результат [] только если полностью проверено либо проверка не нужна. Примеры:

| Метаданные | Результат |
| --- | --- |
| РН измерения Склад (первое, не индексировано), Номенклатура; доп. ключа движений по Склад нет | 1 предупреждение Склад |
| РН Склад индексирован, Организация индексирована | 0 |
| РС Организация (первое, не индексировано), Склад (второе, не индексировано), Ведущее false | 1 Склад |
| РС Организация (единственное, не индексировано) | 0 |
| РС Склад второе, Ведущее=true, обычный периодический | 0 |
| РС Склад второе, Ведущее=true, по позиции регистратора, Индексировать=false | 1 при подтверждённом отсутствии дополнительного ключа |
| РН Склад — ключевое поле дополнительного индекса, начинающего ключ движений | 0 |
| Склад находится после Организации в доп. ключе или только во включённых колонках | предупреждение только по Склад при отсутствии других достаточных ключей |
| Регистр с реквизитом Склад, измерение СкладОтправителя не в списке | 0 |
| Склад не индексирован, состояние доп. индексов не известно | нет утверждения об отсутствии; skipped/partial |

**ID-115-04-0005.** Нейтральный выборочный доступ SDK/Data: не специальный предикат “это ошибка”, а описание хранения объекта для произвольных последующих правил. Реализация собственная Code Style, без Java/JAR и авторского кода. Договорённость с архитектором: текущий `metadata.members` (имена/типы/присутствие) не даёт позицию и Index/Master; `metadata.properties` no-arg смешивает подтверждённые слои, а обычный `ctx.read()` поставляет полный DTO. Результат JAR `cf-md-object-get` в существующей схеме уже содержит `dimensions[]` в декларативном порядке и `register` с режимом; `MdNamedPropertyDto.indexing` — enum `DONT_INDEX`, `INDEX`, `INDEX_WITH_ADDITIONAL_ORDER`; `master` не передаётся. Строка `register.additionalIndexes` **не** список определений доп. индексов. Существующий `cf-md-additional-indexes-get` есть в MD-Sparrow, но его использование потребовало бы DTO/параметры отличные от авторского MdSparrowParams; не править авторский код и не вводить лишний Java-вызов. Нужны готовые свойства исходного объекта/sidecar. Сверено с main 871c862 и [источником MD-Sparrow rev.1](https://github.com/haronkz-glitch/md-sparrow/tree/v0.8.0-rev.1).

#### Публичный контракт (SDK API 2, новая capability)

В `src/features/codeStyle/contracts/metadata.ts`, `contracts/rule.ts::RULE_CONTEXT_METHODS`, соответствующих declarations в `docs/code-style-authoring/code-style.d.ts` расширить API аддитивно:

```ts
type MetadataStorageSelection = {
  readonly dimensions?: {
    readonly names: readonly string[];
    readonly fields: readonly ('position'|'indexing'|'master')[];
  };
  readonly register?: readonly ('writeMode'|'informationRegisterPeriodicity'|'registerType')[];
  readonly additionalIndexes?: { readonly leadingFields?: readonly string[] };
};
type MetadataDimensionStorage = {
  readonly name: string;
  readonly position?: number; // original zero-based position, never filtered array position
  readonly indexing?: 'DONT_INDEX'|'INDEX'|'INDEX_WITH_ADDITIONAL_ORDER';
  readonly master?: boolean;
};
type MetadataIndexDeclaration = {
  readonly name: string;
  readonly table: string; // raw verified metadata reference; no guessed physical DB name
  readonly indexedFields: readonly string[]; // ordered leading key first
  readonly additionalFields: readonly string[]; // included columns, not key
};
interface MetadataStorageProperties {
  readonly kind: string;
  readonly internalName: string;
  readonly dimensions?: readonly MetadataDimensionStorage[];
  readonly register?: {
    readonly writeMode?: 'INDEPENDENT'|'RECORDER_SUBORDINATE';
    readonly informationRegisterPeriodicity?: 'NONPERIODICAL'|'RECORDER_POSITION'|'SECOND'|'DAY'|'MONTH'|'QUARTER'|'YEAR';
    readonly registerType?: string; // confirmed enum from existing DTO, no guessed default
  };
  readonly additionalIndexes?: {
    readonly declarations: readonly MetadataIndexDeclaration[];
    readonly complete: boolean;
  };
}
// same ready/skipped identity, complete/incomplete envelope as MetadataPropertiesReadResult.
// ready additionally uses narrowed storage-only properties shape; old contract unchanged.
storageStructure(object: MetadataObjectRef, selection: MetadataStorageSelection): Promise<MetadataStorageReadResult>;
```

Требуется явная local identity `{sourceKey,targetKey,view:'local'}` текущего самостоятельного объекта; обычное string ref/composed view и вид объекта вне РН/РС возвращают skipped до чтения. Иное поддерживаемое применение собственных регистров через полученную identity в дальнейшем не привязывать к ID правила; текущая C передаёт `context.target`. Никаких предвычисленных "отсутствует индекс по складу", известных имён, threshold или warning в API. Полный список имён измерений без запроса не возвращать. Фильтр `dimensions.names` точный case-insensitive; массивы names/fields/register/leadingFields normalise lower-case для имён, dedup+sort без изменения порядка объявлений в ответе; пустые names или fields → пустая секция без чтения; empty register requested → empty object/no read; absent additional section → не читать sidecar; `additionalIndexes: {}` → полное определение, `{leadingFields:[]}` → пустое без чтения, arbitrary nonempty exact names → отбирать по первому `indexedFields` после подтверждения **всей** структуры sidecar. Не включать invalid/unknown declaration в выдачу как достоверную, но сохранять `additionalIndexes.complete:false` независимо от фильтра (даже если повреждённый index не прошёл фильтр). Данные неизменяемые. Неправильный тип/неизвестный ключ/дырявый массив/неизвестное имя поля — TypeError или штатное validation skipped до I/O, как существующая selection validation; не запускать вычисление для malformed request. При успешной схеме и отсутствии подходящих имён — `dimensions:[]`, не ошибка. При неподтверждённой схеме/порядке — incomplete, не доказательство отсутствия измерений. Отсутствующие свойства не подменять false/0/default, если реальный формат не гарантирует значение. При любом пропуске нужной части существующий envelope ready/complete=false + reason/incomplete; точечно не отдавать значение неизвестного свойства. При skipped нет доказательств. Отсутствующая `additionalIndexes` (без подтверждённого пустого набора) и `complete:false` не дают вывода «доп. индексов нет».

C один раз на текущий локальный регистр:

```js
const ref = { sourceKey: context.target.sourceKey, targetKey: context.target.targetKey, view: 'local' };
const facts = await context.metadata.storageStructure(ref, {
    dimensions: { names, fields: isInformation ? ['position','indexing','master'] : ['indexing'] },
    ...(isInformation ? {register: ['writeMode','informationRegisterPeriodicity']} : {}),
    additionalIndexes: {leadingFields: names},
});
```

Обязательные capabilities как 04-0002; published rev18 без метода будет отклонён validateRule, поэтому не считать его совместимым, несмотря на совпадающую версию разработки. SDK guide `docs/code-style-user-rules.md` документирует новые выборки, local scope, statuses, source coverage и примеры, без изменения прежней семантики properties/members.

#### Проводка и чтение Data (сохранить существующие границы)

1. `contracts/metadata.ts`/declarations типы; добавить новый `RuleContextMethod` в `contracts/rule.ts`. `core/ruleCatalog/validateRule.ts` уже проверяет список capabilities; убедиться, что новое имя допустимо, а прежний build его отвергает. `ruleApi/metadataApi.ts::TargetMetadata.forRule` новый метод-обёртка на существующий запрос `readMetadataProperties` с **меченым transport selection** `{storageStructure:normalizedSelection}`. Не добавлять новую IPC команду. Внутренний union `MetadataPropertiesRequestSelection = MetadataPropertiesSelection | {readonly storageStructure: MetadataStorageSelection}`, аддитивно в `contracts/sourceProvider.ts`, `core/requests/targetData.ts`, `core/requests/metadataRequest.ts`; валидатор/канонизация selection, unique request key учитывает секции и фильтры, прежние запросы сохраняют старый ключ и response shapes. `execution/targetSources.ts` использует прежний путь, расширяет только тип selection при необходимости. Не переносить чтение на Host: check в Compute, проекция в Data. Freeze/memo/dependency tracking как нынешний metadata API.
2. `sources/metadata/metadataObjectSource.ts::properties` перед вычислением publicProperties/composition ветвиться по маркированной selection. Использовать существующий `readGroup`/local identity/ownership и полный `readGroup.layers[0].properties`, не составлять порядок из sorted members и не объединять заимствованные слои. Не трогать `sources/metadata/composition/metadataPropertyProjection.ts` прежний scalar путь; новая специализированная нейтральная проекция `sources/metadata/metadataStorageStructure.ts` (можно состыковать с действующими helpers) возвращает только выбранные данные. Режимы и dimensions indexing/order из уже прочитанного DTO; положение в оригинальном полном массиве, не после фильтра. Проверить вид/имя target и точный порядок/уникальность declarations; `INDEX_WITH_ADDITIONAL_ORDER` объявлен общим enum, для регистров нет основания считать его допустимым (обычная индексация) → для политики C unknown, если формат не подтверждает этот режим. `registerType` сохранить только подтверждённое enum значение текущего источника, без угадывания.
3. Недостающий `master` прочитать нейтральным supplement из исходного XML/MDO объекта (`fast-xml-parser`, существующий образец `sources/forms/formPropertyRead.ts`). Designer: namespace `http://v8.1c.ru/8.3/MDClasses`, root `MetaDataObject`, прямой `InformationRegister/ChildObjects/Dimension/Properties/Name,Master`; EDT root `mdclass:InformationRegister`, namespace `http://g5.1c.ru/v8/dt/metadata/mdclass`, прямые `dimensions/name,master`. Сопоставить с owner DTO по **однозначному** имени + полному подтверждённому порядку (не по отфильтрованному индексу); `MainFilter` не является `Master`. XML построить/валидировать одноцелевым компонентом Data, запрещены DTD, malformed/unknown namespaces, чужие/вложенные элементы, дубли/конфликты; не использовать регулярные выражения для XML. Явное false сохраняется. Пропущенный Master в подтверждённой штатной EDT 2026.1 `InformationRegisterDimension` нормализуется в false: [закреплённая схема namespace-forest 3984b5a](https://github.com/yellow-hammer/namespace-forest/blob/3984b5abd5258b11bfb43174f0221e5c04299d99/schemas/edt/2026.1/xcore/com._1c.g5.v8.dt.metadata/MdClass.xcore) объявляет primitive `boolean master`, без override default, а `EdtPropertyValues` release объясняет, что EDT опускает EMF defaults. Для других подтверждённых поддерживаемых EDT схем проверить тот же тип/default; при неизвестной — unknown. В [Designer XSD 2.20](https://github.com/yellow-hammer/namespace-forest/blob/3984b5abd5258b11bfb43174f0221e5c04299d99/schemas/designer/2.20/v8.1c.ru-8.3-MDClasses.xsd) Master optional `xs:boolean` без default, поэтому отсутствующий Master в Designer — unknown; только явное false подтверждено. Fixtures обязательны. Не читать owner повторно ради Master при пустом фильтре/не запрошенном поле/отсутствии выбранных измерений.
4. Дополнительные индексы находятся в Designer `<object dir>/Ext/AdditionalIndexes.xml`, EDT sibling `AdditionalIndexes.aindex` рядом с `<object>.mdo`; использовать существующую безопасную адресацию object file и корневые ограничения источника. Designer namespace `http://v8.1c.ru/8.3/xcf/extrnprops`: `AdditionalIndexes/AdditionalIndex[@id]/Name,Table,IndexedFields/Field,AdditionalFields/Field`. EDT namespace `http://g5.1c.ru/v8/dt/md/aindex`: `aindex:AdditionalIndexes/indexes/id,name,table,indexedFields/path,additionalFields/path`. Подтверждённые форматы сверены с [mdclasses](https://github.com/1c-syntax/mdclasses) (конвертеры AdditionalIndexes и тестовые выгрузки; не вводить зависимость от него). Строго валидировать все записи/ключи: каждый index — уникальная декларация с именем/таблицей и непустым ordered indexedFields; included отдельные; неизвестные формы/дубли/смешивание столбцов/неоднозначная принадлежность дают incomplete, а не пустой список. Порядок ключевых полей сохраняется. Имена полей фактической схемы — простые пути для обычных свойств; не нормализовать квалифицированный/виртуальный путь под простой отбор эвристикой. Отсутствие файла допустимо считать пустым лишь при доказанном локальном полном объекте и наблюдённом факте отсутствия штатным FileVersion (ENOENT). Не при permission/I/O/parse failure. Отфильтровать verified rows по leadingFields, не скрывая неизвестность структуры. Если первый ключ сложный/неразрешимый путь вместо простого измерения, `complete:false` или явный unknown для потенциально подходящих имён; не выдавать warning под предположением, что поле не подходит.
5. В C достаточный явный ключ доказан только для `table` равного точному `facts.properties.kind+'.'+facts.properties.internalName`, first indexedField — простое имя текущего измерения (case-insensitive). Документация 1С описывает также дополнительные индексы виртуальных таблиц, но фактическое представление этих ссылок не подтверждено реальными выгрузками РН/РС для данной версии. **Не выдумывать mapping** (Balance/Остатки и т.п.). Если такой потенциально применимый index с совпадающим первым ключом есть, но источник не подтверждён как основная таблица, покрытие unknown → без предупреждения. Открывать новый scope virtual-table index mapping не нужно. Доказанный ключ на другом поле не покрывает выбранное; включённая колонка не ведущий ключ; если первый ключ неизвестный сложный путь — unknown. Обычный `INDEX` или автоключ независимо доказывают достаточность. Не заявлять их реальное наличие в развернутой СУБД: проверяем намерение в метаданных.
6. Переиспользовать существующий 10k metadata cache `sources/metadata/metadataReadCache.ts::cached` / DataReads (без второго cache), ленивый supplement snapshot для текущего сохранённого объекта. Кэшировать целиком факты одного snapshot регистра (owner+нужный sidecar; не отдельный entry на имя/поле/selection), различать назначение/секцию snapshot в existing cache key без копий на каждый фильтр; запрос selection применяется после чтения/из кеша, только выбранные DTO поля пересылаются. Если новый запрос спрашивает ранее не прочитанную секцию, лениво дополнить соответствующий фактический snapshot по тем же версиям, не перезаписывать старые факты более свежими без проверки. Закладывать максимум один чтение/разбор owner supplement на версию и один sidecar на версию в штатном кэше, пакетный запрос для 4 имён. Не добавлять новый Java op, процесс, таймер, планировщик, файловый обход проекта/полные метаданные всего проекта. Переиспользовать `fileVersion(ownerUri)`, `fileVersion(sidecarUri)` (в том числе absence через metadata group / TargetInputs.file), `reads.files`, проверку `saved`/diskVersion до/после чтения, cancellation и invalidation по зависимостям. При sidecar create/delete/edit или смене owner version штатная перепроверка и read cache не должны принимать прежний факт. При неподдерживаемой schema/source — непроверено, не считать пустым. Узкое исключение для changed-only: `core/checkScope.ts::ChangedTargets` фильтрует `isMetadataFile`, а `sources/project/metadataFilePaths.ts::isMetadataFile` не видит `.aindex`; добавить только распознавание `(?:^|[\\/])(?:AccumulationRegisters|InformationRegisters)[\\/][^\\/]+[\\/]AdditionalIndexes\.aindex$` (по существующему helper/нормализации пути), чтобы ChangedTargets поднял каталог регистра до owner .mdo при создании/изменении/удалении sidecar независимо от наличия прежнего dependency. Не расширять отбор всех `.aindex`, Designer XML уже проходит. `core/events.ts` использует isMetadataFile и reverse dependencies; подтвердить create/edit/delete и штатную перепроверку уже проверенной цели по Recorded FileVersion, не вмешиваясь в Host/Store/Dispatcher/author и не создавая новых watchers. Если первый sidecar-only event без ранее записанной зависимости требует адресации, narrow helper owner file по существующему паттерну roleRightsOwner; не добавлять отдельный полный проход.
7. Все пользовательские условия и текст предупреждения остаются в JS, не импортировать production TS из rule, не использовать filesystem/readRelated/read(), analyzeBsl/analyzeQueries в C. Финишная реализация и документирование согласно 02-0005, старые API без изменений output/поведения, A/B неизменны. 
