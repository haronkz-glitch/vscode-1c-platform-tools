# 02 — Выбор механизма

[#55](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/55) · [Содержание](00-index.md) · [Исходники 52b0645](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle)

**Решение для #55.** Общая синхронная операция и фабрика готового кэша для двух владельцев со слабой картой. Они используют один алгоритм. Внешний пакет стоит рассматривать внутри этого модуля, если он уберёт значимый объём кода и сохранит требуемую семантику.

## Стандартная операция

В ECMAScript есть [Map.getOrInsertComputed](https://tc39.es/ecma262/multipage/keyed-collections.html#sec-map.prototype.getorinsertcomputed) и [WeakMap.getOrInsertComputed](https://tc39.es/ecma262/multipage/keyed-collections.html#sec-weakmap.prototype.getorinsertcomputed). Важны ленивый вызов фабрики и проверка наличия ключа. Прямая замена недоступна во всей поддерживаемой среде. [Проект](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/package.json) допускает Node.js 20, [сборка](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/esbuild.config.mjs) ориентирована на node20, [TypeScript](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/tsconfig.json) использует ES2022. Поддержка нативного метода в Node.js появилась [в версии 26](https://github.com/nodejs/node/blob/v26.0.0/doc/changelogs/CHANGELOG_V26.md). В #55 не поднимать минимум платформы, не менять глобальные прототипы и настройки TypeScript.

## Что можно перенять у других проектов

| Пример | Вывод |
|---|---|
| [TypeScript 5.9.3, getOrUpdate](https://github.com/microsoft/TypeScript/blob/v5.9.3/src/compiler/core.ts#L518-L526) и [реестр документов](https://github.com/microsoft/TypeScript/blob/v5.9.3/src/services/documentRegistry.ts#L275-L330) | Общая функция создаёт значение по запросу. Проверка актуальности документа остаётся у реестра |
| [Pyright, MapLike](https://github.com/microsoft/pyright/blob/main/packages/pyright-internal/src/common/core.ts#L101-L106) и [getOrAdd](https://github.com/microsoft/pyright/blob/main/packages/pyright-internal/src/common/collectionUtils.ts#L337-L347) | Передавать карту с необходимыми методами. У нас наличие записи с undefined тоже считается попаданием. [Менеджер памяти](https://github.com/microsoft/pyright/blob/main/packages/pyright-internal/src/analyzer/cacheManager.ts) решает другую задачу |
| [VS Code, панель Problems](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/markers/browser/markersModel.ts#L45-L81) и [CachedFunction](https://github.com/microsoft/vscode/blob/main/src/vs/base/common/cache.ts#L101-L142) | Панель знает, когда сбросить вычисленную сортировку. Для дерева критична ленивая фабрика. Передача готового значения повторила бы работу при каждом обращении |
| [VS Code ESLint](https://github.com/microsoft/vscode-eslint/blob/main/server/src/eslint.ts#L568-L668) | В отдельных кэшах действует лимит, а null обозначает известное отсутствие настройки. Для наших узлов вытеснение по лимиту может нарушить идентичность ссылок |
| [Red Hat YAML](https://github.com/redhat-developer/yaml-language-server/blob/main/src/languageservice/parser/yaml-documents.ts#L272-L319) | Версия документа и параметры анализа проверяются в конкретном потребителе. Для дерева достаточно существующих событий |

### Зачем два способа вызова

[WeakCachedFunction в VS Code](https://github.com/microsoft/vscode/blob/main/src/vs/base/common/cache.ts#L116-L142) позволяет один раз определить вычисление для объекта. Для наших двух деревьев дополнительно необходимы адресное удаление и полный сброс. [Babel Traverse](https://github.com/babel/babel/blob/main/packages/babel-traverse/src/cache.ts#L5-L39) показывает, как отделить доступ без создания от ленивой инициализации и сбрасывать слабые карты заменой.

Одна функция для всех мест оставила бы в двух провайдерах одинаковое управление слабой картой. Обёртка вокруг каждой карты потребовала бы повторять API обхода, поиска и изменения Map. Поэтому управление слабой картой выносим для двух деревьев, а существующие коллекции с собственным жизненным циклом передаём функции напрямую. Все вычисления выполняются в доменном коде.

### Сравнение на коде шести потребителей

На 52b0645 проверены пробные замены в памяти компилятором TypeScript 5.9.3 с настройками проекта. Для сравнения взяты непустые строки шести производственных файлов, включая импорты, плюс добавляемый модуль. Тесты в расчёт не входят.

| Вариант | Строк | Что остаётся у потребителя |
|---|---:|---|
| Исходный | 924 | Ручные проверки и запись во всех 11 местах |
| Только getOrCreate | 900 | Два владельца по-прежнему управляют заменой WeakMap самостоятельно |
| **getOrCreate и createWeakCache** | **908** | Оба дерева задают вычисление один раз и вызывают delete и clear по своим событиям |
| Дополнительно подкласс Map | 911 | Третий способ подключения и перенос вычислений из методов в поля класса |

Выбран третий вариант таблицы. По сравнению с одной функцией восемь строк дают два реально используемых экземпляра со скрытой картой и единым полным сбросом. Для изменяемых списков сохраняется привычный Map.get без создания узлов. Новый подкласс для них не нужен.

Варианты прошли проверку типов затронутых модулей в памяти. Числа — оценка объёма конкретных вариантов. Фактический diff и затраты времени и памяти проверяются при реализации.

## Готовые пакеты

Срез на 13 декабря 2026 года. Дата публикации версии даёт ориентир по активности сопровождения. Указан размер самого пакета после распаковки из npm (`dist.unpackedSize`), без вложенных зависимостей. Из него нельзя вывести прирост размера VSIX или потребление памяти.

| Пакет и дата выпуска | Node.js, формат | Лицензия, прямые зависимости времени выполнения | Байт |
|---|---|---|---:|
| [lru-cache 11.6.0](https://registry.npmjs.org/lru-cache/11.6.0) · 10.12.2026 | 20 или ≥22, CJS и ESM | BlueOak-1.0.0, 0 | 3 929 761 |
| [quick-lru 8.0.0](https://registry.npmjs.org/quick-lru/8.0.0) · 14.11.2026 | ≥22, ESM | MIT, 0 | 29 028 |
| [p-memoize 9.0.0](https://registry.npmjs.org/p-memoize/9.0.0) · 15.10.2026 | ≥22, ESM | MIT, [mimic-function](https://registry.npmjs.org/mimic-function/5.0.1) ^5.0.1 | 35 069 |

- [lru-cache](https://github.com/isaacs/node-lru-cache#storing-undefined-values) требует задать ограничение и удаляет запись при сохранении undefined. Его синхронный memo полезен при необходимости вытеснения. Транзитивное присутствие в lock-файле не даёт прямой зависимости.
- [quick-lru](https://github.com/sindresorhus/quick-lru/blob/v8.0.0/readme.md) имеет getOrInsertComputed, но удерживает ключи сильными ссылками. Заменить им WeakMap без изменения времени жизни нельзя.
- [p-memoize](https://github.com/sindresorhus/p-memoize/blob/v9.0.0/readme.md) объединяет параллельные асинхронные вызовы. Все выбранные вычисления синхронны.
- [core-js-pure 3.51.0](https://registry.npmjs.org/core-js-pure/3.51.0) предлагает [раздельные операции для Map и WeakMap](https://core-js.io/docs/features/proposals/map-upsert) без изменения глобальных прототипов. Потребовались бы новая зависимость и выбор операции по типу коллекции. Сброс слабых ключей остаётся на стороне проекта.

Ни один из вариантов не упрощает одновременно работу с двумя видами существующих карт и прежними точками удаления. Если появится подтверждённая потребность в ограниченном кэше, сравнение следует повторить для конкретных данных и требований к вытеснению.
