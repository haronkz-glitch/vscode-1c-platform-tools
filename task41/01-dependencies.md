# 01 — Актуальность зависимостей

[Task 41](00-index.md)

## ID-041-01-0001 · Появление описания общего модуля

Потребители — `bsp-user-messages` и `bsp-predefined-values`, метод `readCommonModuleFlags`.

**Сценарий.** В Designer проверить CommonModules/Late/Ext/Module.bsl с двумя вызовами при отсутствующем CommonModules/Late.xml.

```bsl
Message("hello");
PredefinedValue("Catalog.X.Default");
```

Добавить описание того же модуля с ClientManagedApplication=true без изменения BSL. В EDT повторить для CommonModules/Late/Module.bsl и CommonModules/Late/Late.mdo.

**Воспроизведено в установленном VSIX.** Штатная сборка на [849da4d](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/849da4d), VS Code 1.150.0, md-sparrow 0.8.0, Java 25. В проекте Designer включены все источники, проверка всех файлов и scanOnSave. До создания Late.xml выдача listIssues была ready с одной общей рекомендацией. Наблюдатель VS Code зарегистрировал создание XML с Name=Late, ClientManagedApplication=true и ReturnValuesReuse=DontUse. Configuration.xml и модуль не менялись. Спустя пять секунд статус оставался ready с прежним ID, новых заданий Worker для модуля было ноль. В качестве контроля в конец BSL добавили перевод строки. Одно задание на девять JS вернуло две клиентские рекомендации. Сам факт создания XML должен отозвать прежний результат и привести к тому же пересчёту без изменения BSL.

**Проверка механизма.** В изолированной пробе runTarget на 58504f4 с подстановкой ответов источника оба исходных правила и проба readCommonModuleFlags при отсутствии файла не заявляли связанных URI. Сообщения давали одну общую рекомендацию, предопределённые значения — ни одной. При повторном запуске со свойствами появились клиентская рекомендация и одно замечание по предопределённому значению. Механизм адресного отзыва по существующим зависимостям сам по себе не обнаруживает такую связь.

**Причина и место.** [`targetSources.ts:128-144`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/targetSources.ts#L128-L144) обрабатывает необязательный отсутствующий файл. [`targetRunner.ts:134-138`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/targetRunner.ts#L134-L138) возвращает undefined до регистрации URI. [`bslExecution.test.ts:234-244`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/test/codeStyle/bslExecution.test.ts#L234-L244) закрепляет отсутствие версионной зависимости. Сверить пути отзыва в [`issueStore.ts:711-754`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/issueStore.ts#L711-L754) и [`events.ts:222-242`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/58504f438658c193982d8dc1e1e82931c4230224/src/features/codeStyle/core/events.ts#L222-L242).

**Изменение.** Отслеживать факт проверенного отсутствия только для потребителей описания общего модуля. При появлении ожидаемого пути адресно отозвать затронутые результаты, применить штатную политику перепроверки. Не придумывать версию несуществующего файла. Сохранить undefined при отсутствии, различать ENOENT и ошибку чтения, соблюдать границы источника и доверие. Не расширять наблюдение на весь проект.

**Приёмка.** Проверить Designer и EDT в Host и Worker, ноль, одного и двух потребителей. Создать файл после прогона и между чтением и публикацией. При выключенном scanOnSave не публиковать прежний результат как актуальный, при включённом получить те же замечания, что при ручной перепроверке. Соседние модули не перечитывать. Убедиться, что существующий путь по-прежнему учитывается обычной зависимостью. Покрыть сквозной сценарий регрессионным тестом.

**Дополнительная проверка хранилища.** На имеющемся [модуле без XML](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/58504f438658c193982d8dc1e1e82931c4230224/src/test/fixtures/codeStyle/standalone/CommonModules) текст двух вызовов подан через тестовый provider.read. Использованы TargetSources.request/dependencies, runTarget и IssueStore с подстановкой Uri, workspace и EventEmitter. Обе проверки БСП и проба API 2 дали completed, зависимости пусты, commit успешен. Для Пример.xml получено tracksUri=false, invalidateUri вернул пустой список, прежнее замечание сохранилось. Это согласуется со сквозным экспериментом на штатной сборке.
