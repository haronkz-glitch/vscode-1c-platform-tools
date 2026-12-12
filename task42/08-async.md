# 08 — Асинхронные операции

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-08-0001 · P3 · Анализ · Цепочка с неизвестным получателем

[`read-attributes-by-reference.js:457-500`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/user-rules/read-attributes-by-reference.js#L457-L500) вызывает асинхронный member даже при отсутствующем values. В [`read-attributes-by-reference.js:312-318`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/user-rules/read-attributes-by-reference.js#L312-L318) немедленно строится пустой ответ. Перенести проверку отсутствия values к единственному вызову непосредственно перед member, после продвижения индекса и обработки аргументов. Ветвь пустого массива остаётся активной. Для цепочки X.a.b.c с неизвестным X это до трёх лишних приведений регистра, объектов ответа, Promise и await.

**Риски и проверка.** Сохранить опрос отмены на каждом шаге, обращения из X.a[Ref.Code].b и X.a.f(Ref.Code), порядок отказов Promise.all, смешанные типы и координаты. Уменьшение числа микрозадач меняет моменты наблюдения отмены, поэтому проверить длинную цепочку в обоих исполнителях. Сверить read-attributes-by-reference.user.test.ts (112, 144, 207, 264, 289, 307). Изменять поставляемый скрипт только при оправданном выигрыше с обновлением версии и changes. Установленным копиям понадобится повторный импорт.
