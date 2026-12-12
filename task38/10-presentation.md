# 10 — Панель и редактор

[Task 38](00-index.md) · [Исходная версия](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle)

## ID-038-10-0001 · P2 · Счётчик объекта и его файлов

В [`presentation/issuesTreeRuleFiles.ts:43-106`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/presentation/issuesTreeRuleFiles.ts#L43-L106) принадлежность файлов определяет сумму замечаний объекта при создании и удалении. При обновлении файла на месте ту же сумму меняет [`presentation/issuesTreeProvider.ts:176-211`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/presentation/issuesTreeProvider.ts#L176-L211). Для проверки одной формулы приходится учитывать видимость родителя в двух компонентах.

**Изменение.** Сосредоточить запись `FileNode.context/count` и дельты `owner.count` в существующем `IssueTreeRuleFiles` рядом с `setMembership`. До изменения определить дельту, смену контекста и видимость объекта. Провайдер сохраняет локальное чтение, освобождение листьев, сброс TreeItem и выбор уведомления. При изменении видимого родителя вызвать refresh. Повторный setCount с уже записанным значением пропустит событие. При равном счётчике сохранить обновление листа и файла описания.

**Проверка.** `issuesTree.test.ts` (104–194), `issuesTreeMetadata.test.ts` (86–177), `issuesTreeLoad.test.ts` (149–221). Пройти от одиночного модуля через изменение количества к добавлению и удалению описания. Сверить суммы скрытого и видимого родителя, ID, адреса событий и кэш соседа без повторной классификации. См. [#34](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/34) и [ленивое дерево](../task12/04-lazy-tree.md).

## ID-038-10-0002 · P3 · Отбор событий для свойств

[`presentation/metadataPaletteAdapter.ts:54-63`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/presentation/metadataPaletteAdapter.ts#L54-L63) и [`presentation/metadataPropertiesAdapter.ts:59-63`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/presentation/metadataPropertiesAdapter.ts#L59-L63) дублируют условие отбора. Перенести его в одну функцию рядом с подпиской в `metadataPresentation.ts`. Сохранить обновление при отсутствии uris, проверку URI до вычисления текущего владельца и последующую проверку projectKey. Оставить проверку владельца палитры до вызова, контроль версии сохранённого файла и отдельный индексный путь дерева. Условие не зависит от issueBuckets.

**Проверка.** `metadataPresentation.test.ts` (226–382), `propertyDiagnostics.test.ts` (47–66). Проверить совпавший URI чужого проекта, смену вложенного проекта и пустые issueBuckets. См. ID-012-05-0004.

## ID-038-10-0003 · P2 · Сохранение группировки

[`presentation/registerCodeStyleViews.ts:7-36`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/presentation/registerCodeStyleViews.ts#L7-L36) и [`presentation/registerCodeStyleSettingsView.ts:7-54`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/presentation/registerCodeStyleSettingsView.ts#L7-L54) повторяют восстановление режима и запись в контекст VS Code и workspaceState. Вынести в presentation две общие функции чтения и применения выбора с собственным ключом и `setGrouping` каждого дерева. Оставить регистрацию команд явной, без обратного импорта регистратора.

**Проверка.** Сохранить два ключа, все 12 команд, включая Active, и возврат к severity для неизвестного значения. Сначала обновлять провайдер, затем обе записи через Promise.all, без запуска проверок. Сверить `settingsTreeView.test.ts` (223, 445–449) и `issuesTree.test.ts` (59–102), дополнить обратным направлением изоляции, повторной регистрацией и Active. См. [#6](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/6), [#7](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/7), ID-012-04-0012.

## Что сохранить

Ранний `getChildren` должен читать свежие данные, сохраняя ожидающее уведомление. Поэтому очереди обновления данных и уведомлений остаются раздельными. Не добавлять полный refresh, глобальный индекс объектов или группировку панели в MCP. [Подсветка редактора](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/33) работает по видимым сохранённым BSL, разделяет чтение между редакторами одного URI, очищается при редактировании и учитывает UTF-16. Публикация в Problems по умолчанию выключена и охватывает другой набор диагностик. См. `editorIssueDecorations.test.ts` и `eventsProblems.test.ts`.
