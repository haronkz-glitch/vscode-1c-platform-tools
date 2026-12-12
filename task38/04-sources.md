# 04 — Источники и подготовка данных

[Task 38](00-index.md) · [Исходная версия](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle)

## ID-038-04-0001 · P2 · Подготовка фильтров метаданных

В [`sources/metadataSource.ts:100-156`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/sources/metadataSource.ts#L100-L156) для каждого кандидата повторяются разбор выбранных URI и поиск точного targetKey. После ранних выходов на 135–137 перед `push` подготовить множества полных ключей целей и путей через прежние `keyOfPath` из [`core/identity.ts:9`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/core/identity.ts#L9) и `filePath` из [`sources/projectSource.ts:142-147`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/sources/projectSource.ts#L142-L147). Исключать только undefined. Отсутствие массива снимает соответствующее ограничение, переданный [] остаётся фильтром.

**Проверка.** Сохранить объединение «файл или ключ» после sourceKeys и allowsTarget до чтения конкретной цели, прежнюю обработку пути дескриптора, доверенные корни, порядок, ошибки, полноту и ревизию. В `metadataSource.test.ts` (71–163, 374, 423) и `planner.test.ts` (138–155, 1126) сопоставить [] и undefined, разные цели по URI и ключу, повторы, не-файловый URI и запрет allowsTarget. Проверить число разборов при росте дерева. Семантика путей здесь отличается от [выбора правил](02-scheduler.md). См. ID-001-04-0025, ID-020-06-0004.

## ID-038-04-0002 · P2 · Полнота обхода метаданных

В [`sources/metadataSource.ts:90-286`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/sources/metadataSource.ts#L90-L286) два множества failed и treeRoots читаются только совместно при проверке пропущенного корня. Семь ветвей дополнительно отмечают неполноту там, где уже регистрируют ошибки.

**Изменение.** На прежних точках добавления использовать одно множество учтённых sourceKey. Не выводить его из целей либо всех ошибок. На обычном выходе вычислить `complete = errors.length === 0 && !interrupted`. Отмечать прерывание строго на прежних проверках 173, 239, 269 без позднего чтения токена. Сохранить ранние выходы, непустые roots маршрута, отдельные unsupportedSourceKeys, резервный путь на 267–283, ревизию и допуск к полному кэшу.

**Проверка.** В `metadataSource.test.ts` (88–163, 423) совместить успешный, аварийный, отсутствующий и неподдерживаемый корни. Не добавлять metadataRootNotEnumerated к уже учтённому отказу. Проверить частичный отбор без целей, отмену без ошибок и запрет использовать неполный результат в fullInventoryCovering. См. [Task 1](../task1/04-sources.md), ID-001-04-0025–0030.

**Что оставить.** `scanSelection` проверяет владельца и абсолютность пути, `bslSource` ищет последний маркер. Общий разбор изменил бы выбор пути с `|bsl|` в имени каталога на POSIX. Не вводить также общий кэш подготовки проектов без подтверждённой пользы по замерам Task 15.

## ID-038-04-0003 · P2 · Снимок схем и совместное чтение

В [`sources/queryMetadataSource.ts:111-151`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/sources/queryMetadataSource.ts#L111-L151) и [`sources/queryMetadataSource.ts:203-220`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/sources/queryMetadataSource.ts#L203-L220) файлы, каталоги и дополнительные данные передаются как три массива строк в разном порядке. В коде объединения одновременных запросов скрыто условие пригодности ответа для кэша.

**Изменение.** После сбора всех зависимостей, включая путь отсутствующего плана счетов, один раз сформировать inputFiles и локальную функцию текущего отпечатка. Расположить рядом чтение JVM и ленивый вызов cachedByFiles с прежними аргументами и проверкой `table.complete && table.nestedTablesComplete !== false`. Отсутствующее nestedTablesComplete допустимо. Оставить в `readTables` полный ключ ожидания, ленивую функцию чтения, токен, совместное ожидание, повтор и очистку. Передача уже запущенного Promise инициировала бы лишние чтения.

**Проверка.** Сохранить ключи обоих кэшей, проверку снимка перед отпечатком внутри чтения и обратный порядок после обращения к кэшу. Сравнить параллельные чтения с одной отменой, повтор после отмены соседнего запроса и изменение зависимости при попадании в кэш. Сверить количество реальных обращений. См. R32-05, исторические I01/I02 из `src/test/codeStyle/task32.md`. В `bslExecution.test.ts` (321, 355) источник подменён, поэтому нужен также прямой сценарий с источником.

**Смежные ограничения.** Общий проектный кэш не должен подменять проверку физического владельца, несохранённых изменений и поколения перед ожиданием. См. `bslSource.test.ts`, `sourceVersionDirty.test.ts`, `metadataSource.test.ts`.
