# 07. Самопроверки стенда профилирования

Работать только в `src/test/codeStyle/profile/`. Продуктовые файлы ниже служат ориентирами. Все вставки счётчиков выполняет существующий сборщик только в диагностических сборках.

## P1. Восстановить точность вставок

Применить изменения в таблице совместно. В `probes.cjs` и `dispatchProbes.cjs` одна и та же очередь инструментируется двумя наборами счётчиков. Оба должны указывать на одну и ту же операцию.

| Где | Что заменить | Что должно измеряться |
| --- | --- | --- |
| Оба файла, workers/dispatcher | Вместо `prepared.add('metadata', operationId, { ...permit` использовать `prepared.add(task.target.sourceKind, operationId, { ...permit` | Готовность при соединении payload и permit. В readyAt.set и P.op('ready', …) остаётся локальный operationId. |
| Оба файла, workers/dispatcher | Вместо короткой подстроки `prepared.add(task.target.sourceKind` использовать `prepared.add(task.target.sourceKind, msg.operationId` | Готовность по сообщению с хоста. В обоих счётчиках использовать msg.operationId. Возврат отложенного item в очередь не учитывать как новую готовность. |
| probes.cjs, sources/metadata/queries/queryMetadataSource | Для `external.query` заменить аргумент promise с `this.reads.read` на `this.reads.readQueryTables` | Длительность фактического запроса таблиц. Кэш и проверка версий остаются вне этого ожидания. |
| pairProbes.cjs, sources/metadata/dataReads | Вместо устаревшего возврата из this.pool.run с source.token заменить `return run(source.token);` на `return P.javaCall(() => run(source.token));` | Одна привязка вызова к текущей операции внутри tracked после проверки остановки. Охватить обычный read-json и runQueryTables. Сохранить возврат Promise, токен и обработку отмены. |

Сохранить защиту replace/unique от нуля и нескольких совпадений и обязательный probes.verify(). Не исключать модули из required. Для отрицательных проверок transform в `test.cjs` потребовать в ошибке имя workers/workerTransport и первый отсутствующий либо неоднозначный фрагмент `const { task, taskId } = msg;`. Постороннее исключение не является доказательством работы защиты.

**Приёмка.** В конце существующего сценария сборки `test.cjs` рядом с compare добавить сборку pair в отдельный подкаталог tmp через тот же bundle. Проверить, что `out/source-lines.json` содержит непустые карты для workers/dispatcher, sources/metadata/dataReads и sources/metadata/queries/queryMetadataSource. Взять реальные ключи без расширения. Не запускать внешнюю базу. Оставить загрузку горячих Worker только в detailed и очистку в finally. Пройти `node src/test/codeStyle/profile/test.cjs` со всеми четырьмя режимами. Ошибки обязательных точек измерения не подавлять.

## P2. Отличить несовпадение результатов от негодного входа

В `compareLanes.test.cjs` заменить один сценарий «accept comparable completed/partial…» тремя группами. Сохранить функцию run с новыми независимыми объектами на каждый вариант. Использовать имена вариантов в сообщениях assert.

1. **Принятие.** Сохранить partial для 1 и 2 линий и архивное сравнение 1 и 4. Добавить фактически отсутствующий completed для 1 и 2 с unchecked=0 у обоих. Проверять parity, соответствующий physicalPeak и сохранённый счётчик unchecked. Для completed взять elapsedMs 60 и 45, ожидать savedMs=15.
2. **Непригодные данные.** Сохранить одинаковые изменения обоих входов по одному. Для cancelled ожидать отказ о full-project attempt, для нуля целей — Empty or invalid scan, для workers=8 — Unexpected bench inputs, для errors=1 — Technical errors. Для отсутствующего jarSha256 и отдельно settingsSha256 ожидать Missing fingerprint с нужным ключом.
3. **Два по отдельности допустимых прохода.** Менять только второй результат, по одному полю. Другой валидный отпечаток settingsSha256 (64 символа c) → Inputs differ: settingsSha256. Другой canonicalSha256 по очереди у pairs и issues → соответственно pairs changed и issues changed. При неизменных хешах изменить только unchecked с 1 на 2 → ошибка по unchecked. Не редактировать compareLanes.cjs для подгонки тестов.

**Приёмка.** Выполнить `node --test src/test/codeStyle/profile/compareLanes.test.cjs`. Если сравнение одного из двух хешей убрать, должна упасть именно его строка. Оба запуска этого документа самостоятельные, они не входят в test:code-style.
