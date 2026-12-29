# TASK-136 — Обработка событий, группировка пар и разбор итогов

[Оглавление](00-index.md) · [Приёмка](02-acceptance.md)

## ID-136-01-0001. Повторная правка изменённого документа

В [CodeStyleEvents.markDirty](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L173-L211) даже при пустом повторе [StoreClient.hold](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/workers/storeClient.ts#L233-L254) успевает обойти проекты, закрыть и открыть публикацию в Store. Перенести проверку повтора в начало `markDirty`. После штатного определения ролей синхронно вычислить `change` один раз из `roles.data` и пути файла. Использовать существующие `dirty` и `reads`.

| Условие по каноническому `id` | Действие |
| --- | --- |
| В `dirty` есть запись, её `root` совпадает с `change?.root`, в `reads` нет записи | Вернуться до подготовки набора проектов и вызова `hold`, без мутаций и уведомлений. Проверять `dirty.has(id)` отдельно. Два значения `undefined` равны только при наличии записи. |
| В `dirty` есть запись с тем же корнем, в `reads` есть незавершённое чтение | Под обычной защитой `hold` удалить только `reads` для этого `id`. Сохранить отметку изменения и ожидающие пары без `clearDirty`, повторной инвалидации и повышения поколений. |
| Первая правка либо корень изменился, включая переход к определённому корню или обратно | До первой мутации взять прежний `hold`. При смене корня сначала выполнить `clearDirty` для старого состояния. Затем применить прежнее полное изменение с уже вычисленным `change`. |

[Чтение после сохранения или отмены правок](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L335-L356) может начаться, пока в `dirty` остаётся прежняя запись. Если пользователь успел снова изменить документ, старый ответ способен снять новую отметку как [при успехе](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L405-L417), так и [при ошибке чтения](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L459-L500). Использовать действующие сверки идентичности `this.reads.get(id) !== read`. Устаревший ответ не должен публиковать версию, снимать `dirty`, выпускать ожидающие пары или назначать проверку. Сохранить очистку ресурсов чтения в `finally` и состояние нового дескриптора до первой сохранённой версии.

Освобождать взятый `hold` в `finally`. Внешнюю защиту [changedFile](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L248-L282) на всё время файлового события оставить. Сохранить [гарантии поколений и публикации #131](../task131/01-file-facts.md), уведомление редактора и Data, учёт файла и вида метаданных, отзыв покрытия и BSL, адресную отмену и поведение локального Store. Не добавлять второй кэш или отдельный выход до определения владельца и ролей.

## ID-136-01-0002. Проверка пустоты реестра

[RuleRegistry.list](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/ruleCatalog/ruleRegistry.ts#L54-L75) создаёт и сортирует массив всех определений. Дать Host внутреннее свойство реестра, читающее `entries.size` напрямую. Учитывать каждое зарегистрированное правило, включая отключённое. Не хранить отдельный счётчик и не выводить пустоту из номера ревизии или настроек проекта.

Заменить семь проверок `list().length` в исходной ревизии.

| Путь | Что сохранить |
| --- | --- |
| `core/events.ts` — `changedFile`, `applyDeletion` | Выход с очисткой `dirty` при пустом реестре |
| `core/eventProjects.ts` — `refresh`, `applyRuleSettings` | Условия обнаружения с учётом известных и явно запрошенных проектов, обработку настроек и уведомления |
| `core/scheduler.ts` — `execute`, `scheduleScope` | Для пустого реестра пропуск фоновой постановки и прежний короткий путь `queued → noApplicableRules` только в `all` для `full` при `!execution.sourceKeys?.length`. Условие включает отсутствие ключей и явный `[]` |
| `service.ts` — `changeRules` | Первое добавление определять до вызова `mutate`. После удаления последнего правила реестр снова пуст |

Сохранить этот предикат только в [короткой ветке Scheduler](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scheduler.ts#L194-L198). В [отборе источников Planner](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scanSelection.ts#L73-L119) явный `[]` по-прежнему задаёт пустой набор, отсутствие `sourceKeys` снимает это ограничение. Оставить `list()` для упорядоченной выдачи и там, где нужны сами определения, включая сбор ревизий. Не менять `select` и логику применимости правил.

## ID-136-01-0003. Точные зависимые пары в очереди

[ScanScheduler.schedulePairs](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scheduler.ts#L388-L393) сейчас вызывает постановку для каждой пары. При нескольких правилах одной цели [collect и mergeScopes](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scheduler.ts#L40-L75) многократно пересобирают растущий массив. Устранить этот повтор в пределах одного вызова `schedulePairs(root, pairs, sourceKey)`.

1. За один проход сгруппировать пары по `targetKey` в порядке первого появления целей. Внутри каждой группы сохранить порядок первого появления `ruleId`. Для дубля заменить значение последним исходным объектом пары на прежнем месте. [originalBslUris](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/identity.ts#L25-L33) хранит исходное написание URI по ссылке на объект. Не пересоздавать пары из двух строк.
2. Передать каждую непустую группу один раз в штатный [scheduleScope](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scheduler.ts#L334-L355) как `partial` с точными `pairs` и исходным ограничением `sourceKeys`, включая его отсутствие. `pendingTargetId` использует первую пару. Смешение целей на этом шаге связало бы их сроки ожидания. Для одиночной пары не требовать отдельной вложенной карты. Временные группы живут только в рамках вызова.
3. Сохранить объединение с уже ожидающими парами той же цели, отдельные 300 мс ожидания от последней постановки каждой цели и штатное объединение готовых совместимых областей при запуске. Повтор одной цели не должен задерживать остальные. Сохранить действующие границы отмены правил, источников и проектов, включая проверку допуска после ожидания Git.

Не превращать точные пары в произведение списков правил и целей. Сохранить разделение проектов, источников, настроек, ручных запусков и автоматических сохранений. Отбор зависимостей в `rescheduleAffected` и отдельные вызовы из `CheckModeProjects.settle` после проверки Git остаются у прежних владельцев. Не вводить дополнительное окно накопления.

## ID-136-01-0004. Сохранения во время активного прохода BSL

Когда [remote.fence в ScanPlanner](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scanPlanner.ts#L881-L896) возвращает `ScanResult`, Host заново фильтрует `finished.pairs` для каждого ключа `saves`. Обрабатывать окончательные пары Store текущего прохода при **любых** `status` и `complete` возвращённого итога, включая `cancelled`, `partial`, `error` и [`stale` после сверки Store](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/workers/storeClient.ts#L461-L485). Общий статус не определяет исход отдельной пары.

- Без записей в `saves` не обходить итог ради перепроверок. Для одной цели оставить простой отбор без групповой карты.
- Для нескольких целей один раз пройти `finished.pairs`. Накапливать только строки с `targetKey` из `saves`, сохраняя порядок и кратность строк каждой цели. Не индексировать весь проход и не менять сам итог.
- Вызвать обработчики в порядке `saves`, один раз на ключ, включая цели без результата. Повторное сохранение одной цели оставляет последний обработчик на прежней позиции. При отсутствии строк передать **пустой массив**. Аргумент `undefined` включает другой источник данных.

[Обработчик сохранения в produceBsl](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/bslProducer.ts#L150-L171) сейчас ищет подтверждение заново для каждого допущенного ID. Для нескольких ID одной цели собрать за один проход временное множество подтверждённых `ruleId` этой цели. Для одного ID достаточно обычного поиска. В удалённом режиме учитывать только переданный итог. На [локальном пути](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scanPlanner.ts#L844-L848) сохранить вызов без аргумента и учитывать только `entry.results` с `applied`.

Для подтверждения достаточно любой строки того же правила со статусом `completed` или `skipped`. Остальные статусы и отсутствие строки сами по себе правило не подтверждают. Отфильтровать исходные допущенные `ids`, сохранив порядок и кратность остатка. Вызывать повторную проверку только для непустого остатка с прежним [учётом нескольких активных проходов](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scanPlanner.ts#L46-L64). Если другой проход подтвердил правило, повтор не нужен.

Сохранить проверку последовательности сохранений, проекта, источника, поколения, версии, отмены и разрешения автопроверки при назначении. Если `fence` отклонил запрос или итог не получен из-за недоступности либо смены поколения Store, оставить штатную ошибку без вызова обработчиков сохранений. Не имитировать ответ без строк. Не менять протокол сохранения, выдачу заданий и маршрут обычных частичных проверок.
