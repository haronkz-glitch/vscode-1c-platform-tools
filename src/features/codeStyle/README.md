# Code Style · от правила до результата

[Пользовательские правила](userRules/) загружаются из JS, [встроенные](rules/) поставляются с расширением.
[Host](execution/engine.ts) и [Worker](workers/workerEntry.ts) используют один [runTarget](execution/targetRunner.ts).
Он собирает контекст, вызывает `rule.check`, ждёт начатые операции и [нормализует замечания](execution/normalizeIssues.ts).

В [sources](sources/) ищите чтение данных проекта, в [core](core/) — общие запросы, отбор данных и публикацию результатов.

## Где подключить метод

1. Сверьте [декларации JS](../../../docs/code-style-authoring/code-style.d.ts) с [RuleContext и RULE_CONTEXT_METHODS](contracts/rule.ts), для `metadata.*` — ещё и с [MetadataApi](contracts/metadata.ts). [validateRule](core/ruleCatalog/validateRule.ts) проверяет список `requires` правила.
2. Методы верхнего уровня привязаны в [targetRunner](execution/targetRunner.ts), методы `metadata` — в [TargetMetadata.forRule](ruleApi/metadataApi.ts). Локальные факты вычисляют [анализаторы](analysis/).
3. Для чтения у Host проследите [metadata.owner()](../../../user-rules/read-attributes-by-reference.js) в модуле BSL. Запрос `readMetadataOwner` описан в [SourceRequest](core/requests/targetData.ts). [metadataRequestKey](core/requests/metadataRequest.ts) задаёт общий ключ для API и [TargetSources.requestMetadata](execution/targetSources.ts). Входящий запрос из Worker на Host проверяет [handleSourceRequest](workers/workerPool.ts) через [validRequest](workers/workerProtocol.ts).
4. Реализацию [SourceProvider](contracts/sourceProvider.ts) найдите по привязке. [metadataSource](sources/metadata/metadataSource.ts) связывает метод с [MetadataComposition.owner](sources/metadata/composition/metadataComposition.ts), [bslSource](sources/bsl/bslSource.ts) использует ту же привязку для целей BSL.

## Шесть маршрутов по коду

- **Свойство.** [Правило #46](../../../user-rules/right-subordinate-register-update.js) запрашивает `register.writeMode` через `metadata.properties`. От [MetadataPropertyPath](../../../docs/code-style-authoring/code-style.d.ts) перейдите к [проверкам пути](core/metadata/metadataPropertySelection.ts) и [отбору запроса](core/requests/metadataRequest.ts). [MetadataObjectSource.properties](sources/metadata/metadataObjectSource.ts) вызывает [projectProperties](sources/metadata/composition/metadataPropertyProjection.ts), где для `scalars.*` тип проверяет `scalarType`.
- **Связь.** В [#46](../../../user-rules/right-subordinate-register-update.js) `metadata.relations` запрашивает `documentPostingRegisters` в направлении `incoming`. Вид и направление входят в [ключ](core/requests/metadataRequest.ts) и [проверку сообщения](workers/workerProtocol.ts). [Поставщик](sources/metadata/metadataSource.ts) привязывает `readMetadataRelations` к [MetadataConsumers.relations](sources/metadata/composition/metadataConsumers.ts).
- **Факт SDBL.** Для [#35](../../../user-rules/query-ambiguous-field.js) [targetQuerySemantics](ruleApi/targetQuerySemantics.ts) сверяет `nameProblems` с [QUERY_SEMANTIC_FACTS](analysis/sdbl/semanticTypes.ts). От [analyzeQuerySemantics](analysis/sdbl/analyzeQuerySemantics.ts) перейдите к [SelectResolver.addNameProblem](analysis/sdbl/resolution/resolveQuerySelect.ts). [Схемы таблиц](sources/metadata/queries/) поставляет Host.
- **Вызовы БСП.** Для [правила BSL](../../../user-rules/bsp-user-messages.js) метод `RuleContext.analyzeBsl` через [getBslAnalysis](execution/targetRunner.ts) запускает [analyzeBsl](analysis/bsl/analyzeBsl.ts) локально. За флагами общего модуля `readCommonModuleFlags` обращается через [Host](execution/targetSources.ts) к [поставщику метаданных](sources/metadata/metadataSource.ts).
- **Права.** [metadata.roleRights](ruleApi/metadataApi.ts) может [выбрать права](core/metadata/roleRights.ts) из готового полного снимка или запросить `readRoleRights` у [Host](execution/targetSources.ts). Из [исходных прав](sources/metadata/rights/roleRightsSource.ts) [roleRightsResult](ruleApi/roleRightsResult.ts) формирует результат с `effectiveRights`. Критерий нарушения ищите в [#46](../../../user-rules/right-subordinate-register-update.js).
- **Повторное чтение.** [API](ruleApi/metadataApi.ts) записывает ключ в `usedMetadataReads` каждого правила до обращения к кэшу цели. [engine](execution/engine.ts) получает зависимости через [TargetSources.dependencies](execution/targetSources.ts). [Планировщик](core/scanPlanner.ts) передаёт их [хранилищу](core/issueStore.ts). Для метаданных проследите `commitMetadata` → [verifyCurrentVersions](core/store/metadataVerification.ts), для BSL — `commitTarget` → [finalBslVersions](core/store/bslBatch.ts). [Актуальность](core/store/freshness.ts) проверяет билет и ведёт [обратные связи](core/store/inputIndex.ts). [Результаты](core/store/results.ts) отвечают за выдачу, дерево, покрытие и историю.

## Как проверить файлы источников

Для отбора без обращения к диску используйте логического владельца `paths.resolve(file).source`. Для одиночной проверки принадлежности подходит `ensureOwnedUri(project, uri, sourceKey)`. Для набора подготовьте [пути](sources/project/projectSource.ts) один раз или возьмите уже готовые.

```ts
const paths = prepareProjectSources(project);
const files = paths.ownedUris();
const objectVersion = await files.saved(target.uri, target.sourceKey);
const configVersion = canonicalFileUri(configUri) === canonicalFileUri(target.uri)
    ? objectVersion : await files.saved(configUri, target.sourceKey);
```

- `saved` проверяет сохранённость, `ensure` допускает несохранённые изменения. Оба возвращают версию файла. Проверяйте каждое ожидание, даже если пути совпали.
- Для регистрации входов каждого читателя берите [batchFileVersion(fileVersion)](core/sourceVersion.ts) перед обходом. Для немедленной сверки передайте вторым аргументом `'required'` для обязательного файла или `{ expected: inputs }` для прямых входов S9. Для проверки только версии известного файла используйте `persistedVersion`.
- После чтения содержимого, ожидания поставщика и при приёме результата создавайте новый набор. Не вызывайте одиночный помощник в цикле, не кэшируйте физические пути и не определяйте самостоятельно физического владельца или отсутствие файла.
