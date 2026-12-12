# 01 — Актуальность зависимостей

[Task 41](00-index.md)

## ID-041-01-0001 · Появление описания общего модуля

**Сценарий.** В Designer проверить CommonModules/Test/Ext/Module.bsl с двумя вызовами при отсутствующем CommonModules/Test.xml.

```bsl
Message("hello");
PredefinedValue("Catalog.X.Default");
```

Добавить описание того же модуля с ClientManagedApplication=true без изменения BSL. В EDT повторить для CommonModules/Test/Module.bsl и CommonModules/Test/Test.mdo.

**Что подтверждено.** В изолированной пробе runTarget на 58504f4 с подстановкой ответов источника оба исходных правила и проба readCommonModuleFlags при отсутствии файла не заявляли связанных URI. Сообщения давали одну общую рекомендацию, предопределённые значения — ни одной. При повторном запуске со свойствами появились клиентская рекомендация и одно замечание по предопределённому значению. Механизм адресного отзыва по существующим зависимостям сам по себе не обнаруживает такую связь. Проба не моделировала полный файловый наблюдатель VS Code.

**Причина и место.** [`targetSources.ts:128-144`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/targetSources.ts#L128-L144) обрабатывает необязательный отсутствующий файл. [`targetRunner.ts:134-138`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/targetRunner.ts#L134-L138) возвращает undefined до регистрации URI. [`bslExecution.test.ts:234-244`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/test/codeStyle/bslExecution.test.ts#L234-L244) закрепляет отсутствие версионной зависимости. Сверить пути отзыва в [`issueStore.ts:711-754`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/issueStore.ts#L711-L754) и [`events.ts:222-242`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/events.ts#L222-L242).

**Изменение.** Сначала воспроизвести событие создания в реальном проекте с актуальными правилами и исключить уже существующий эквивалентный отзыв. Если результат остаётся текущим, отслеживать факт проверенного отсутствия только для потребителей описания общего модуля. При появлении ожидаемого пути адресно отозвать затронутые результаты, применить штатную политику перепроверки. Не придумывать версию несуществующего файла. Сохранить undefined при отсутствии, различать ENOENT и ошибку чтения, соблюдать границы источника и доверие. Не расширять наблюдение на весь проект.

**Приёмка.** Проверить Designer и EDT в Host и Worker, ноль, одного и двух потребителей. Создать файл после прогона и между чтением и публикацией. При выключенном scanOnSave не публиковать прежний результат как актуальный, при включённом получить те же замечания, что при ручной перепроверке. Соседние модули не перечитывать. Убедиться, что существующий путь по-прежнему учитывается обычной зависимостью. Если сквозной сценарий уже покрыт штатным механизмом, закрепить его тестом и не добавлять второй индекс.

**Дополнительная проверка хранилища.** На имеющемся [модуле без XML](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/58504f438658c193982d8dc1e1e82931c4230224/src/test/fixtures/codeStyle/standalone/CommonModules) текст двух вызовов подан через тестовый provider.read. Использованы TargetSources.request/dependencies, runTarget и IssueStore с подстановкой Uri, workspace и EventEmitter. Обе проверки БСП и проба API 2 дали completed, зависимости пусты, commit успешен. Для Пример.xml получено tracksUri=false, invalidateUri вернул пустой список, прежнее замечание сохранилось. Это воспроизводит поведение хранилища при адресном событии. Проверить отдельно, перекрывается ли оно общим обновлением при создании файла в VS Code.
