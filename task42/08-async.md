# 08 — Асинхронные операции

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-08-0001 · P3 · Анализ · Цепочка с неизвестным получателем

[`read-attributes-by-reference.js:457-500`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/user-rules/read-attributes-by-reference.js#L457-L500) вызывает асинхронный member даже при отсутствующем values. В [`read-attributes-by-reference.js:312-318`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/user-rules/read-attributes-by-reference.js#L312-L318) немедленно строится пустой ответ. Перенести проверку отсутствия values к единственному вызову непосредственно перед member, после продвижения индекса и обработки аргументов. Ветвь пустого массива остаётся активной. Для цепочки X.a.b.c с неизвестным X это до трёх лишних приведений регистра, объектов ответа, Promise и await.

**Риски и проверка.** Сохранить опрос отмены на каждом шаге, обращения из X.a[Ref.Code].b и X.a.f(Ref.Code), порядок отказов Promise.all, смешанные типы и координаты. Уменьшение числа микрозадач меняет моменты наблюдения отмены, поэтому проверить длинную цепочку в обоих исполнителях. Сверить read-attributes-by-reference.user.test.ts (112, 144, 207, 264, 289, 307). Изменять поставляемый скрипт только при оправданном выигрыше с обновлением версии и changes. Установленным копиям понадобится повторный импорт.

## ID-042-08-0002 · P3 · Анализ · Пустой набор зависимостей

В [`targetSources.ts:172-201`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/targetSources.ts#L172-L201) после валидации usedInputs и подтверждения чтения, перед созданием Set, можно вернуть пустой массив из async dependencies, только если нет configuration, отсутствует missingCommonModule и usedRelatedUris пуст. Для каждой такой пары исчезнут пустое множество, преобразование, сортировка, map и Promise.all пустого набора. Число обращений к диску уже нулевое.

Сохранить внешний await, проверки отмены до и после, порядок пар и контроль файла при записи. Не обходить отсутствие XML/MDO с версией null. Проверить ошибочное подтверждение, отмену между парами и обычные зависимости в bslExecution.test.ts (210, 263, 353, 519, 710, 756), workerPool.node.ts (476) и engine.test.ts (365–376). Оставить наблюдением при отсутствии измеримого эффекта.

## ID-042-08-0003 · P2 · Анализ · Ожидание актуального снимка MCP

Во время работы события и таймер пробуждают каждого читателя. [`issueReadState.ts:35-49`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueReadState.ts#L35-L49) заранее строит каталог, массивы, сериализует и хэширует ревизию даже для pending и error. Без курсора в этих исходах ревизия не потребляется.

**Изменение.** Выделить прежний расчёт в локальную функцию. Вызов из service передаёт признак expectedRevision !== undefined. С курсором считать сразу для сохранения приоритета staleCursor. Без курсора вычислять синхронно при достижении ready, включая повторную проверку isCurrent. Не делить кэш, таймер и предел ожидания разных клиентов. Экономия пропорциональна числу фактических неготовых пробуждений без курсора.

**Проверка.** Несколько читателей, поток событий и таймер, смена ревизии при сборке страницы, устаревший курсор до pending или ошибки, retry с прежним общим дедлайном 60 с, dispose, отсутствие новых сканов. Сверить счётчики построения каталога и хэша, resultsReadiness.test.ts (16–91), codeStyleWorkspace.test.ts (160–217, 286) и [контракт #23](../task23/03-readiness.md).

## ID-042-08-0004 · P3 · Анализ · Прямая привязка поля

В [`resolveQueryFields.ts:75-78`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/sdbl/resolveQueryFields.ts#L75-L78) и [`resolveQueryFields.ts:117-120`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/sdbl/resolveQueryFields.ts#L117-L120) сначала получить прежнее доказательство из sourceField. Вызывать followQueryPath только для непустого хвоста, при длине пути больше width + 1 или 1 соответственно. Для прямых полей Код и Т.Код функция в [`queryFieldPath.ts:34-35`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/sdbl/queryFieldPath.ts#L34-L35) возвращает исходное значение. Для N прямых привязок исчезнут N пустых срезов, вызовов async и внутренних ожиданий.

Сохранить проверку impossible, внешний await bindField, порядок чтения схем, setImmediate и отмену. Сравнить итоговую модель, неоднозначные и скрытые имена, пустую схему, реальные разыменования, диагностики и последовательность загрузок. См. querySemantics.test.ts, query-ambiguous-field.user.test.ts (74–129), методику замеров task38-sdbl.md.

## ID-042-08-0005 · Исследование · Запоздалый отказ при смене словаря

В [`queryMetadataSource.ts:159-168`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/sources/queryMetadataSource.ts#L159-L168) один слот словаря используется между проектами. Последовательность разных загрузок A₁ → B → A₂ с той же меткой A позволяет позднему отказу A₁ удалить текущий A₂. Третий запрос A₃ тогда повторно открывает JAR вместо ожидания A₂.

Рассмотреть сравнение идентичности обещания names в catch, без изменения ключей и размера кэша. В этом порядке четыре чтения превращаются в три. **Это меняет исход при втором отказе.** A₃ разделит отказ A₂ вместо возможности самостоятельно получить данные. До согласования оставить прежнее поведение. В queryMetadataSource.test.ts проверить оба исхода A₂, смену версии, отмену, общий результат A₃ и отдельную попытку A₄ после отказа актуального A₂.
