# Task 98. Пакетное чтение схем MD-Sparrow в Data

[Issue #98 — ТЗ](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/98). [Продуктовая база c6a9e06](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/c6a9e06e2191194dcd67d08348cdbeca0bdc0a30) содержит #97. Ветка Tasks — документация; разработка в отдельной task-98 от main, фиксировать актуальный SHA базы и сверить пути до работы.

[MD-Sparrow #1](https://github.com/haronkz-glitch/md-sparrow/issues/1) принят. [Стабильный v0.8.0-rev.1](https://github.com/haronkz-glitch/md-sparrow/releases/tag/v0.8.0-rev.1): md-sparrow-0.8.0-rev.1-all.jar, 64 113 390 байт; SHA-256 4d1ff2bb9fa8ce4190ce67b69b6c3c1f001042455655b968a7f9558e1d907981. [Commit тега b8b84e3](https://github.com/haronkz-glitch/md-sparrow/tree/b8b84e3625bb3a674498eb18737e0d5608d6aaa0); Release/CI success. Java API cf-md-query-tables-batch принимает 1–16 объектов.

| Цель | Спецификация | Приёмка |
|---|---|---|
| 1. Загрузка нашего JAR | [01. Маршрут](01-routing.md), 01-0001…0003 | A1, A6 |
| 2. Одна очередь, пакеты | [01. Маршрут](01-routing.md), 01-0004…0006 | A2–A4 |
| 3. Результаты/ошибки/отмена | [02. Транспорт](02-transport.md), 02-0001…0006 | A2–A6 |
| 4. Изменения и проверки | [03. Реализация](03-implementation.md), 03-0001…0005; [04. Приёмка](04-acceptance.md), 04-0001…0007 | A1–A7 |

Полный ID: ID-098-01-0001. Логическое чтение — одна прежняя заявка схемы от QueryMetadataSource, после существующей проверки cache/pending либо по существующему прямому пути. Физическая команда — один read-json (single/batch). Не путать пакет KnownBatch от Compute, 4 активных логических чтения KnownReads, 2 Java-процесса Data, максимум 16 объектов одной физической команды. Пример: из 10 уже ожидающих совместимых промахов можно собрать один пакет; ранее выданные команды не ждут соседей. Это не гарантия конкретной экономии секунд. Не включать отдельные пункты по кэшу forMember, правам или формам, не менять номер версии Platform Tools и не выпускать релиз.
