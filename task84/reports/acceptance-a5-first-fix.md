# Проверка первой дельты A5

Git HEAD: 78dc2067e2d34dc77370d6b8857b9ea80ef582d4
Отпечаток исходников анализа: ef789025b37cea852a5b48cf68d9584f77c4b96d39e75de6199db0f77a13fbbf
SHA-256 after-a5.diff: 3a15a31581718cc042cfce62999f82464474d374ef356a86f7c01e7bf0db15f2

Обе адресные попытки на Windows завершились exit 1. Первый запуск A stale, B completed. Событие появления XML запустило независимую metadata-проверку и ровно один точный повтор A. Повтор A не опубликовал замечание, ответ Data стал staleSource. B сохранён.

В extra-dependency-fixed-trace/data-trace.jsonl срабатывает MetadataReadCache.cached после физического чтения. current() проходит, но isCurrent() возвращает false. Два потребителя читают одну цель cf-md-object-get одновременно. Возможное отличие их stamp — поле target.objectType у metadata-цели и у BSL-чтения флагов. Физический Java DTO содержит актуальный флаг true.

Воспроизведение из корня проекта: node <каталог-артефактов>/extra-run.cjs dependency <новая-метка>. Артефакты: extra-dependency-fixed/evidence.json, extra-dependency-fixed-trace/evidence.json и data-trace.jsonl, dependency-fixed-trace.log. Продуктовый код, общие профили и УТ не менялись. Полный набор после первой дельты не запускался.
