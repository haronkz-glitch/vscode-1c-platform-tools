# TASK-136 — События, очередь зависимых пар и сохранения BSL в Host

[Issue #136](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/136) · [Анализ #133](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/133) · [Правила тестирования](../testing-rules/index.md)

## ID-136-00-0001. Задача

Сократить повторную работу Extension Host при редактировании файла, изменении общего входа нескольких правил и сохранении модулей во время активной проверки BSL. Сохранить актуальность выдачи, состав и порядок точных перепроверок.

1. [Обработка событий, группировка пар и разбор итогов](01-implementation.md)
2. [Карта покрытия и приёмка после реализации](02-acceptance.md)

## ID-136-00-0002. Границы

Исходная точка анализа — [main a530deae](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/a530deaeb755f942612cf6dc4001f831e116cba1). Пути к продукту даны от `src/features/codeStyle/`. Задача охватывает пункты [1а](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/133#issuecomment-8175559289), [1 и 2](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/133#issuecomment-8175533369) и [2б](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/133#issuecomment-8175566004) анализа Host.

Изменения ограничить Host подсистемы Code Style и необходимыми функциональными тестами. Сохранить публичный API, протоколы и роли Host, Data, Compute, Store и Dispatcher. Выбор правил по видам целей, передача плана, работа Dispatcher, интерфейс пользователя и остальные пункты #133 в эту задачу не входят.

Сохранить [возможности независимых авторов](../task127/06-universality.md) в рамках действующих контрактов. Решение должно работать с любым числом и порядком правил, в том числе добавленных позднее. Не привязывать его к текущим ID, каталогу, набору запросов, данным УТ или логике конкретного скрипта. Сохранить индивидуальный допуск, зависимости, отмену и результаты каждого правила. Расширять возможности движка не требуется.
