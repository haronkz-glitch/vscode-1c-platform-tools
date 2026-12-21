# Приёмка исправления A5 для issue #84

Git HEAD 78dc2067e2d34dc77370d6b8857b9ea80ef582d4. Отпечаток исходников анализа после двух дельт — ad0aa080a3fb93552a5f3ef92b540c07c0459bbc77b0a2b8fe48e411c93fb0fe. SHA-256 общей after-a5.diff — 4e3e2e1b55778b9e609fd7616d404c1b2f1ecf608bac474f93992abbc5b139b5. SHA-256 второй a5-stamp.diff — ecff82beab2aeaf1e86a111534b45161d2b23fbbbd663e7adb76a493e3d4d305.

Исходный горячий after относится к отпечатку 071362d7f96ebae425141a6a7ff9ed3773eff7864870206160d8c1b0ba125fb1. Его результаты из acceptance-final.md и comparison.json сохранены на измеренной редакции. Исправление A5 проверялось на малой Windows-фикстуре. Дополнительный проход УТ не проводился.

## Реальные VS Code, Host, Data, Java и Store

1. XML общего модуля первоначально отсутствовал. Его читал только A, а Store зарегистрировал вход до физического stat. Барьер удерживал возврат ENOENT до записи файла и передачи поколения 1 от Host к Data.
2. Первая проверка завершилась с A stale и B completed. Store опубликовал только B, старая выдача A отсутствует во всех снимках.
3. Единственный точный повтор A завершился и опубликовал present, B сохранился. Один физический запрос Java вернул свойства общего модуля с clientManagedApplication=true для двух параллельных потребителей. Самостоятельная metadata-проверка этого XML завершилась, errors пусты на обоих повторных путях.
4. Журналы не содержат отказов Data RPC. Код завершения адресной проверки 0.

Основные артефакты: extra-dependency-stamp-concurrent/evidence.json, extra-dependency-stamp-concurrent/data-trace.jsonl, dependency-stamp-concurrent.log. Первая повторная адресная проверка также прошла, extra-dependency-stamp-fixed/evidence.json. Воспроизведение из корня проекта: node <каталог-артефактов>/extra-run.cjs dependency <новая-метка>. Инструментированные сборки и профили создаются вне репозитория.

## Проверки сборки

npm run typecheck exit 0, typecheck-after-a5.log.

npm run test:code-style exit 0, test-code-style-after-a5.log. VS Code 1.150.0 запускался в двух новых профилях clean-after-a5-full. Основной Extension Host — 1403 passed, 45 pending. Workspace Extension Host — 20 passed, 2 pending. Node — 59 passed, 0 failed. Прошли #71 для Designer с известной и неизвестной схемой, ID-051 собственного модуля, 0029 обеих операций и тесты отмены общего чтения. Четыре варианта ID-051 заимствованного модуля входят в pending; для них в отчёте нет результата выполнения.

Одна предварительная команда завершилась до запуска npm из-за экранирования пути preloader в Windows, test-code-style-after-a5-prelaunch.log. Исправлено указанием пути с прямыми разделителями. Полный набор фактически выполнялся один раз.

Отпечаток анализа совпал до и после проверок. SHA-256 settings.json существующего общего профиля совпал до и после проверок — 948f4e1c844cf82cdc6c35e21dae981a50ade043c843d4fc97ca6e379faf14f6. git diff --check exit 0. Исходники и тесты репозитория в ходе проверки не менялись.
