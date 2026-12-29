# TASK-136 — Обработка событий, группировка пар и разбор итогов

[Оглавление](00-index.md) · [Приёмка](02-acceptance.md)

## ID-136-01-0001. Повторная правка изменённого документа

В [CodeStyleEvents.markDirty](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L173-L211) даже при пустом повторе [StoreClient.hold](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/workers/storeClient.ts#L233-L254) успевает обойти проекты, закрыть и открыть публикацию в Store. После штатного определения владельца и ролей синхронно вычислить `change` один раз из `roles.data` и пути файла. До подготовки набора проектов и вызова `hold` вернуть управление без мутаций и уведомлений только при одновременном выполнении четырёх условий.

- Для канонического `id` есть запись `this.dirty.has(id)`. Сохранённое значение может быть `undefined`.
- Корень не изменился, то есть `this.dirty.get(id)?.root === change?.root`.
- Действует отметка `this.store.isDirtyFile(id)`. Это синхронная проверка по имеющимся данным Host без запроса к Worker.
- Отсутствует активное чтение `!this.reads.has(id)`.

Иначе сохранить прежний путь под `hold` с освобождением в `finally`. Передать уже вычисленный `change` в существующую проверку. При записи с тем же корнем оставить прежний защищённый выход без вмешательства в чтение. При смене корня, включая переход к определённому значению или обратно, выполнить `clearDirty` под защитой до применения нового состояния. При первой правке и смене корня сохранить полную инвалидацию и отзыв чтения по прежним правилам. Не добавлять второй кэш, ожидания или ранний выход до определения ролей.

Сохранить внешнюю защиту [changedFile](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L248-L282) на всё время файлового события, [гарантии поколений и публикации #131](../task131/01-file-facts.md), уведомления редактора и Data, учёт файла и вида метаданных, отзыв покрытия и BSL, адресную отмену и поведение локального Store.

**Границы оптимизации.** После новой правки запоздалый ответ на сохранение может снять отметку редактора. Удалять `reads` при повторе с прежним корнем нельзя. В режиме `changes` сохранение `Content.xml` ещё должно отозвать результаты по описанию владельца [при успехе](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L398-L417) и [при ошибке](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/events.ts#L459-L484). После удаления каталога Store может снять отметку потомка, пока у Host ещё есть запись. Обе ситуации исключены из раннего выхода. Их исправление в задачу не входит.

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

1. При входе в один синхронный вызов `schedulePairs` зафиксировать для всей входной пачки срок `Date.now() + 300`. Время группировки входит в интервал. Сохранить срок у каждой затронутой цели отдельно. Следующий вызов продлевает ожидание только своих целей. Не менять сроки остальных маршрутов и не вводить дополнительный таймер.
2. За один проход собрать исходные пары по `targetKey` в порядке первого появления целей. Временные группы живут только в рамках вызова. Передать каждую непустую группу один раз в штатный [scheduleScope](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scheduler.ts#L334-L355) как `partial` с точными `pairs` и прежним ограничением `sourceKeys`, включая его отсутствие.
3. Сначала вычислить `pendingTargetId` по исходной форме с первой парой цели без полей `files` и `targetKeys`. Затем внутри прежней группы совместимых ограничений выполнить одно объединение с ожидающим запросом, если он есть. Для новой группы из нескольких **исходных** пар воспроизвести результат `mergeScopes` за одно объединение. Даже если все пары дублировали одну, у итоговой области будут `files: []` и `targetKeys: []`. Для единственной исходной пары без предшественника сохранить прежнюю форму без этих полей. Различие наблюдаемо при [повторной постановке](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scheduler.ts#L329-L339), поскольку `files` входит в ключ. Не менять глобально `pendingTargetId` или обработку одиночной готовой области при запуске.
4. Сохранить порядок первого появления `ruleId` внутри цели, включая уже ожидающие пары. Для дубля оставить на прежнем месте последний исходный объект. [originalBslUris](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/identity.ts#L25-L33) хранит исходное написание URI по ссылке на объект. Не пересоздавать пары из двух строк.

Оставить штатное объединение готовых совместимых областей при запуске, границы отмены правил, источников и проектов и проверку допуска после ожидания Git. Не превращать точные пары в произведение списков правил и целей. Сохранить разделение проектов, источников, настроек, ручных запусков и автоматических сохранений. Отбор зависимостей в `rescheduleAffected` и отдельные вызовы из `CheckModeProjects.settle` остаются у прежних владельцев.

## ID-136-01-0004. Сохранения во время активного прохода BSL

Когда [remote.fence в ScanPlanner](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scanPlanner.ts#L881-L896) возвращает `ScanResult`, Host заново фильтрует `finished.pairs` для каждого ключа `saves`. Обрабатывать окончательные пары Store текущего прохода при **любых** `status` и `complete` возвращённого итога, включая `cancelled`, `partial`, `error` и [`stale` после сверки Store](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/workers/storeClient.ts#L461-L485). Общий статус не определяет исход отдельной пары.

Использовать смежность строк одной цели только на этой внутренней границе. [finishScan](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/store/scanLedger.ts#L147-L170) сортирует пары по `targetKey` и `ruleId`. [Store Worker](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/workers/storeWorker.ts#L280-L290) возвращает этот итог, а [currentScan](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/store/freshness.ts#L156-L188) сохраняет порядок оставшихся строк. Не сортировать повторно и не требовать такого порядка от локальных результатов или произвольного `ScanResult`.

- Без записей в `saves` не обходить итог ради перепроверок. Для одной цели оставить простой отбор без карты.
- Для нескольких целей один раз пройти `finished.pairs`. Хранить только границы непрерывных диапазонов для ключей из `saves`. Проверять принадлежность через `saves.has`. Начало диапазона с индекса 0 допустимо. Не строить индекс всего прохода и не копировать строки всех сохранений заранее.
- Вызвать обработчики в порядке `saves`, один раз на ключ. Повторное сохранение одной цели оставляет последний обработчик на прежней позиции. Передавать срез одной цели за раз с исходным порядком и кратностью строк. При отсутствии строк передать **пустой массив**. Аргумент `undefined` включает другой источник данных.

[Обработчик сохранения в produceBsl](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/bslProducer.ts#L150-L171) сейчас ищет подтверждение заново для каждого допущенного ID. Для нескольких ID собрать за один проход временное множество подтверждённых `ruleId` только текущей цели. Для одного ID достаточно обычного поиска. В удалённом режиме учитывать только переданный итог. На [локальном пути](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scanPlanner.ts#L844-L848) сохранить вызов без аргумента и учитывать только `entry.results` с `applied`.

Достаточно любой строки того же правила со статусом `completed` или `skipped`. Отфильтровать исходные допущенные `ids`, сохранив порядок и кратность остатка. Для непустого остатка сохранить [учёт пересекающихся проходов](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/a530deae/src/features/codeStyle/core/scanPlanner.ts#L46-L64) отдельно для каждого ID и данной версии цели. Повторять правило, только если все принявшие его для этого обновления проходы сообщили об отсутствии подтверждения. Не ждать проходов, которые этот ID не приняли.

Сохранить проверку последовательности сохранений, проекта, источника, поколения, версии, отмены и разрешения автопроверки при назначении. Если `fence` отклонил запрос или итог не получен из-за недоступности либо смены поколения Store, оставить штатную ошибку без вызова обработчиков сохранений. Не имитировать ответ без строк. Не менять протокол сохранения, выдачу заданий и маршрут обычных частичных проверок.
