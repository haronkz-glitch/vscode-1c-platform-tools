# 03 — Воркеры и транспорт

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-03-0001 · P2 · Исследование · Размер пакета результатов

[`normalizeIssues.ts:83-98`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/normalizeIssues.ts#L83-L98) добавляет к каждой диагностике восемь одинаковых для пары полей area, category, severity, projectKey, sourceKey, targetKey, sourceKind, sourceVersion. Вложенные ключи длинные. [`workerTransport.ts:95-96`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/workers/workerTransport.ts#L95-L96) передаёт их с каждым результатом. При объёме 113 095 замечаний из [#41](../task41/04-results.md) и целиком рабочем маршруте через пул это 904 760 вхождений полей. Это не оценка байтов, времени или числа отдельных копий строк.

**Эксперимент до решения.** Сравнить действующую форму с внутренним компактным представлением. Сохранить в сообщении id и ruleId замечания. В JS чтение rule.id после check не обязано совпадать с идентификатором привязки. Восстанавливать восемь полей по проверенному снимку задания и карте ids по pair.ruleId после validResultPairs и до finish. Не полагаться на порядок пар. Не выполнять map/delete по уже готовому массиву в Worker. Не переносить нормализацию или сортировку в Host и не дублировать её ветки.

**Условия.** Не менять открытый WorkerResult, исполнение Host, контроль версий и ошибок протокола, ID, порядок собственных полей, пустые массивы, связанные места и свойства. Сверить Host и Worker на 0, 1 и множестве замечаний, повторяющихся якорях, отказах и отмене. Замерять round-trip с восстановлением, задержку главного потока, пик и удержание памяти. Уменьшение размера сообщения само по себе не оправдывает вторую форму данных. Решение отложено до [согласования](15-approval.md).
