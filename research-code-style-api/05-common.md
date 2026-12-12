# Общие функции и отклонённые варианты

[План исследования](00-index.md) · [Эксперименты](06-experiments.md)

## Отмена

Восьми JS-файлам нужна одноимённая проверка отмены, в девятом она локальная в [`read-attributes-by-reference.js:163-164`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/read-attributes-by-reference.js#L163-L164). Два встроенных правила используют [`stored-field-types.ts:122-123`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/rules/metadata/stored-field-types.ts#L122-L123). Выделение одного метода оправдано числом обращений и единым сигналом отмены. E1 не доказывает ускорения, E3 исключает лишний опрос цели в каждом цикле.

## Запросы

У [`temp-table-index.js:7-13`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/temp-table-index.js#L7-L13) и [`virtual-table-filters.js:23-29`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/virtual-table-filters.js#L23-L29) одинаковая операция снятия группировки. В самой платформе есть [`rowBounds.ts:181-187`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/analysis/sdbl/rowBounds.ts#L181-L187). Переиспользовать её с сохранением ссылки на внутреннее выражение. Обе проверки ищут зависимости по исходному объекту выражения, поэтому автоматическая нормализация ключей поменяла бы результат.

У [`temp-table-index.js:59-79`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/temp-table-index.js#L59-L79), [`virtual-table-filters.js:329-339`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/virtual-table-filters.js#L329-L339) и [`query-ambiguous-field.js:67-87`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/query-ambiguous-field.js#L67-L87) ручные проверки возможностей. Для нового API закрепить минимальную форму данных двух режимов одного метода. Кэш на цель остаётся раздельным для каждого режима. Общий индекс условий не устраняет построение разных привязок. null, пустой массив и отсутствие данных различаются. Общее устранение дублей тоже не подходит. Для неоднозначности важны обе границы, для индекса — инструкция и наборы полей, для фильтров — факт обращения и объединение секций.

## Уже решённые задачи

- Для настроек достаточно типизированного `context.settings.options` и действующей схемы. Отдельное чтение из VS Code обошло бы эффективные значения проекта.
- Замечания уже проходят [`normalizeIssues.ts:34-98`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/core/normalizeIssues.ts#L34-L98). Универсальный report и автогенерация якорей в правилах дублировали бы этот путь и могли бы изменить номера совпадающих замечаний.
- Два встроенных правила делят readStoredFields. Кэш классификации полей удерживал бы дополнительную структуру для всех полей и типов. Обосновывать его только после профилирования перенесённых проверок.
- Один метод чтения описания общего модуля BSL не должен решать, подходит ли модуль под предметный профиль встроенной проверки. Сохранить порядок чтения конфигурации и различие checked, unverified и propertyDifferences.
