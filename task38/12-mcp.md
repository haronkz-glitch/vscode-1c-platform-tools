# 12 — Интеграция с MCP

[Task 38](00-index.md) · [Исходная версия](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle)

## ID-038-12-0001 · P2 · Одинаковая форма страницы при измерении и выдаче

[`actions/issuesOperations.ts:114-186`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/actions/issuesOperations.ts#L114-L186) рассчитывает длину успешного ответа по собственной копии структуры `{action, incomplete, result}`. [`actions/registerCodeStyleCommands.ts:67-75`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/actions/registerCodeStyleCommands.ts#L67-L75) собирает её повторно. При расхождении расчёт может выбрать страницу, которая затем не пройдёт итоговую проверку.

**Изменение.** Рядом с `ISSUE_DATA_LIMIT` в `actions/issuesResponse.ts` определить одну внутреннюю функцию создания data с action типа string и результатом JsonValue. Для расчёта передавать false и результат страницы, для выдачи — `answer.incomplete` и `answer.data ?? null`. Не добавлять копирование или сериализацию. Сохранить обе итоговые проверки, прежний ответ manage, отдельную справку, ошибки и маршрутизацию. Ограничение размера относится только к issues.

**Проверка.** В `issuesActions.test.ts` (243–267) и `mcpCommands.test.ts` (160–176, 228–259) сверить самый длинный допустимый префикс, словарь текущей страницы, фактический курсор и последнюю страницу без него. Дополнительно через команду проверить точную границу `JSON.stringify(data).length <= 95000` на ready с независимо построенным ожиданием. Это длина строки компактного JSON. У [внешнего форматирования](https://github.com/haronkz-glitch/mcp-1c-platform-tools/blob/09652be02583c41a383b9972127d8e37e0e6c0f5/src/formatCommandResult.ts#L109-L129) отдельный предел 100000. См. [Task 23](../task23/01-mcp-contract.md), ID-023-01-0005/0006.

## ID-038-12-0002 · P3 · Имена селекторов настроек

В [`actions/settingsActions.ts:11-72`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/actions/settingsActions.ts#L11-L72) ручные списки валидатора повторяют ключи двух схем из [`actions/settingsActions.ts:130-178`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/actions/settingsActions.ts#L130-L178). Вынести объекты селекторов в две локальные константы. Один раз получить списки через Object.keys и передать исходные объекты в changesSchema. Так изменение имён одновременно попадёт в описание и проверку допустимых ключей.

**Проверка.** Оставить проверку значений самостоятельной, сохранить порядок в сообщениях, обязательный boolean enabled отдельно от селекторов, ровно один селектор, all:true и отказ до записи. Сопоставить oneOf и properties с независимыми примерами двух селекторов источников и пяти селекторов правил, проверить неверные сочетания и итоговые галочки. См. ID-022-01-0005–0007, ID-022-02-0002/0005/0006, `settingsActions.test.ts` (111–156, 245–299), `mcpCommands.test.ts` (110–159).

## Граница с сервером MCP

Сверены команды расширения и [сопряжённый сервер](https://github.com/haronkz-glitch/mcp-1c-platform-tools/tree/09652be02583c41a383b9972127d8e37e0e6c0f5). Справка относится к окну, управление и чтение — к проекту. Источник схем остаётся в реестре расширения. `getIssues` ждёт штатную проверку, сам её не запускает. Сохранить `read.retry` с общим сроком 60 секунд и проверку актуальности после сборки страницы. Новое чтение обнулило бы срок ожидания. Не объединять отличающиеся проверки ID чтения и записи. См. [готовность](../task23/03-readiness.md), `issuesActions.test.ts` (303) и `resultsReadiness.test.ts` (16, 54).
