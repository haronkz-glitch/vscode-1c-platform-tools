# Фикстуры Code Style

`projects.code-workspace` открывает в Extension Host две папки: отдельную выгрузку `standalone` и существующий шаблон `minimal-1c-project`. В рабочей области задан параллелизм 3, а настройки выгрузки переопределяют его на 2. Маркер `Configuration.xml` и один BSL-модуль в `standalone` — синтетический читаемый источник для проверки публикации Problems при конкурирующих запусках.

`tree.json` — минимальный синтетический DTO по контракту `ProjectMetadataTreeDto` из `metadataTreeService.ts`: корень Конфигуратора и один общий модуль. Он не является выгрузкой реальной конфигурации. Для обновления сверить поля DTO и относительные пути с контрактом сервиса; абсолютный projectRoot намеренно пуст.

Тесты создают и удаляют файлы только во временных каталогах через штатный `createTestWorkspace`. Тестовые правила и небольшие Issue создаются литералами согласно исключению ID-001-12-0008.

MetadataSourceProvider загружается из неизменённого исходника через TypeScript transpileModule в том же Extension Host. Подменены только загрузка внешнего дерева и запуск md-sparrow; идентичность, файловые границы, версии, schema conversion и сам provider выполняются настоящие. Такой способ не требует production-крючков или реальной JVM.

`dto.json` — минимальный синтетический ответ read-only API с `commonModule` и `scalars`; предназначен для проверки сохранения структуры. Для регенерации сохранить компактный ответ `cf-md-object-get` для общего модуля и удалить изменчивые поля, сохранив эти два раздела.

`role-rights-catalog.json` — срез `cf-enum-labels` из JAR MD-Sparrow `0.8.0-rev.1`. В каталоге `io/github/yellowhammer/designerxml/cf/` взяты массивы `rights` из `role-rights.json` для Configuration и Catalog и словарь `objectKinds` из `ui-labels.json`. Оставлены Administration, Read, Delete и подпись справочника. В обоих исходных словарях Language отсутствует. Варианты с правами языка и повреждённым массивом тест формирует отдельно.

## Типы хранимых реквизитов

В `stored-field-types` два компактных синтетических описания одной задачи на XML Конфигуратора и MDO EDT. Файлы `task.designer.dto.json` и `task.edt.dto.json` получены в Windows командой `cf-md-object-get` из md-sparrow v0.6.11 на Java 25. Для XML указан `--schema-version V2_21`. Из ответа оставлены `kind`, `internalName` и используемые правилами коллекции. В узлах сохранены имена, описания типов и вложенные реквизиты. Тесты читают готовые ответы и не запускают JVM.

В ответах обоих форматов любая ссылка без примитивов даёт пустой `types` и `typeSets` с `cfg:AnyIBRef`. Составной тип содержит `xs:boolean` в `types` и `cfg:CatalogRef` в `typeSets`. Для пустой табличной части «Резерв» XML пропускает `attributes`, а EDT возвращает `attributes: []`.

Отдельно состав коллекций проверен через эту же команду на объектах из `tools/golden-snapshots/seed` и `src/main/resources/edt-golden` md-sparrow v0.6.11 с добавленными типизированными полями. Все 12 видов из задачи вернули свои заявленные коллекции в обоих форматах, включая реквизиты адресации `Task` и измерения и ресурсы всех четырёх регистров. Версия поставщика не выдаёт `typeIds` в описаниях типов хранимых реквизитов. Тест передачи `typeIds` использует синтетический DTO. Определяемые типы и характеристики анализируются по имеющемуся описанию, без раскрытия состава.

### Task 119

`task119-cache-probe.cjs` and `task119-cache-legacy.cjs` invoke both SDK selectors in one real Compute worker; only the
source responses at that worker's boundary are supplied by the test. `task119Fixtures.ts`
uses shortened declarations following BSP 3.1.11.189 (mirror
[ОбщегоНазначенияКлиентСервер](https://github.com/VasiliiPRO1C/ssl_3_1_11_189/blob/fcddcd0af1706273455dded439c2fa6c825a6ac0/CommonModules/ОбщегоНазначенияКлиентСервер/Ext/Module.bsl)
and the two message implementations in ОбщегоНазначения / ОбщегоНазначенияКлиент).
Only the headers and an empty body are needed: keep method kind, export, parameter order,
arity, defaults, and `Знач`/by-reference semantics. Collection parameter names are anonymized.
The Designer / EDT projects in the B4 scenario reuse the real metadata layout conventions of
the #111 integration fixture and the pinned release cache of #115.

- **task129/Sale.xml**: минимальный обезличенный Designer-дескриптор заимствованного документа. Сохранены оба реальных состояния `InternalInfo/xr:PropertyState` (ObjectModule и ManagerModule, Extended) из [открытого экспорта](https://github.com/itrous/bsl-analyzer/blob/4e595548285746e10c2fe4386ada5ac434d80a34/crates/bsl-metadata/fixtures/rename/carrier-corpus/extension/Documents/BA095Document.xml#L25-L35); UUID и имя заменены, остальное исключено.
