# Что можно вынести из BSL-правил

[План исследования](00-index.md)

## Комментарии и имена процедур

[`analyzeBsl.ts:163-168`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/analysis/bsl/analyzeBsl.ts#L163-L168) уже строит массив токенов без комментариев. Такой же отбор повторяют [`bsp-predefined-values.js:172`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/bsp-predefined-values.js#L172), [`bsp-user-messages.js:214`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/bsp-user-messages.js#L214), [`read-attributes-by-reference.js:155`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/read-attributes-by-reference.js#L155) и [`extractQueryLiterals.ts:158-169`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/analysis/sdbl/extractQueryLiterals.ts#L158-L169). При всех потребителях можно свести пять построений к одному. Массив хранит ссылки, поэтому цена — удержание O(T) ссылок до конца цели, где T — число токенов. Сохранить исходный массив с комментариями. У alignment и method-description есть собственные обращения к нему.

Токен имени уже распознан при разборе тела процедуры или функции. Предоставление этой ссылки в модели позволит собирать локальные имена при обходе тел в двух проверках БСП. У сообщений потребность зависит от checkGlobalMessage. Не объединять извлечение параметров — проверки описания и чтения по ссылке расходятся по положению и допустимости имени.

## Модуль и свойства

Пара [`bsp-user-messages.js:41-95`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/bsp-user-messages.js#L41-L95) и [`bsp-predefined-values.js:44-87`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/bsp-predefined-values.js#L44-L87) повторяет распознавание путей Designer/EDT, определение основной конфигурации, поиск XML/MDO и чтение флагов. Платформа может предоставить вид модуля и флаги без подстановки готовой «стороны исполнения». В обоих правилах чтение условно. Если оно не понадобилось, не создавать файловую зависимость. Решение об исключении конкретного модуля БСП принадлежит правилу.

## Директивы

[`bsp-predefined-values.js:89-161`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/bsp-predefined-values.js#L89-L161) и [`bsp-user-messages.js:97-165`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/user-rules/bsp-user-messages.js#L97-L165) повторяют разбор выражения и переходы по ветвям. Общими являются грамматика и стек. Для предопределённых значений различаются управляемый клиент, обычный клиент, сервер и внешнее соединение. Для сообщений — клиент и сервер с другой трактовкой неопределённости. В выражении `#If ExternalConnection Or MobileAppServer Then` первое правило допускает сервер и внешнее соединение, второе — клиент и сервер. Проекция первой маски на вторую потеряла бы клиент.

**Граница переноса.** Не переносить в платформу таблицы имён БСП, выбор замены, пересечение с аннотацией, принятие решения при пустом пересечении и исходный контекст формы. Сохранить раздельными обходы операторов с индексами исходных токенов и анализ потока типов с индексами токенов без комментариев. Универсальное разбиение на операторы не имеет общего контракта.
