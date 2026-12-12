# 05 — Анализ BSL

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-05-0001 · P1 · Замер · Заморозка токенов

В [`tokenize.ts:30-35`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/bsl/tokenize.ts#L30-L35) каждый токен имеет диапазон и две позиции. Для N токенов ready-модели общий [`freezeSnapshot.ts:2-6`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/core/freezeSnapshot.ts#L2-L6) проходит минимум 4N объектов с Object.isFrozen и Object.values, формируя временные массивы значений.

**Обязательное сравнение с вариантом B из [опыта Б1](12-experiments.md).** После успеха parseBodies в [`analyzeBsl.ts:163-172`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/bsl/analyzeBsl.ts#L163-L172) замораживать обе позиции, диапазон и токен явно, затем сам массив lexical.tokens. Оставить остальную модель и общий механизм без изменений. Число Object.freeze не сокращается. Смысл эксперимента — измерить стоимость универсального обхода и выделения массивов на неизменном количестве объектов.

**Риск и приёмка.** Специализированный код должен оставаться корректным при добавлении вложенного поля. Нужен тест глубокой неизменяемости всех вариантов токенов, включая комментарии, тождества ссылок в tokens, codeTokens, body.name, диапазонов UTF-16 и двух потребителей. Сохранить прежний путь skipped и отмену. Сверить bslAnalysis.test.ts (14–30, 65–129), bslExecution.test.ts (344–390, 413–450), [API 2](../task39/04-bsl.md). Сравнить время и пик памяти готового разбора и всей цели на малых и больших модулях в обоих исполнителях. При отсутствии выигрыша оставить универсальный обход.

**Вердикт.** Проверить в сборке расширения. В 40 из 40 пар на каждом из трёх синтетических входов вариант B быстрее. Выигрыш для отдельного analyzeBsl нельзя переносить на весь проект. Перед внедрением повторить на версии Node в VS Code и сохранить глубокую неизменяемость при развитии модели.
