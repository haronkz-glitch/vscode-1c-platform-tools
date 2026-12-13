# 03 — Выбор механизма и границы работ

[#57](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/57) · [Содержание](00-index.md) · [Библиотека #55](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task55/03-design.md) · [Контракт #56](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task56/02-contract.md)

## Как выбирать механизм

| Условие | Инструмент и владелец |
|---|---|
| Создать значение один раз для ключа в существующей коллекции | getOrCreate из #55. Владелец явно управляет подписками и временем жизни |
| В пределах проверяемой цели разделить Promise с набором URI и сохранить отказ staleSource | getOrCreateSource из #56. Отдельно учесть зависимости каждого правила |
| Разделить чтение между независимо отменяемыми потребителями и проверить метку | shared из sharedMetadataRead в Host. Удержание успеха зависит от конкретного источника. Ошибки удаляются |
| Использовать данные предыдущей ревизии без ожидания её незавершённой работы | Проверка готовности записи по ID-057-01. Владелец проверяет совпадение состава и наличие объекта |

Общий алгоритм shared уже обслуживает восемь мест. Для девятого устраняется отдельная реализация с рекурсивным повтором. Одновременные операции с разными ключами остаются независимыми. Это не глобальный кэш по проекту.

## Какие варианты рассматривали

1. **Развить существующий shared.** Выбран этот вариант. Оставить проверку готовности рядом с Entry. Сохранить явные метки и условия хранения у источников. Не добавлять второй поиск getOrCreate после проверки метки.
2. **Фабрика объектов с заранее заданным условием хранения.** Для переноса свойств понадобился бы доступ к предыдущим записям. В S7 решение зависит от актуального каталога прав. Дополнительные методы и параметры не упрощают эту задачу.
3. **Единый менеджер всех кэшей.** Разная обработка staleSource, срок жизни и доступность VS Code потребовали бы нескольких режимов и связали бы Worker с Host. В планировщике нельзя распространять отмену одного правила на остальных потребителей.

Сохранить границы [#54](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/54). Планировщик зависит от core/cache. metadataObjectSource использует core/cache и core/requests/sourceCache. sharedMetadataRead зависит от VS Code и core/sourceError. Обратные импорты в общее ядро исключены. Внешние пакеты, публичные API, протокол Worker, структура кэша md-sparrow и настройки расширения не меняются.

## Внешние решения

Проверены документация и исходный код. Пакеты не устанавливались. Базовые npm-механизмы из [сравнения #56](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task56/03-alternatives.md) не решают независимо отменяемое ожидание по версии.

| Решение | Что можно применить | Цена подключения |
|---|---|---|
| [@gmod/shared-read-cache 2.1.0](https://github.com/GMOD/shared-read-cache/blob/v2.1.0/package.json) | [Ожидание с AbortSignal](https://github.com/GMOD/shared-read-cache/blob/v2.1.0/src/SharedReadCache.ts#L125-L170) и [управление общей работой](https://github.com/GMOD/shared-read-cache/blob/v2.1.0/src/SharedReadCache.ts#L282-L366). MIT, ESM/CJS, без прямых зависимостей времени выполнения | Понадобятся адаптация токенов и ошибок, смена меток, контроль допустимости сохранения и позднего успеха после отмены. Объединение ключа и версии в строку меняет семантику одного слота S1–S8 |
| [VS Code CancellationTokenPool](https://github.com/microsoft/vscode/blob/1.125.0/src/vs/base/common/cancellation.ts) | Пример агрегации отмены | Внутренний модуль редактора, недоступный расширению через [публичные типы](https://github.com/microsoft/vscode/blob/1.125.0/src/vscode-dts/vscode.d.ts#L1539-L1577) |
| [AbortSignal.any](https://github.com/nodejs/node/blob/v20.3.0/doc/api/globals.md#L117-L127) | Отмена по первому из заданных сигналов | Для независимых читателей нужна отмена по последнему с динамическим присоединением. Минимальная версия Node.js проекта 20.0.0 ниже 20.3.0 |
| [RxJS 7.8.2](https://github.com/ReactiveX/rxjs/blob/7.8.2/package.json) | [shareReplay с refCount](https://github.com/ReactiveX/rxjs/blob/7.8.2/src/internal/operators/shareReplay.ts#L154-L171). Apache-2.0, ESM/CJS, tslib | [Преобразование Promise](https://github.com/ReactiveX/rxjs/blob/7.8.2/src/internal/observable/innerFrom.ts#L79-L92) не останавливает ввод-вывод само по себе. Остались бы адаптер отмены, версия, условия хранения |
| [webpack MemoryCachePlugin](https://github.com/webpack/webpack/blob/v5.101.3/lib/cache/MemoryCachePlugin.js#L21-L44) | Наглядное разделение идентификатора и метки | [providePromise](https://github.com/webpack/webpack/blob/v5.101.3/lib/CacheFacade.js#L317-L324) сохраняет результат после получения. Для одновременных чтений и отмены нужен свой механизм |

## Что оставить на месте

- Сессии metadataComposition по ссылкам на потребителя, проект и цель, полное перечисление fullInventories с проверкой охвата и версия словаря queryMetadataSource.names. У словаря один слот и собственное поведение для undefined.
- Вложенные индексы metadataConsumers, списки inventory.list с незапоминаемым skipped, вычисления effectiveProperties с отдельной обработкой единственного слоя, индексы BSL, проверки принадлежности путей и ленивые одиночные поля.
- Очереди scheduler, выбор целей, подписки на попытки перечисления, состояния Git, IssueStore и его индексы. Не добавлять кэш разбора targetKey или переноса версий между независимыми запусками. ConfigurationCache уже обрабатывается в #56.
- Анализаторы, MCP, пользовательские модули, управление Worker, внешняя библиотека md-sparrow и остальной Platform Tools.

## Оценка сложности

В пробном варианте семи файлов (два файла планировщика и пять потребителей метаданных) с применением #55, #56 и shared TypeScript 5.9.3 в памяти не выдал диагностик. Две оценки сокращения — около 26–27 непустых строк до окончательных уточнений по готовности и версиям. Они не включают новый способ доступа к готовой записи, тесты и все исправления. Для воспроизводимого сравнения в отчёте по разделу 04 учитывать девять файлов, даже если часть не менялась. Исходно 2 214 непустых строк. В core это scheduler и scanPlanner. В sources/metadata это sharedMetadataRead, metadataInventory, metadataObjectSource, composition/metadataComposition, composition/metadataConsumers, rights/roleRightsSource и queries/queryMetadataSource. Если добавится новый рабочий модуль, учитывать его полностью.

Цена S9 — один общий CancellationTokenSource на выполняемое чтение и подписка на каждого ожидающего. Выигрыш ожидается при отмене первого из нескольких потребителей. Для обычного чтения без конкуренции ускорение не заявлено. Дополнительные чтения при разных ревизиях допускаются ради изоляции результатов.
