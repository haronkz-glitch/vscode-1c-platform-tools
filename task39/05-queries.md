# 05 — Запросы и метаданные

[Оглавление](00-index.md) · [Issue #39](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/39)

## ID-039-05-0001 · Одна возможность семантического анализа

В requires достаточно `analyzeQuerySemantics`. Имя гарантирует оба режима. Не читать схемы при регистрации и не вводить отдельные возможности для каждого поля. В [`semanticTypes.ts:7-17`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/analysis/sdbl/semanticTypes.ts#L7-L17) и [`types.ts:275-293`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/core/types.ts#L275-L293) выразить гарантии результата с учётом выбранного режима. Сверить с производителем [`analyzeQuerySemantics.ts:18-39`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/analysis/sdbl/analyzeQuerySemantics.ts#L18-L39).

| Вызов | Что доступно после ready |
| --- | --- |
| Без параметров | Семантика пакетов и обязательные operands для условий, без чтения схем |
| С `{ metadata: true }` | Те же базовые данные, metadataMode = query-tables, nameResolutionVersion = 1, массив nameProblems в каждом пакете, включая пустой |

nameResolutionVersion относится к модели разрешения имён. Это не версия оболочки JS. В обоих режимах сохранить skipped и исходные причины отказа. При недоступной схеме не терять признак расширенного режима. Сохранить различие неизвестной зависимости, доказанного отсутствия источников и отсутствующего значения. Синтаксис общий для цели, семантический результат отдельный на режим. Сохранять URI прочитанных схем у каждого потребителя при попадании в кэш.

В #39 заменить проверки отсутствующего метода контрактными проверками загрузки на синтетических определениях и тестами формы результата производителя. В #40 убрать дублирующую проверку версии API из трёх реальных правил. Не подменять ошибку загрузчика отсутствием замечаний.

## ID-039-05-0002 · Снятие скобок

`context.unwrapQueryGroups(expression)` — синхронная функция без зависимости от this. Для null и undefined вернуть то же значение. Для выражения использовать [`rowBounds.ts:181-187`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/analysis/sdbl/rowBounds.ts#L181-L187) с проверкой отмены на каждом узле group. Вернуть ссылку на исходное внутреннее выражение без копирования, преобразования операндов и обхода других узлов. Стоимость пропорциональна глубине цепочки, дополнительная память постоянна.

Сверить исходный узел без скобок, несколько уровней группировки, пустые значения и отмену на промежуточном звене. Одна и та же ссылка должна оставаться пригодной для обращения к привязкам. Не снимать группировку автоматически при построении ключа operands. Не заменять предметные критерии независимости, сортировки и объединения замечаний общим индексом. [Сопоставление правил](../research-code-style-api/05-common.md).

## ID-039-05-0003 · Чтение метаданных

Для API 2 гарантировать наличие `readBslMetadata()` для владельца и `readBslMetadata(kind, name)` для объекта. В типах поддержать эти две формы без перегрузки с одним аргументом. Тип возвращаемого значения — Promise записи метаданных либо undefined. Сохранить undefined вне BSL, при неустановленном владельце, отсутствии объекта или реализации чтения у поставщика. Неподтверждённый состав типов у поля остаётся `types: []`. Ошибку фактического чтения передавать вызывающему коду. См. [`bslMetadataSource.ts:43-48`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/sources/bslMetadataSource.ts#L43-L48), [`bslMetadataSource.ts:97-105`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/sources/bslMetadataSource.ts#L97-L105) и [`targetSources.ts:112-126`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/core/targetSources.ts#L112-L126). Не добавлять молчаливый возврат пустого результата при отсутствии метода.

Сохранить [`targetRunner.ts:141-156`](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/6c40980a73c512db1c67b50031efbd19e987c9d2/src/features/codeStyle/core/targetRunner.ts#L141-L156) с переиспользованием по паре вида и имени независимо от регистра в пределах цели и записью зависимостей каждого правила. Для флагов общего модуля использовать [специальное чтение](04-bsl.md). Не переносить вычисление предметных профилей или проверку типов реквизитов в этот метод. Не добавлять кэш производных данных полей без измерений после миграции.
