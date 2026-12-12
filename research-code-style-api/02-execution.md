# Выполнение внутренних операций

[План исследования](00-index.md) · [Исходные правила](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules)

| Сценарий | Потребители | Что ограничивает ускорение |
| --- | --- | --- |
| Один анализ BSL, затем обход | alignment, block-blank-lines, method-description | Уже полученная модель обрабатывается синхронно |
| Один семантический анализ | temp-table-index, virtual-table-filters, query-ambiguous-field | Режим определяется требованием к схемам, в каждом правиле одно ожидание |
| Одно получение полей | db-object-anyref-type, db-object-ref-non-ref-type | Уже есть общий [readStoredFields](../task1/05-rules-engine.md) в [`stored-field-types.ts:159-166`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/rules/metadata/stored-field-types.ts#L159-L166) |
| Чтение только после проверки условий | bsp-predefined-values, bsp-user-messages, common-module-type | У БСП сведения о модуле нужны не всегда. У заимствованного модуля можно завершить проверку до чтения конфигурации |
| Независимые варианты типа | read-attributes-by-reference | В [`read-attributes-by-reference.js:201-217`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/read-attributes-by-reference.js#L201-L217) уже используется Promise.all. Проверяется весь набор, результаты объединяются в порядке входа |

## Вывод

Доказан один реальный случай конкурентного ожидания. Универсальная функция runChecks повторяла бы стандартный механизм без второго потребителя. Сохранить обычный вызов для вычислений, условное чтение после проверки применимости и Promise.all для действительно независимых операций. Старт всех чтений заранее меняет учитываемые зависимости и ошибки.

Не обещать остановку остальных операций при первом отклонении Promise. В экспериментах сравнивать время от старта до завершения, порядок и ошибки. Сумма длительностей перекрывающихся запросов в workerTransport может превышать время всего запуска, вычитать её для оценки стоимости вычислений нельзя.

Планирование между правилами не меняется. [`targetRunner.ts:58-70`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/core/targetRunner.ts#L58-L70) разделяет снимок и анализ в пределах цели, затем в [`targetRunner.ts:164-165`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/core/targetRunner.ts#L164-L165) ожидает результат конкретного правила и отслеживаемые операции на штатном пути.
