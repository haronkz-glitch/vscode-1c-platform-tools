# 02 — Планирование и Git

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-02-0001 · P3 · Анализ · Подготовка состояния Git

В [`gitStatus.ts:105-117`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/git/gitStatus.ts#L105-L117) после разбора статусов формируются временные пары для Map и async-обёртка для каждой из N уникальных записей. Только D записей с possiblyDeleted требуют обращения к диску. Даже при D = 0 создаются N обещаний.

**Изменение.** Заполнять локальную Map сразу в порядке entries. Начинать workingFileExists только для D кандидатов на удаление и записывать ответ в соответствующую локальную запись. Сохранить общий await Promise.all для этих запросов перед повторным чтением маркера. Это убирает N временных кортежей результата и обёртки для N − D обычных записей. Число lstat не уменьшается.

**Проверка.** Не менять объединение записей, работу с симлинками, очерёдность запуска D запросов, первый фактический отказ, контроль корня и обоих маркеров. Не публиковать отменённый снимок. Сверить gitStatus.test.ts (61–139, 191, 205), случаи без удалений, с одним и многими, обратное завершение, ENOENT и EACCES. Отдельно измерить построение Map и весь status. При D около N эффект может исчезнуть.

## ID-042-02-0002 · P2 · Анализ · Прерывание устаревшей сверки HEAD

В режиме изменений [`checkModeProjects.ts:258-270`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/checkModeProjects.ts#L258-L270) запускает [`issueStore.ts:319-343`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L319-L343). Для URI целей, зависимостей и пропусков с единственной версией последовательно запрашивается состояние файла. При замене записи проекта или ревизии области весь результат отбрасывается после обхода. Если область изменилась на шаге k из U, остаток до U − k запросов уже бесполезен.

**Изменение.** Из settle передавать проверку актуальности той же записи и ревизии. Проверять её вне обработчика файловых ошибок перед следующим stat. Весь прерванный результат отбрасывать. После await сохранить обе проверки и повтор через headChanged. Новое событие HEAD при той же ревизии само по себе не прерывает обход.

**Проверка.** В gitProjectScope.test.ts (148, 186) задержать stat, одновременно вызвать prepareScan и waitForBackground, сменить режим, заменить область или удалить проект. Проверить число запросов, полный повтор при новой ревизии, null, ENOENT, EACCES, несколько версий URI и отсутствие частичного применения. Обычная стабильная ветвь экономии не получает. Параллельный stat требует отдельной проверки времени наблюдения файлов.

## ID-042-02-0003 · P2 · Анализ · Исключения при смене раскладки

В [`eventProjects.ts:341-367`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/eventProjects.ts#L341-L367) при синхронной инвалидации [`issueStore.ts:815-836`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L815-L836) каждая подходящая BSL-пара, в том числе пропущенная, повторяет получение настроек, два чтения опций и сборку множества исключений через isExcludedBslFile. Несколько правил одного файла повторяют операцию.

**Изменение.** Использовать уже созданный для **новой** раскладки paths.excludedDirectory с path.dirname(file), см. [`projectSource.ts:152-187`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/sources/projectSource.ts#L152-L187). На один объект paths нужен максимум один ленивый набор. Если прежний внутренний помощник остался без вызовов, удалить его. Не переносить ранее построенный набор из предыдущей раскладки.

**Проверка.** В events.test.ts (450, 468, 500) сменить artifacts.exclude и path.out, проверить вложенные и неподтверждённые корни, зависимости, stale, покрытие, порядок событий для нескольких правил и skipped. Считать обращения к настройкам отдельно от layoutOptions. Обычный запуск без смены раскладки не ускоряется.

## ID-042-02-0004 · P2 · Анализ · Ошибки Git в сводке

В [`issueStore.ts:941-954`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L941-L954) currentScan использует только errors из [`gitCoverage.ts:17-64`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/gitCoverage.ts#L17-L64). При пустом списке ошибок Git повторная обработка путей для поиска таких ошибок бессмысленна. При H записях истории по F путей это до H × F разборов на запрос. В currentScan использовать пустой список текущих ошибок при пустом scope.git?.errors. Сохранить удаление ранее записанных ошибок, проверки реестра и источников, complete и повторную проверку после await. Не пропускать вычисление в местах, где нужен available.

Проверить в issueStore.test.ts (18–52) и gitProjectScope.test.ts (93, 148) переходы «исправен → отказ → восстановление» при одной ревизии, вложенные корни, stale и cancelled, порядок и число разборов. Для all роста скорости не ожидается.

## ID-042-02-0005 · P2 · Исследование · Общие настройки на одну фазу приёма

В [`issueStore.ts:582-590`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L582-L590) все билеты BSL-пакета принадлежат одному проекту. При R билетах, прошедших оба фильтра, [`settings.ts:188-192`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/settings.ts#L188-L192) повторно получает общую configuration до и после ожидания finalBslVersions. Для девяти правил это до 18 успешных чтений вместо двух потенциально необходимых. Сначала посчитать достигшие этих ветвей билеты и стоимость configuration отдельно от хэширования.

**Вариант опыта.** SettingsProvider готовит ленивую функцию чтения ревизий. Вызывать фабрику отдельно на каждый синхронный фильтр одного проекта. Повторно использовать только успешно прочитанную общую конфигурацию в пределах этой фазы. После исключения повторять прежнюю попытку для следующего билета. Сохранить порядок isTicketCurrent, вызовы registry.get, effectiveRule, previousRuleSettings, хэши и обработку ошибок каждого правила. Не хранить значение в Store, не переносить через await, повтор #41 или смену проекта. Сверить подмену настроек и определения во время stat, отмену, skipped, null, отсутствие resolver и события. См. settings.test.ts (76, 255, 418), planner.test.ts (370, 549).

## ID-042-02-0006 · P2 · Исследование · Граница scanTargets

[Замер](01-baseline.md) локализует 867 мс из 869 мс в перечислении метаданных для BSL-ключа. [`service.ts:353-357`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/service.ts#L353-L357) передаёт targetKeys без sourceKinds. [`scanPlanner.ts:21-27`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/scanPlanner.ts#L21-L27) допускает все выбранные виды. При этом [`events.ts:234-237`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/events.ts#L234-L237) на сохранении передаёт файл, вид и владельца. Для зависимых пар и changes действуют другие фильтры. Прямой производственный вызов scanTargets за пределами объявления в расширении не найден. Это не оценка времени автопроверки после сохранения.

**Почему нельзя просто убрать обход.** В [`metadataSource.ts:99-145`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/sources/metadataSource.ts#L99-L145) проверка корня и дерева предшествует отбору конкретных целей. Например, новая ссылка внутри источника до доставки события способна вызвать metadataTreeFailed при нуле подходящих целей. Исчезнут ошибки недоступного и неподдерживаемого корня, изменятся sourceCompleteness, inventoryRevision и обработка unsupportedSourceKeys через reconcile. Сужение исходной области затронет также selectedRules.

**Рекомендация.** Сохранить контракт по умолчанию. Только если найден реальный вызывающий код, которому нужна узкая проверка, выяснить, может ли он задать вид и владельца существующими средствами. Для общего вызова сначала доказать эквивалентность сводки и ошибок. Проверить чистый BSL, смешанные и неверные ключи, маркер |bsl| внутри пути, удаление корня, ссылку, смену режима Git и отмену. См. metadataSource.test.ts (120–145, 491–510).

## Границы диспетчеризации

В [`scheduler.ts:86-125`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/scheduler.ts#L86-L125) у явного запуска и адресного запроса с проверкой актуальности разные условия допуска и ожидания. Не объединять их по совпадению корня. Сохранить повторную проверку Git, отложенное слияние областей, точный отбор пар и переочередь оставшейся работы после частичной отмены. Фиксировать состояние остановки до вызовов, способных синхронно запустить обработчик отмены. Не переносить выбор свежего результата из Store в планировщик.

В [`scanWorkQueue.ts:15-45`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/scanWorkQueue.ts#L15-L45) и [`scanWorkQueue.ts:49-132`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/scanWorkQueue.ts#L49-L132) общий лимит действует от подготовки до приёма, а очереди подготовки и готовых целей имеют независимые курсоры. Сохранить порядок FIFO внутри вида, чередование видов, учёт лимита активных запусков, обработку отмены и выдачу готовой цели даже при занятом бюджете подготовки. Не заменять очереди одновременным стартом всех целей. Проверять scheduler.test.ts и scanWorkQueue.test.ts с перекрывающимися областями, отменой подмножества и поздним ответом.
