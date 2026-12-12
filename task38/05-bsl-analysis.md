# 05 — Анализ BSL

[Task 38](00-index.md) · [Исходная версия](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle)

## ID-038-05-0001 · P2 · Учёт обращения правила к анализу

В [`core/targetRunner.ts:116-147`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/core/targetRunner.ts#L116-L147) три метода анализа повторяют проверку вида цели, регистрацию входа и отслеживание обещания. При попадании в кэш чтения может не быть, но каждое правило должно отметить собственную зависимость от цели. В [`core/targetSources.ts:166-170`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/core/targetSources.ts#L166-L170) проверяется подтверждение уже заявленного входа. Пропуск регистрации у второго потребителя обнаружит прямой тест `runTarget`.

**Изменение.** В области одного правила выделить синхронную локальную функцию с ленивой фабрикой результата и соответствующим текстом ошибки. Для неподходящей цели вернуть через `track` отклонённое обещание `unsupportedSource` без чтения. Для BSL сначала зарегистрировать `usedInputs.add('target')`, затем передать в `track` результат фабрики без дополнительной async-обёртки.

**Граница.** Сохранить отдельные кэши цели для BSL, синтаксиса запросов и двух режимов семантики, токен цели и независимые пути `read` и `readRelated`. При анализе с метаданными оставить отдельный `.then` для передачи URI каждому потребителю до завершения. Общий результат здесь не требует тождества возвращаемых обещаний.

**Проверка.** [`bslExecution.test.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/bslExecution.test.ts) (156–268, 321–417), [`metadataSource.test.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/metadataSource.test.ts) (172–183), [`workerPool.node.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/workerPool.node.ts) (311–366). Дополнительно через `runTarget` вызвать только `analyzeBsl` из двух правил без последующего `read`, который маскирует пропуск регистрации. Ожидать один анализ и вход target у обоих, пустые входы у правила, читающего лишь дескриптор. Проверить отслеживание ошибки при вызове без await на неподходящей цели. См. ID-011-03-0008/0009 и ID-015-04-0004/0005.

## ID-038-05-0002 · P3 · Переходы препроцессора

В [`analysis/bsl/analyzeBsl.ts:61-141`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/features/codeStyle/analysis/bsl/analyzeBsl.ts#L61-L141) цикл `parseBodies` меняет два стека по разным правилам. Изолировать обработку директив в функции этого же файла. Она принимает текст, текущее тело либо undefined и стек директив, меняет только этот стек и возвращает существующий `Skipped` либо undefined. Цикл сохраняет проверку отмены, ранний возврат, переход к следующему токену и итоговую проверку обоих стеков.

**Почему важно тождество.** Обычный `Else` заменяет тело при неизменной глубине и индексе конструкции. Сравнивать нужно сам `OpenBody`. Проверить [`bslAnalysis.test.ts`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6e797007b05269e917094581e3bb94fcbba49e58/src/test/codeStyle/bslAnalysis.test.ts) (77–98) и дополнить случаем равной глубины, ожидая `ambiguous-structure`.

```bsl
If X Then
#If Client Then
Else
#Else
#EndIf
EndIf
```

Сверить повторный `#Else` и пропуск неизвестной директивы. См. ID-011-02-0011/0012. Сохранить действующую лексику и время жизни снимка. Межзапусковый кэш меняет эти гарантии, а удержание второго массива токенов ради SDBL не имеет подтверждённого выигрыша.
