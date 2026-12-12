# 10 — Панель, редактор и MCP

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-10-0001 · P2 · Анализ · Проверка одного пути для серии замечаний

В [`issuesOperations.ts:189-223`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/actions/issuesOperations.ts#L189-L223) даже при limit=1 подготовка страницы MCP проверяет путь каждого из N отобранных замечаний. В [`issuesOperations.ts:41-49`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/actions/issuesOperations.ts#L41-L49) это разбор URI, вычисление относительного пути, проверка исключённых корней, затем построение ключа. В обычном снимке [`issueStore.ts:1038-1043`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/issueStore.ts#L1038-L1043) соседние записи часто относятся к одному файлу.

**Изменение.** После существующих проверок настроек и фильтрации сравнить исходную строку location.uri с последней выбранной записью. При точном равенстве взять её file и fileKey, иначе выполнить прежнюю проверку. В пределах одного readyPage останется F проверок вместо N, где F — число серий совпадающих URI. Дополнительная память постоянна. При чередовании файлов повторно проверять их как прежде.

**Проверка.** Не переносить значения между запросами, не обходить проверку неподходящего пути вне выдаваемой страницы. Сохранить первый отказ, связанные места, порядок сортировки MCP, курсор, лимит 95 000, проверку ревизии и retry. Сверить issuesActions.test.ts (132–308), mcpCommands.test.ts (229), разные регистры и алиасы URI, серии A/B/A и пустую выдачу. Измерять полное чтение отдельно от одного преобразования пути.
