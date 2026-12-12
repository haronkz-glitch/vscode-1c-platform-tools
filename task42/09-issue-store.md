# 09 — Хранилище и индексы

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-09-0001 · P2 · Замер · Ключ раздела индекса

В [`issueIndex.ts:38-53`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueIndex.ts#L38-L53) при каждом замечании строится длинный JSON-ключ и идёт поиск в Map. Внутри add держать ссылку на последний раздел и сравнивать с ним все шесть значений — projectKey, ruleId, канонический URI, area, category, severity. При любом отличии использовать прежний путь. Порядок входа и событий не менять. Для A/B/A третья запись снова разрешается через Map.

На первых загрузках из issueIndexLoad.test.ts (82–106) для 3 000 серий по 100 записей число сериализаций ключа уменьшилось бы с 300 000 до 3 000. Две последующие замены в эту оценку не входят. Для разнородных данных выигрыша может не быть. Сверить алиасы URI, разные категории, замену и удаление, дубли и три группировки в issueIndex, issueIndexLoad и issuesTreeLoad. Измерять время внесения пакета отдельно от чтения индекса.

На однородных данных [И2](12-experiments.md) подтверждает сокращение времени локального цикла. Перепроверить с полной записью, в том числе на чередовании путей.

## ID-042-09-0002 · P1 · Замер · Копии истории

В [`issueStore.ts:970-979`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L970-L979) и [`scanSummary.ts:160-178`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/scanSummary.ts#L160-L178) через JSON копируется полный ScanResult при записи и каждый отобранный скан при чтении истории. В полном запуске Весовой 20 004 пары. Временная строка содержит все их длинные ключи. Не утверждать, что query всегда читает все 100 записей или что одинаковые строки всегда занимают раздельную память.

**Проба.** Сравнение с одним общим копированием, где заголовок проходит прежний JSON-путь с пустыми pairs и actualTargets, список строк копируется через slice, для простой пары с заданным sourceKey и отсутствующей ошибкой копируются остальные примитивные поля с исключением error. Для ошибок и отсутствующего sourceKey сохранить JSON-семантику. Если форма пары расширяется, не оставлять общих изменяемых вложений и собственных ключей со значением undefined.

**Проверка.** Сравнить полную структуру и порядок собственных ключей, включая ошибки, мутации исходного и возвращённого значений, 101-й запуск при queued/running, отбор истории, изменения Git, правил и источников, invalidateProject и dispose. Не сокращать историю, не менять события и полноту. См. issueStore.test.ts (103, 407–467), planner.test.ts (211–231), scheduler.test.ts (367), service.test.ts (229). Усложнение допустимо только при подтверждении затрат сериализации, пика и удержания после сборки мусора.

**Вердикт.** В [И1](12-experiments.md) на пяти больших снимках уменьшилось время копирования и удерживаемая куча. Проверить путь записи и выдачи в штатном Host отдельно. invalidateLayout оставляет устаревшую историю. Фактическое освобождение контролировать на removeProject, при смене области Git и dispose. Сохранить срок жизни и статус записей.

## ID-042-09-0003 · P2 · Анализ · Повторная запись равной пары

В [`issueStore.ts:91-104`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L91-L104) признак changed для успешно завершённой пары учитывает глубокое равенство замечаний. При повторном приёме [`issueStore.ts:663-695`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L663-L695) снова копирует K уже совпавших замечаний. Для completed при наличии previous и строго changed=false проверить возможность оставить приватную previous.issues. Не применять этот путь, если меняется наблюдаемый порядок собственных полей. Одного глубокого равенства для произвольных входов недостаточно.

Билет, цель, зависимости, URI, lastSequence, индексацию, applyPair и события обновлять по-прежнему. Не выдавать внутреннюю ссылку наружу. Сверить повторный прогон штатной модели, мутацию входа и результата, Object.keys и JSON, изменение последнего related, fix и свойств, контекст цели при том же тексте, отмену и stale. См. issueStore.test.ts (74, 483), issueIndex.test.ts, issueUriContext.test.ts. При разной форме данных или отсутствии измеримого выигрыша сохранить копирование.

## ID-042-09-0004 · P2 · Анализ · Снимок удаляемых URI

[`events.ts:270-318`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/events.ts#L270-L318) и [`issueStore.ts:782-810`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L782-L810) сначала выясняют, относится ли удалённый путь к отслеживаемому каталогу, затем повторяют обход. Внутренний removeDirectory может за один синхронный проход собрать только совпавшие K из U ключей. Порядок — byUri, затем отсутствующие в нём из skippedByUri, прежний sameOrUnder. До любых изменений зафиксировать весь список совпадений. Убрать отдельный tracksDirectory после сверки вызовов.

Временные ссылки O(K) вместо O(U), сам обход остаётся линейным даже для постороннего файла. Отличать отсутствие потомков (undefined) от найденного каталога без зависимостей ([]). Сохранить rescheduleAffected для пустого списка и обработку удаления корня даже при K=0. Проверить skipped-only, общие ключи, пустой источник, чужой файл, повторное удаление и повторный вход из подписчика. См. events.test.ts (450, 468, 500), issueIndex.test.ts (103–139).

## ID-042-09-0005 · P3 · Анализ · Канонизация в одиночной записи

В [`issueStore.ts:468-520`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L468-L520) и [`issueStore.ts:645-731`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L645-L731) на штатной успешной паре метаданных с configurationVersion возможны пять преобразований одного исходного URI цели внутри Store. Использовать уже существующий bslBatchUriResolver в рамках одного commit или deactivatePair. Передавать его к isTicketCurrent, verifyCurrentVersions и applyEntry, для descriptorOnly получать актуальное поколение по каноническому ключу. Не переносить между вызовами состояние диска, доверенных корней, поколений и dirty.

Для одного совпавшего исходного URI оценка прямых преобразований внутри Store — с пяти до одного. Не убирать собственную проверку persistedVersion, оба этапа isTicketCurrent и allowDirty. Сверить счётчик, алиасы путей, изменение XML и удаление при ожидании, отсутствие файла и ошибки доступа в issueUriContext.test.ts (15), metadataSource.test.ts (357–378), issueStore.test.ts (74, 194).

## ID-042-09-0006 · P2 · Анализ · Обход без снимка всей карты

В [`issueStore.ts:838-861`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L838-L861) и [`issueStore.ts:910-929`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L910-L929) removeProject и reconcileFull предварительно копируют все P пар окна, включая чужие проекты, даже при отсутствии удалений. В двух этих синхронных циклах обходить карту напрямую по образцу removeSources и removeRule. Допускается только удаление текущей записи без добавлений, ожиданий и обратных вызовов с мутациями. Публикацию оставить после цикла.

Исчезает одновременное удержание массива P кортежей. Итератор создаёт кортежи и по-прежнему посещает P записей. Проверить несколько последовательных удалений, соседний проект, другой kind, более новый sequence, смену epoch, removedAt и порядок событий URI и buckets. См. issueIndex.test.ts (78–81, 129–130), issueStore.test.ts (423, 478–480), planner.test.ts (1001–1024). Не применять этот приём к снимку потомков из 0004.
