# 06 — Анализ SDBL

[Task 42](00-index.md) · [База rev3](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle)

## ID-042-06-0001 · P2 · Анализ · Обращения к WASM при проверке дерева

[`adaptQuery.ts:35-70`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/sdbl/adaptQuery.ts#L35-L70) повторно читает свойства узлов. У установленного web-tree-sitter 0.27.2 массив namedChildren кэшируется, но геттеры type, endIndex и isExtra обращаются к WASM.

**Изменение.** В validateTree сохранить type в ветви !tooDeep и endIndex листа после проверки startIndex. Для корректного дерева без превышения глубины оценка экономии — V − T + L чтений геттеров, где V — число узлов, T — узлы table_source, L — листья. В child использовать find по namedChildren с прежними проверками !isExtra и типа вместо формирования временного массива. Не вводить кэш дерева.

**Проверка.** Сохранить короткое замыкание условий, ERROR и MISSING, пропуски между узлами, предел глубины, JOIN, отмену, UTF-16 и освобождение дерева через finally. Сверить queryAnalysis.test.ts (16–107, 127–170, 231–290), корректные и ошибочные пакеты, число обращений и длительность построения модели отдельно от синтаксического разбора.

## ID-042-06-0002 · P2 · Анализ · Наличие колонок без копирования ключей

В [`resolveQuerySelect.ts:193-232`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/sdbl/resolveQuerySelect.ts#L193-L232) и [`resolveQuerySelect.ts:641-668`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/514ae6b50b5807e1b732a4df5199eb08148d7595/src/features/codeStyle/analysis/sdbl/resolveQuerySelect.ts#L641-L668) для схемы формируются таблица полей и множество тех же ключей. В resolveQueryFields.ts (14, 144, 218, 254) используется только has. Сузить внутреннюю зависимость до операции has и передать имеющуюся Map для всех трёх путей. Оставить множества проекций и временных таблиц без схемы.

В tableFields сначала добавить имя в нижнем регистре, затем отличающееся нормализованное английское имя с тем же правилом подстановки отсутствующего значения. Не терять пустую строку и различие между отсутствием ключа и коллизией с null. Для F полей и K ключей можно избежать F + 1 множества, 2F временных массивов и копирования K ключей. Проверить конфликт имён разных полей, совпадение двух имён одного поля, параметры, табличные части, звёздочку, самосоединение и неполную схему в обоих режимах. См. querySemantics.test.ts (34–76, 258–329, 494 и далее) и query-ambiguous-field.user.test.ts (74–100).
