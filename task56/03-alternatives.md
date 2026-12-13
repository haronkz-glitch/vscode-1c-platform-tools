# 03 — Почему достаточно расширения библиотеки #55

[#56](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/56) · [Содержание](00-index.md) · [Границы #54](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/54) · [Контракт #55](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task55/03-design.md)

## Сравнение локальных вариантов

Пробные замены проверены в памяти TypeScript 5.9.3 на локальном 5328d9e. Считались строки с непустым trim() в шести файлах целиком, включая импорты, и в добавляемом модуле. База — engine 194, targetRunner 216, targetSources 377, metadataApi 189, metadataApiMembers 142, targetQuerySemantics 123. Неизменный core/cache.ts (20 строк) и тесты исключены во всех вариантах.

| Вариант | Строк | Оценка |
|---|---:|---|
| Состояние после #55 | 1 241 | В пяти картах повторяется обработка отказа |
| getOrCreate и локальные обработчики с проверкой тождества | 1 218 | Повторы при очистке остаются |
| **getOrCreate и getOrCreateSource** | **1 211** | Общая обработка без замены существующих карт и порядка обхода |
| Подкласс Map с методом getOrCreate | 1 213 | Вводит новый тип коллекции, у которого прямой set обходит обработку отказа |

Ошибок типов в затронутых модулях пробных вариантов не выявлено. Это оценка, а не результат сборки и запуска будущей реализации. Выбор определяют прежде всего сохранение владельцев, простое чтение без создания при проверке Worker и возможность оставить ленивую проекцию в analyses. Обычной карте не нужны новые методы. Возможность общей операции не означает, что необходимо оборачивать каждое поле с ??=.

## Проверка готовых решений

Условия проекта — Node.js от 20, сборка CJS, TypeScript с ES2022. Сравнивались документированные контракты и исходники. Установка зависимостей и замер размера сборки не проводились. Для текущего этапа новых зависимостей нет.

| Решение | Условия и поведение | Что осталось бы реализовать |
|---|---|---|
| [Map.getOrInsertComputed](https://github.com/mdn/browser-compat-data/blob/main/javascript/builtins/Map.json#L492-L517) | Поддержка в Node.js с 26. Сохраняет переданный Promise как значение | Совместимость с Node 20 и условное удаление. Сам поиск уже реализован в #55 |
| [p-memoize 9](https://github.com/sindresorhus/p-memoize/blob/v9.0.0/package.json) и [8](https://github.com/sindresorhus/p-memoize/blob/v8.0.0/package.json) | MIT, ESM. Для 9 нужен Node ≥22, у 8 минимум 20. В 8 зависимости mimic-function и type-fest. [Отклонённый Promise не сохраняется](https://github.com/sindresorhus/p-memoize/blob/v8.0.0/readme.md#caching-strategy) | Удержание staleSource и отклонений обычных карт. Обработка записей с дополнительными полями |
| [async-cache-dedupe 3.4.0](https://github.com/mcollina/async-cache-dedupe/blob/v3.4.0/package.json) | MIT, CJS, mnemonist и safe-stable-stringify. [При TTL 0](https://github.com/mcollina/async-cache-dedupe/blob/v3.4.0/README.md#L48-L62) объединяет только одновременные обращения. [При отказе запись убирается](https://github.com/mcollina/async-cache-dedupe/blob/v3.4.0/src/cache.js#L299-L317) | Срок жизни до конца цели и выбор ошибки. Выдача просроченного результата не подходит для staleSource |
| [lru-cache 11.5.3](https://github.com/isaacs/node-lru-cache/blob/v11.5.3/package.json) | BlueOak-1.0.0, CJS/ESM, Node 20 или ≥22, без прямых зависимостей. Требует лимита или TTL. [При отказе fetch](https://github.com/isaacs/node-lru-cache/blob/v11.5.3/src/index.ts#L2440-L2469) можно сохранить прежнее значение | Сохранение конкретного отказа и исходной записи. Вытеснение до сбора зависимостей недопустимо. Наличие транзитивной версии в lock-файле не делает пакет прямой зависимостью |
| [memoizee 0.4.17](https://github.com/medikoo/memoizee/blob/v0.4.17/package.json) | ISC, CJS, восемь прямых зависимостей. [Режим promise](https://github.com/medikoo/memoizee/blob/v0.4.17/ext/promise.js#L50-L67) удаляет отклонённые результаты | Политика по конкретной ошибке. В синхронном режиме повторяет возможности #55 |
| [promise-memoize 1.2.1](https://github.com/nodeca/promise-memoize/blob/1.2.1/package.json) | MIT, CJS, без прямых зависимостей. [maxErrorAge](https://github.com/nodeca/promise-memoize/blob/1.2.1/README.md#L42-L66) задаёт общий срок удержания отказов | Разные правила для разных ошибок одного ключа, работа с живыми наборами зависимостей |

Механизм из sources/metadata/sharedMetadataRead.ts обслуживает версионные чтения с подсчётом потребителей и собственной отменой. Подключение его в ruleApi связало бы Worker с VS Code и изменило семантику отмены. Вопрос повторного использования там следует решать на этапе источников.
