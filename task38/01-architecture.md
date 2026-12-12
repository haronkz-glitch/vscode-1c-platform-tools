# 01 — Архитектура и жизненный цикл

[Task 38](00-index.md) · [Исходная версия](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle)

## ID-038-01-0001 · P2 · Контекст действия и очередь записи

В конструкторе [`service.ts:117-136`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/service.ts#L117-L136) среди регистраций скрыто правило выполнения команд. Обработчик определяет проект, собирает контекст и решает, когда занять очередь. Изменяя способ вызова из панели или MCP, легко пропустить эту связь.

**Изменение.** В том же классе рядом с `dispatch` выделить приватный метод `runActionInContext`. Передать его в [`actions/dispatcher.ts:40-48`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/actions/dispatcher.ts#L40-L48) с сохранением `this`. В конструкторе оставить создание диспетчера и перечень допустимых эффектов. Обработчик по-прежнему получает только `ActionContext`.

**Граница.** Проверить активность до постановки в очередь и после `resolveSettingsProjectRoot`. Чтение идёт вне очереди. Для `settingsWrite` разрешение проекта, чтение, изменение и подтверждение проходят в одном вызове [`core/settings.ts:294-311`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/core/settings.ts#L294-L311). Все три вида записи используют переданный writer. Повторная постановка в занятую очередь создаст взаимное ожидание.

**Проверка.** Сопоставить `dynamicRules.test.ts` (204–244), `codeStyleWorkspace.test.ts` (102–206), `actions.test.ts` (55). Проверить конкурирующие изменения из панели и MCP, отсутствие повторной записи и отдельно освобождение сервиса во время разрешения проекта. Основания — [Task 1, действия](../task1/10-actions-service.md), ID-001-10-0006 и ID-022-02-0001/0002.

## Почему сохранить существующую сборку

`bootstrapApp` подключает функцию и представления раздельно. [`registerCodeStyleFeature.ts:14-62`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/registerCodeStyleFeature.ts#L14-L62) владеет активным экземпляром, командами, загрузчиком и подпиской на доверие. Флаг активации ограничивает попытку восстановления и предупреждение, а загрузчик разделяет ожидание восстановления с импортом. Объединение этих обязанностей изменит поведение.

Сервис уже связывает планировщик, режимы и события через отложенные вызовы. Сохранить последовательность подписок, уведомление о запуске после обработки режима и освобождение ресурсов в [`service.ts:380-395`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/service.ts#L380-L395). Второй оркестратор или общий стек очистки без доказанной пользы не предлагается. См. `service.test.ts`, `userRuleImport.test.ts`, `resultsReadiness.test.ts`.
