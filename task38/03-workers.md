# 03 — Воркеры и многопоточность

[Task 38](00-index.md) · [Исходная версия](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle)

## ID-038-03-0001 · P2 · Проверка пакета результатов

В [`workers/workerPool.ts:221-238`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/workers/workerPool.ts#L221-L238) обработчик ответа одновременно проверяет формат данных, завершает задание и освобождает воркер. Из-за этого при изменении протокола приходится разбираться в управлении слотом.

**Изменение.** Перенести только условие на строках 224–232 в чистую функцию `validResultPairs` рядом с `validBslRead` в [`workers/workerProtocol.ts:41-68`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/workers/workerProtocol.ts#L41-L68). Передавать задание, сообщение и уже созданную карту правил `ids`. Проверять идентичность проекта, цели и источника, число и уникальность пар, обе ревизии, версию источника, массивы и допустимые статусы. Сохранить текущий порядок проверок без дополнительного обхода или сортировки.

**Граница.** Пул по-прежнему отсекает чужой экземпляр, поколение и taskId, первым проверяет подтверждение чтения BSL и состояние декодирования. Сохранить текст и маршрут ошибок. Только после успеха идут наблюдение за временем, сброс `retried` и `finish`. Не менять число воркеров, политику повторов и параллелизм целей.

**Проверка.** В [`workerPool.node.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/workerPool.node.ts) сверить замену воркера (184, 195), подтверждения чтения и смену назначения (616–715). Через существующий `protocolProbe` дополнительно подать две пары в обратном порядке (принять), дубль при верной длине, чужой ключ, ревизию, версию и неизвестный статус (отвергнуть). Сравнить ошибку и число вызовов проверки до и после.

Основание — [Task 13, пул](../task13/02-worker-pool.md), ID-013-02-0009/0010 и [обмен данными](../task13/03-scheduling-and-data.md), ID-013-03-0015.

## ID-038-03-0002 · P2 · Обслуживание запросов к источнику

В [`workers/workerPool.ts:156-248`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/workers/workerPool.ts#L156-L248) ветка `sourceRequest` вложена в обработчик сообщений рядом с проверкой результата. При чтении кода трудно отличить запрос дополнительных данных от окончательного ответа.

**Изменение.** Внутри `execute` рядом с `post` выделить синхронную функцию для `sourceRequest`. Оставить в её замыкании прежние `reads`, `lastRequestId` и `decodeState`. В `active.message` сохранить явное разделение двух видов сообщений. При работе с типами можно убрать дубль сигнатуры в [`workers/workerProtocol.ts:14`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/workers/workerProtocol.ts#L14), переэкспортировав `RequestSource` из [`core/targetData.ts:25`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/core/targetData.ts#L25) под прежним именем `ReadSource` только как тип.

**Граница.** Синхронное исключение должен перехватить [обработчик пула](../task13/06-cancellation-and-errors.md) в [`workers/workerPool.ts:101-118`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/workers/workerPool.ts#L101-L118). Сохранить отложенный вызов через Promise и `runInAsyncScope`, проверку активного задания перед ответом, состояния чтения и код ошибки. При завершении дождаться обычного ввода-вывода. Ждать остановки только при установленном `stoppedWorker`. После штатного результата живой воркер принимает следующее задание. Позднее декодирование не должно задерживать отмену.

**Проверка.** В [`workerPool.node.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/workerPool.node.ts) (104–155, 482–499, 520–556, 574–614, 658–715) сверить контекст AsyncLocalStorage, отмену при зависшем декодировании, ожидание чтения и поведение при замене воркера. Дополнить случаями повторного requestId и неверного ruleId. Ошибка должна возникнуть до обращения к источнику. См. ID-013-06-0012 и ID-015-06-0007/0008.

## ID-038-03-0003 · P2 · Запуск замены при появлении работы

Чтение свойства `available` в [`workers/workerPool.ts:70-78`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/workers/workerPool.ts#L70-L78) может запустить поток. После отмены это действие инициирует очередь при появлении готовой цели. По имени свойства побочный эффект не виден.

**Изменение.** Сделать операцию явным синхронным методом, например `restoreAndCountAvailable()`, с прежним телом. Одновременно поменять узкий тип зависимости и единственный рабочий вызов в [`core/scanWorkQueue.ts:48-120`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/core/scanWorkQueue.ts#L48-L120). Сохранить место вызова внутри выдачи живой цели, без второго чтения, await или резервирования. Сохранить синхронную ошибку недоступности, частичную готовность пула и различие между аварией и отменой.

**Проверка.** Обновить подмены в [`planner.test.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/planner.test.ts) (317), [`scanWorkQueue.test.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/scanWorkQueue.test.ts) (16, 72), [`workerPool.node.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/workerPool.node.ts) (49–57, 104–130, 195–242, 510–556, 655). Пустая либо отменённая очередь не запускает замену при изменении ёмкости. После выхода отменённого потока первая готовая цель вызывает метод и выполняется после ready даже при занятом бюджете подготовки.

[Task 13](../task13/01-architecture.md) и ID-013-03-0016 задают общую очередь и пул. Отдельный пул, барьер готовности всех потоков, безусловный перезапуск и повтор потерянной проверки изменили бы действующий порядок работы.
