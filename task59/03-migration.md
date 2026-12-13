# Карта перехода #55–57 на единый API

[К заданию](00-index.md) · [Контракты](02-api.md) · [Привязка исходных вызовов к файлам](../task58/01-architecture.md)

Карта покрывает 42 места базовой ревизии `50c9034`. Считается место вызова в рабочем коде, поэтому один вызов может обслуживать несколько экземпляров. Два использования `readyEntry` учитываются отдельно. Идентификаторы E, M, Q и S связывают строки с исходными материалами. Во всех строках получение или вычисление идёт через `getOrCompute`.

## Панель и представление · 11 мест

| Владелец | Фабрика и область жизни | Что меняется и что сохраняется |
|---|---|---|
| `issuesTreeProvider.ts` · 5 | `createCache` для `rules` по группе, `files` по правилу, `leaves` по файлу, `metadataIcons` по имени. `createWeakCache` для `items` по узлу | Экземпляры дерева до сброса. `peek` при синхронизации и освобождении листьев, `entries` для пар и удаления при сворачивании. У `IssueTreeRuleFiles` брать текущие `children`. Видимость, сортировка, точечное обновление и события остаются у дерева |
| `issueFileMetadata.ts` · 1 | `createWeakCache` по `ProjectRef` на классификатор | Привязать построение путей и описаний. Проверять файл, формат, корень и контекст до получения |
| `editorIssueDecorations.ts` · 2 | Два `createCache` на `refresh`, по URI и по документу | Фильтры и dirty до чтения. Получать замечания внутри фабрики документа с текущим URI. Применять декорации каждому редактору |
| `metadataPresentation.ts` · 1 | `createWeakCache` по `PresentationTarget`, включая neutral | Сохранять индекс `rendered`, регистрацию каждого элемента и выбор диагностики. `delete` перед refresh, `clear` при `clearRenderedItems` |
| `metadataPaletteAdapter.ts` · 1 | Модульный `createWeakCache` по child | Проверки владельца, коллекции и секции до чтения. Фабрика текущего обращения использует owner |
| `metadataBadge.ts` · 1 | `createCache` экземпляра по `stableHash(source, theme, state)` | Передать контекст отрисовки в вычисление. Сохранить предупреждение, кэширование `undefined` и возврат base |

## Планирование · 2 места

| Владелец | Замена | Граница |
|---|---|---|
| `core/scheduler.ts` | `job.ruleSources` → `createCache` с привязанным созданием `CancellationTokenSource` по ruleId. Убрать метод `ruleSource` | Сохранить раннюю отмену, родительский `cancel`, обход `values` и `dispose` в `finally` |
| `core/scanPlanner.ts` | `sourceTokens` → `createCache` по sourceKey на запуск, создание `watch` с текущим снимком и токеном | Освобождение после всех маршрутов, отдельная подписка на попытку перечисления. Здесь же создаётся E3 и отделяется контекст билетов F4 |

## Исполнение и API правил · 15 мест

| ID | Файл и записи | Фабрика и правила переноса |
|---|---|---|
| E1 | `execution/engine.ts` · `ruleProjects` | `createWeakCache` по `ProjectRef` с привязанным клонированием и замораживанием |
| E2, E3, E5 | `execution/targetSources.ts` · `related`, `configurations`, `rights` | `createCache`. E2 при подтверждении зависимостей только `peek`. Для E3 одновременно заменить тип `ConfigurationCache` и места создания в планировщике на запуск, в движке для отдельного вызова и в тестовых клиентах |
| E4 | Там же · `documentReaders` | `createWeakCache` по снимку с привязанной фабрикой потребителя |
| E7, E8 | Там же · `queryReads`, `metadataReads` | `createSourceCache` с живыми `uris`, `groups` и `result`. При подтверждении зависимостей только `peek` |
| E6 | `execution/targetRunner.ts` · `related` | `createCache` по каноническому URI на цель |
| M1 | `ruleApi/metadataApi.ts` · `metadataReads` | `createSourceCache` на цель. Регистрировать ключ у каждого правила, включая попадание |
| M2, M3 | Там же · `typeReads`, `rights` | `createCache` для M2 на правило, для M3 на цель |
| M4, M5 | `ruleApi/metadataApiMembers.ts` · `requests`, внешняя `selected` | `createCache` на правило. Вложенный индекс имён для пакетного чтения остаётся у владельца |
| Q1, Q2 | `ruleApi/targetQuerySemantics.ts` · `data`, `analyses` | `createSourceCache` на цель. В Q1 использовать `peek` для смежных представлений. В Q2 использовать `values` и после готовности `seedIfAbsent(narrow, () => entry)` для ленивой проекции |

Пять мест применяют политику Source. Остальные десять сохраняют исходное поведение отклонённых Promise. Проверки доступа и версии, `track`, учёт зависимостей при каждом попадании, построение проекций и выбор подмножеств остаются у соответствующего владельца.

## Источники · 14 мест

**Четыре внешних слабых кэша** переводятся на `createWeakCache`. Это `metadataInventory.sources`, `metadataComposition.inventories`, `roleRightsSource.compositions` и внешнее хранилище `metadataObjectSource.memberFact`. Сохранять прежнюю идентичность ключей и время жизни каждого владельца.

**Ещё одно место** внутри `memberFact` получает `createSourceCache`. Сохранить раздельные хранилища двух видов данных и повторную регистрацию URI. Один вызов не означает одну общую таблицу.

**Девять версионных чтений** распределяются следующим образом. S1–S7 используют `createHostCache`, S8–S9 — `createPendingHostCache`.

| ID | Точка перехода | Условие и данные, которые нужно сохранить |
|---|---|---|
| S1 | `MetadataInventory.get` | Удерживать только `complete`. Одного `objectsComplete` недостаточно. Повтор после отмены связан с F2 |
| S2 | `MetadataComposition.prepare` | Удерживать только `inventoryComplete`. Перед входом F1. До замены получить предыдущую готовую композицию через `peekReady` |
| S3 | `metadataComposition.readGroup` | Учитывать `view`, `targetKey` и версии всех кандидатов по порядку |
| S4 | `metadataComposition.read` | Ключ `targetKey` и версия. Проверка имени и вида DTO. Переносить только готовые свойства оставшихся ключей |
| S5 | `metadataConsumers` | Индекс `documentPostingRegisters` и упорядоченные версии документов |
| S6 | `RoleRightsSource.read` · каталог `labels` | Только `valid`, сохранить существующую метку среды Code Style |
| S7 | Там же · состав | Внутри проекта выбрать отдельный Host по ссылке на каталог S6 через `createWeakCache`. Далее `source.key` и исходная метка. Удерживать только при `complete && catalog.valid`. Перед входом F1. Дополнительный уровень изоляции не меняет число исходных мест |
| S8 | Там же · DTO прав | Сохранить `revision` и `configurationVersion` в метке. Граница вызова поставщика остаётся прежней |
| S9 | `queryMetadataSource.readLayer` | Сохранить полный ключ `cacheKey:revision:fingerprint`, независимость A→B→A и обход `forMember` |

Оба прежних обращения к `readyEntry` в `metadataComposition.ts` заменить вместе. Чтение предыдущего результата покрывает `peekReady`. При совпадении меток композиции перенос готовых свойств выполняет `copyReadyFrom` с фильтром `current.byKey.has(key)` и токеном. Владелец больше не проверяет поля служебной записи и не мутирует её.

## Завершение перехода

До вывода `sharedMetadataRead.ts` перенести единственную проверку `checkCancellation` в `core/sourceError.ts` рядом с `SourceDataError`. Достаточен параметр `{ readonly isCancellationRequested: boolean }` без загрузки `vscode`. Сохранить класс, код `cancelled` и исходный текст ошибки. Использовать эту проверку в Host и обновить импорты шести клиентов — `metadataInventory`, `metadataObjectSource`, `metadataComposition`, `metadataConsumers`, `roleRightsSource` и `queryMetadataSource`. Предметные проверки отмены не зависят от внутренностей библиотеки.

Вывести из проекта прежние точки входа `core/cache.ts`, `core/requests/sourceCache.ts` и `sources/metadata/sharedMetadataRead.ts`. Не оставлять старые импорты, совместимые реэкспорты или вторую реализацию. Перевести тесты и подмены в тех же изменениях. Предметные индексы, очереди, наборы зависимостей и одноразовые вычисления сохраняют назначение. Списки из аудита остаются историческими материалами.
