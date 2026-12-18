# Горячий профиль УТ · detailed

Полный анализ — **45.399 с**. События commit с непустыми issueBuckets не было.
54,756 с в #74 — ориентир. По этим двум запускам нельзя измерить накладные расходы датчиков.

Полный прогрев в том же процессе исключён из измерения. Сверка SHA-256 пар и замечаний с прогревом — совпадение.

## Контроль результата

| Показатель | #74 | Сейчас | Сверка |
|---|---|---|---|
| targets | 18891 | 18891 | совпало |
| pairs | 168430 | 168430 | совпало |
| issues | 574522 | 574522 | совпало |
| status | partial | partial | совпало |
| unchecked | 4489 | 4489 | совпало |
| errors | 0 | 0 | совпало |
| rules | 18 | 18 | совпало |
| sources | 3 | 3 | совпало |
| checkMode | all | all | совпало |
| groups | 18891 | 18891 | совпало |
| retryPairs | 0 | 0 | совпало |
| inventoryRetry | 0 | 0 | совпало |
| acceptIO | 0 | 0 | совпало |

Пары — только счётчики, идентичность не доказана. SHA-256 · `051ace23c74497cdd22bb1afe90fd1b4a72856e615c396ac0ef67ad94150eb52`

Замечания — только счётчики, идентичность не доказана. SHA-256 · `05df49a20190c295316d67c2051d9c7b231d25d342dd1861ea6e6f69f3c77741`

| Показатель | С прогревом | С #80 |
|---|---|---|
| status | совпало | совпало |
| targets | совпало | совпало |
| pairs | совпало | совпало |
| issues | совпало | совпало |
| pairsSha256 | совпало | совпало |
| issuesSha256 | совпало | совпало |

Отпечатки #80 · правила — расхождение, настройки — совпали. Происхождение снимка УТ — не подтверждено.

## Условия

2026-12-18T06:03:55.542Z · ut74 · SHA `b1606b2ef0dc520a6b0238a16f96ae3d02490e7b`

Стенд `e81bd10ea9fa4b2857f946bc84ca51aae68316d4d706234e8ae26081a04ffc6e`

Правила `0f403c292660bb43228abff040e8eafd282fd1c96e96c67f953c64296fef0b59`

Настройки `08931ecb54e01f74dfa08c0bdd197e4c82046c94fb304b9798fb3b180d2b6257`

| Параметр | Значение |
|---|---|
| workers | 8 |
| window | 12 |
| batch | 16 |
| cache | 10000 |
| rules | 18 |
| sources | 3 |
| checkMode | all |
| scanOnSave | false |
| platform | win32 |
| release | 10.0.19042 |
| cpu | Intel(R) Core(TM) i5-10500 CPU @ 3.10GHz |
| threads | 12 |
| ram | 34189455360 |
| java | openjdk 25.0.5 2026-10-20 LTS |
| sparrow | md-sparrow 0.8.0 |
| node | v26.13.1 |
| esbuild | 0.28.2 |
| hostNode | v24.22.3 |
| vscode | 1.150.0 |

Локальный рецепт `issue80-8w12`.

Отпечаток диагностической сборки `e9486bd2e3d58b85fb9979224c08ceafefd110f900b28121684694f5e1a6212e`.

## Доставка, окно и завершение

Маршрут #80 подтверждён. Прямой обмен данными: Worker↔Host, результат: Worker→Host. Назначения через диспетчер: 12276, прямые назначения: 0, порции BSL: 541, ответы на промежуточном порту: 0.

Сопоставлено физических пересылок · запросы 55266, ответы с порта Host 55266, результаты 12276. Полных пар запрос–ответ — 55266.

Наблюдавшиеся лимиты допуска — 12, зарегистрированных перед стартом горячего прохода — 8, пик зарегистрированных доступных диспетчеру Worker — 8, пик занятых мест — 12.

| Событие от начала прохода | мс |
|---|---|
| inventoryDone | 44762.335 |
| producerEnd | 44762.384 |
| resultSent | 44872.442 |
| resultCallback | 44872.652 |
| acceptEnd | 44882.205 |
| release | 44882.296 |
| workerFree | 44872.548 |
| drainAccepted | 44882.447 |
| producerDrained | 44882.467 |
| routesSettled | 45085.815 |
| scanReturned | 45399.015 |
| releaseObserved | 44882.296 |

release учитывает выпуски до возврата scanProject. releaseObserved включает наблюдённые поздние выпуски. После возврата зафиксировано 0 выпусков, без отметки выпуска осталось 0 допущенных операций.

### Совместные состояния

Строки разбивают шкалу на непересекающиеся участки. Активность отмечает границы исполнения в Worker. Свободный Worker доступен диспетчеру для нового назначения. Между окончанием вычисления и освобождением Worker может оставаться назначенным. Полное окно допуска не мешает назначать уже готовые задания. Входящие описания входят в занятые места только после допуска.

| Активных | Свободных | Мест занято | Полное окно | Готовая работа | Входящий запас | мс |
|---|---|---|---|---|---|---|
| 0 | 4 | 12 | true | false | false | 0.024 |
| 0 | 5 | 12 | true | false | false | 0.786 |
| 0 | 5 | 12 | true | false | true | 0.125 |
| 0 | 5 | 12 | true | true | false | 0.003 |
| 0 | 6 | 10 | false | false | true | 0.002 |
| 0 | 6 | 11 | false | false | true | 0.003 |
| 0 | 6 | 12 | true | false | false | 4.598 |
| 0 | 6 | 12 | true | false | true | 1.332 |
| 0 | 6 | 12 | true | true | false | 0.017 |
| 0 | 6 | 12 | true | true | true | 0.002 |
| 0 | 6 | 2 | false | false | false | 0.008 |
| 0 | 6 | 2 | false | false | true | 0.016 |
| 0 | 6 | 3 | false | false | true | 0.008 |
| 0 | 6 | 4 | false | false | true | 0.002 |
| 0 | 6 | 5 | false | false | true | 0.002 |
| 0 | 6 | 6 | false | false | true | 0.001 |
| 0 | 6 | 7 | false | false | true | 0.001 |
| 0 | 6 | 8 | false | false | true | 0.002 |
| 0 | 6 | 9 | false | false | true | 0.001 |
| 0 | 7 | 1 | false | false | false | 3.225 |
| 0 | 7 | 1 | false | false | true | 0.027 |
| 0 | 7 | 10 | false | false | false | 0.021 |
| 0 | 7 | 10 | false | false | true | 0.003 |
| 0 | 7 | 11 | false | false | true | 0.006 |
| 0 | 7 | 12 | true | false | false | 25.103 |
| 0 | 7 | 12 | true | false | true | 12.729 |
| 0 | 7 | 12 | true | true | false | 0.078 |
| 0 | 7 | 12 | true | true | true | 0.039 |
| 0 | 7 | 2 | false | false | false | 1.323 |
| 0 | 7 | 2 | false | false | true | 0.012 |
| 0 | 7 | 3 | false | false | false | 0.234 |
| 0 | 7 | 3 | false | false | true | 0.004 |
| 0 | 7 | 4 | false | false | true | 0.003 |
| 0 | 7 | 5 | false | false | true | 0.004 |
| 0 | 7 | 6 | false | false | true | 0.003 |
| 0 | 7 | 7 | false | false | false | 0.077 |
| 0 | 7 | 7 | false | false | true | 0.003 |
| 0 | 7 | 8 | false | false | false | 0.039 |
| 0 | 7 | 8 | false | false | true | 0.003 |
| 0 | 7 | 9 | false | false | false | 0.217 |
| 0 | 7 | 9 | false | false | true | 0.003 |
| 0 | 8 | 0 | false | false | false | 644.277 |
| 0 | 8 | 0 | false | false | true | 0.593 |
| 0 | 8 | 1 | false | false | false | 413.934 |
| 0 | 8 | 1 | false | false | true | 0.274 |
| 0 | 8 | 10 | false | false | true | 0.042 |
| 0 | 8 | 11 | false | false | true | 1.648 |
| 0 | 8 | 12 | true | false | false | 657.644 |
| 0 | 8 | 12 | true | false | true | 656.709 |
| 0 | 8 | 12 | true | true | false | 0.592 |
| 0 | 8 | 12 | true | true | true | 0.392 |
| 0 | 8 | 2 | false | false | false | 10.444 |
| 0 | 8 | 2 | false | false | true | 0.091 |
| 0 | 8 | 3 | false | false | false | 3.334 |
| 0 | 8 | 3 | false | false | true | 0.047 |
| 0 | 8 | 4 | false | false | true | 0.043 |
| 0 | 8 | 5 | false | false | true | 0.061 |
| 0 | 8 | 6 | false | false | true | 0.045 |
| 0 | 8 | 7 | false | false | false | 0.231 |
| 0 | 8 | 7 | false | false | true | 0.044 |
| 0 | 8 | 7 | false | true | false | 0.004 |
| 0 | 8 | 8 | false | false | true | 0.041 |
| 0 | 8 | 9 | false | false | false | 0.109 |
| 0 | 8 | 9 | false | false | true | 0.054 |
| 0 | 8 | 9 | false | true | false | 0.006 |
| 1 | 3 | 12 | true | false | false | 0.069 |
| 1 | 3 | 12 | true | false | true | 0.462 |
| 1 | 4 | 12 | true | false | false | 0.277 |
| 1 | 4 | 12 | true | false | true | 1.389 |
| 1 | 4 | 12 | true | true | false | 0.004 |
| 1 | 4 | 12 | true | true | true | 0.007 |
| 1 | 5 | 12 | true | false | false | 2.205 |
| 1 | 5 | 12 | true | false | true | 5.091 |
| 1 | 5 | 12 | true | true | false | 0.001 |
| 1 | 5 | 12 | true | true | true | 0.019 |
| 1 | 5 | 3 | false | false | false | 0.121 |
| 1 | 5 | 4 | false | false | false | 0.199 |
| 1 | 5 | 8 | false | false | false | 0.044 |
| 1 | 6 | 10 | false | false | false | 0.202 |
| 1 | 6 | 10 | false | false | true | 0.001 |
| 1 | 6 | 11 | false | false | false | 0.286 |
| 1 | 6 | 11 | false | false | true | 0.008 |
| 1 | 6 | 12 | true | false | false | 21.976 |
| 1 | 6 | 12 | true | false | true | 43.825 |
| 1 | 6 | 12 | true | true | false | 0.071 |
| 1 | 6 | 12 | true | true | true | 0.125 |
| 1 | 6 | 2 | false | false | false | 19.249 |
| 1 | 6 | 2 | false | false | true | 0.015 |
| 1 | 6 | 3 | false | false | false | 2.215 |
| 1 | 6 | 3 | false | false | true | 0.007 |
| 1 | 6 | 4 | false | false | false | 0.720 |
| 1 | 6 | 4 | false | false | true | 0.002 |
| 1 | 6 | 5 | false | false | false | 0.202 |
| 1 | 6 | 5 | false | false | true | 0.001 |
| 1 | 6 | 6 | false | false | false | 0.115 |
| 1 | 6 | 6 | false | false | true | 0.001 |
| 1 | 6 | 7 | false | false | false | 0.212 |
| 1 | 6 | 7 | false | false | true | 0.001 |
| 1 | 6 | 8 | false | false | false | 0.127 |
| 1 | 6 | 8 | false | false | true | 0.003 |
| 1 | 6 | 9 | false | false | false | 0.290 |
| 1 | 6 | 9 | false | false | true | 0.001 |
| 1 | 7 | 1 | false | false | false | 482.203 |
| 1 | 7 | 1 | false | false | true | 0.934 |
| 1 | 7 | 10 | false | false | false | 5.260 |
| 1 | 7 | 10 | false | false | true | 0.068 |
| 1 | 7 | 11 | false | false | false | 1.093 |
| 1 | 7 | 11 | false | false | true | 0.468 |
| 1 | 7 | 12 | true | false | false | 123.195 |
| 1 | 7 | 12 | true | false | true | 374.373 |
| 1 | 7 | 12 | true | true | false | 0.500 |
| 1 | 7 | 12 | true | true | true | 1.167 |
| 1 | 7 | 2 | false | false | false | 135.305 |
| 1 | 7 | 2 | false | false | true | 0.352 |
| 1 | 7 | 3 | false | false | false | 14.358 |
| 1 | 7 | 3 | false | false | true | 0.103 |
| 1 | 7 | 3 | false | true | false | 0.003 |
| 1 | 7 | 4 | false | false | false | 8.277 |
| 1 | 7 | 4 | false | false | true | 0.081 |
| 1 | 7 | 5 | false | false | false | 1.906 |
| 1 | 7 | 5 | false | false | true | 0.098 |
| 1 | 7 | 6 | false | false | false | 1.706 |
| 1 | 7 | 6 | false | false | true | 0.091 |
| 1 | 7 | 6 | false | true | false | 0.003 |
| 1 | 7 | 7 | false | false | false | 1.668 |
| 1 | 7 | 7 | false | false | true | 0.084 |
| 1 | 7 | 7 | false | true | false | 0.008 |
| 1 | 7 | 8 | false | false | false | 2.560 |
| 1 | 7 | 8 | false | false | true | 0.074 |
| 1 | 7 | 8 | false | true | false | 0.007 |
| 1 | 7 | 9 | false | false | false | 2.339 |
| 1 | 7 | 9 | false | false | true | 0.096 |
| 1 | 7 | 9 | false | true | false | 0.014 |
| 2 | 1 | 12 | true | false | true | 0.047 |
| 2 | 2 | 12 | true | false | false | 0.038 |
| 2 | 2 | 12 | true | false | true | 0.131 |
| 2 | 3 | 12 | true | false | false | 0.196 |
| 2 | 3 | 12 | true | false | true | 1.593 |
| 2 | 3 | 12 | true | true | false | 0.001 |
| 2 | 3 | 12 | true | true | true | 0.006 |
| 2 | 4 | 11 | false | false | false | 0.021 |
| 2 | 4 | 11 | false | false | true | 0.003 |
| 2 | 4 | 12 | true | false | false | 0.838 |
| 2 | 4 | 12 | true | false | true | 7.457 |
| 2 | 4 | 12 | true | true | false | 0.005 |
| 2 | 4 | 12 | true | true | true | 0.030 |
| 2 | 4 | 4 | false | false | false | 0.311 |
| 2 | 4 | 5 | false | false | false | 0.046 |
| 2 | 4 | 8 | false | false | false | 0.061 |
| 2 | 4 | 9 | false | false | false | 0.121 |
| 2 | 5 | 10 | false | false | false | 0.857 |
| 2 | 5 | 11 | false | false | false | 0.360 |
| 2 | 5 | 11 | false | false | true | 0.025 |
| 2 | 5 | 12 | true | false | false | 9.390 |
| 2 | 5 | 12 | true | false | true | 71.205 |
| 2 | 5 | 12 | true | true | false | 0.008 |
| 2 | 5 | 12 | true | true | true | 0.185 |
| 2 | 5 | 3 | false | false | false | 14.000 |
| 2 | 5 | 4 | false | false | false | 4.442 |
| 2 | 5 | 5 | false | false | false | 2.085 |
| 2 | 5 | 6 | false | false | false | 0.724 |
| 2 | 5 | 7 | false | false | false | 0.712 |
| 2 | 5 | 8 | false | false | false | 0.799 |
| 2 | 5 | 8 | false | true | false | 0.008 |
| 2 | 5 | 9 | false | false | false | 0.679 |
| 2 | 5 | 9 | false | true | false | 0.011 |
| 2 | 6 | 10 | false | false | false | 5.598 |
| 2 | 6 | 10 | false | false | true | 0.080 |
| 2 | 6 | 10 | false | true | false | 0.029 |
| 2 | 6 | 11 | false | false | false | 6.866 |
| 2 | 6 | 11 | false | false | true | 1.512 |
| 2 | 6 | 11 | false | true | false | 0.011 |
| 2 | 6 | 12 | true | false | false | 74.951 |
| 2 | 6 | 12 | true | false | true | 1285.511 |
| 2 | 6 | 12 | true | true | false | 0.211 |
| 2 | 6 | 12 | true | true | true | 1.900 |
| 2 | 6 | 2 | false | false | false | 572.271 |
| 2 | 6 | 2 | false | false | true | 0.992 |
| 2 | 6 | 3 | false | false | false | 149.415 |
| 2 | 6 | 3 | false | false | true | 0.380 |
| 2 | 6 | 4 | false | false | false | 47.063 |
| 2 | 6 | 4 | false | false | true | 0.125 |
| 2 | 6 | 4 | false | true | false | 0.004 |
| 2 | 6 | 5 | false | false | false | 16.231 |
| 2 | 6 | 5 | false | false | true | 0.085 |
| 2 | 6 | 6 | false | false | false | 11.584 |
| 2 | 6 | 6 | false | false | true | 0.082 |
| 2 | 6 | 6 | false | true | false | 0.007 |
| 2 | 6 | 7 | false | false | false | 5.776 |
| 2 | 6 | 7 | false | false | true | 0.081 |
| 2 | 6 | 7 | false | true | false | 0.018 |
| 2 | 6 | 8 | false | false | false | 7.559 |
| 2 | 6 | 8 | false | false | true | 0.126 |
| 2 | 6 | 8 | false | true | false | 0.023 |
| 2 | 6 | 9 | false | false | false | 4.092 |
| 2 | 6 | 9 | false | false | true | 0.078 |
| 2 | 6 | 9 | false | true | false | 0.013 |
| 3 | 0 | 12 | true | false | true | 0.003 |
| 3 | 1 | 12 | true | false | false | 0.072 |
| 3 | 1 | 12 | true | false | true | 0.986 |
| 3 | 2 | 12 | true | false | false | 0.037 |
| 3 | 2 | 12 | true | false | true | 0.619 |
| 3 | 2 | 12 | true | true | false | 0.004 |
| 3 | 2 | 12 | true | true | true | 0.010 |
| 3 | 2 | 7 | false | false | false | 0.063 |
| 3 | 3 | 10 | false | false | false | 0.127 |
| 3 | 3 | 11 | false | false | false | 0.127 |
| 3 | 3 | 11 | false | false | true | 0.000 |
| 3 | 3 | 12 | true | false | false | 0.502 |
| 3 | 3 | 12 | true | false | true | 6.816 |
| 3 | 3 | 12 | true | true | true | 0.014 |
| 3 | 3 | 5 | false | false | false | 1.040 |
| 3 | 3 | 6 | false | false | false | 0.088 |
| 3 | 3 | 7 | false | false | false | 0.127 |
| 3 | 3 | 8 | false | false | false | 0.159 |
| 3 | 3 | 9 | false | false | false | 0.171 |
| 3 | 4 | 10 | false | false | false | 1.312 |
| 3 | 4 | 10 | false | true | false | 0.004 |
| 3 | 4 | 11 | false | false | false | 1.754 |
| 3 | 4 | 11 | false | false | true | 0.027 |
| 3 | 4 | 11 | false | true | false | 0.007 |
| 3 | 4 | 12 | true | false | false | 5.880 |
| 3 | 4 | 12 | true | false | true | 84.781 |
| 3 | 4 | 12 | true | true | false | 0.012 |
| 3 | 4 | 12 | true | true | true | 0.172 |
| 3 | 4 | 4 | false | false | false | 33.099 |
| 3 | 4 | 5 | false | false | false | 11.586 |
| 3 | 4 | 6 | false | false | false | 1.312 |
| 3 | 4 | 6 | false | true | false | 0.004 |
| 3 | 4 | 7 | false | false | false | 1.698 |
| 3 | 4 | 8 | false | false | false | 2.005 |
| 3 | 4 | 8 | false | true | false | 0.002 |
| 3 | 4 | 9 | false | false | false | 1.095 |
| 3 | 4 | 9 | false | true | false | 0.004 |
| 3 | 5 | 10 | false | false | false | 21.207 |
| 3 | 5 | 10 | false | false | true | 0.050 |
| 3 | 5 | 10 | false | true | false | 0.018 |
| 3 | 5 | 11 | false | false | false | 3.937 |
| 3 | 5 | 11 | false | false | true | 1.157 |
| 3 | 5 | 11 | false | true | false | 0.037 |
| 3 | 5 | 12 | true | false | false | 55.667 |
| 3 | 5 | 12 | true | false | true | 946.390 |
| 3 | 5 | 12 | true | true | false | 0.156 |
| 3 | 5 | 12 | true | true | true | 2.039 |
| 3 | 5 | 3 | false | false | false | 517.291 |
| 3 | 5 | 3 | false | false | true | 0.616 |
| 3 | 5 | 4 | false | false | false | 181.896 |
| 3 | 5 | 4 | false | false | true | 0.216 |
| 3 | 5 | 5 | false | false | false | 48.748 |
| 3 | 5 | 5 | false | false | true | 0.076 |
| 3 | 5 | 6 | false | false | false | 21.138 |
| 3 | 5 | 6 | false | false | true | 0.056 |
| 3 | 5 | 6 | false | true | false | 0.002 |
| 3 | 5 | 7 | false | false | false | 14.847 |
| 3 | 5 | 7 | false | false | true | 0.049 |
| 3 | 5 | 7 | false | true | false | 0.007 |
| 3 | 5 | 8 | false | false | false | 19.483 |
| 3 | 5 | 8 | false | false | true | 0.047 |
| 3 | 5 | 8 | false | true | false | 0.028 |
| 3 | 5 | 9 | false | false | false | 5.513 |
| 3 | 5 | 9 | false | false | true | 0.076 |
| 3 | 5 | 9 | false | true | false | 0.020 |
| 4 | 0 | 11 | false | true | true | 0.003 |
| 4 | 0 | 12 | true | false | true | 0.063 |
| 4 | 0 | 12 | true | true | true | 0.460 |
| 4 | 1 | 12 | true | false | false | 0.052 |
| 4 | 1 | 12 | true | false | true | 0.423 |
| 4 | 1 | 12 | true | true | true | 0.023 |
| 4 | 2 | 10 | false | false | false | 0.075 |
| 4 | 2 | 11 | false | false | false | 0.165 |
| 4 | 2 | 11 | false | false | true | 0.000 |
| 4 | 2 | 12 | true | false | false | 0.618 |
| 4 | 2 | 12 | true | false | true | 7.294 |
| 4 | 2 | 12 | true | true | false | 0.003 |
| 4 | 2 | 12 | true | true | true | 0.016 |
| 4 | 2 | 6 | false | false | false | 0.119 |
| 4 | 2 | 7 | false | false | false | 0.306 |
| 4 | 2 | 8 | false | false | false | 0.043 |
| 4 | 2 | 9 | false | false | false | 0.107 |
| 4 | 3 | 10 | false | false | false | 2.418 |
| 4 | 3 | 11 | false | false | false | 2.202 |
| 4 | 3 | 11 | false | false | true | 0.062 |
| 4 | 3 | 11 | false | true | false | 0.011 |
| 4 | 3 | 12 | true | false | false | 6.705 |
| 4 | 3 | 12 | true | false | true | 102.493 |
| 4 | 3 | 12 | true | true | false | 0.015 |
| 4 | 3 | 12 | true | true | true | 0.230 |
| 4 | 3 | 5 | false | false | false | 22.556 |
| 4 | 3 | 6 | false | false | false | 4.213 |
| 4 | 3 | 7 | false | false | false | 3.604 |
| 4 | 3 | 8 | false | false | false | 2.274 |
| 4 | 3 | 8 | false | true | false | 0.008 |
| 4 | 3 | 9 | false | false | false | 2.403 |
| 4 | 3 | 9 | false | true | false | 0.005 |
| 4 | 4 | 10 | false | false | false | 8.950 |
| 4 | 4 | 10 | false | false | true | 0.039 |
| 4 | 4 | 10 | false | true | false | 0.049 |
| 4 | 4 | 11 | false | false | false | 9.155 |
| 4 | 4 | 11 | false | false | true | 0.815 |
| 4 | 4 | 11 | false | true | false | 0.042 |
| 4 | 4 | 12 | true | false | false | 24.086 |
| 4 | 4 | 12 | true | false | true | 661.764 |
| 4 | 4 | 12 | true | true | false | 0.141 |
| 4 | 4 | 12 | true | true | true | 2.741 |
| 4 | 4 | 4 | false | false | false | 465.016 |
| 4 | 4 | 4 | false | false | true | 0.476 |
| 4 | 4 | 5 | false | false | false | 141.261 |
| 4 | 4 | 5 | false | false | true | 0.170 |
| 4 | 4 | 5 | false | true | false | 0.006 |
| 4 | 4 | 6 | false | false | false | 38.071 |
| 4 | 4 | 6 | false | false | true | 0.060 |
| 4 | 4 | 7 | false | false | false | 20.734 |
| 4 | 4 | 7 | false | false | true | 0.044 |
| 4 | 4 | 7 | false | true | false | 0.031 |
| 4 | 4 | 8 | false | false | false | 13.696 |
| 4 | 4 | 8 | false | false | true | 0.039 |
| 4 | 4 | 8 | false | true | false | 0.024 |
| 4 | 4 | 9 | false | false | false | 14.256 |
| 4 | 4 | 9 | false | false | true | 0.039 |
| 4 | 4 | 9 | false | true | false | 0.051 |
| 5 | 0 | 12 | true | false | true | 1.103 |
| 5 | 0 | 12 | true | true | false | 0.038 |
| 5 | 0 | 12 | true | true | true | 1.765 |
| 5 | 1 | 11 | false | false | false | 0.132 |
| 5 | 1 | 11 | false | false | true | 0.004 |
| 5 | 1 | 12 | true | false | false | 0.158 |
| 5 | 1 | 12 | true | false | true | 11.100 |
| 5 | 1 | 12 | true | true | true | 0.087 |
| 5 | 1 | 7 | false | false | false | 0.527 |
| 5 | 1 | 8 | false | false | false | 0.172 |
| 5 | 1 | 9 | false | false | false | 0.177 |
| 5 | 2 | 10 | false | false | false | 2.768 |
| 5 | 2 | 11 | false | false | false | 2.316 |
| 5 | 2 | 11 | false | false | true | 0.065 |
| 5 | 2 | 11 | false | true | false | 0.005 |
| 5 | 2 | 12 | true | false | false | 5.628 |
| 5 | 2 | 12 | true | false | true | 135.812 |
| 5 | 2 | 12 | true | true | false | 0.003 |
| 5 | 2 | 12 | true | true | true | 0.328 |
| 5 | 2 | 6 | false | false | false | 17.741 |
| 5 | 2 | 7 | false | false | false | 6.736 |
| 5 | 2 | 8 | false | false | false | 2.876 |
| 5 | 2 | 8 | false | true | false | 0.005 |
| 5 | 2 | 9 | false | false | false | 6.490 |
| 5 | 3 | 10 | false | false | false | 17.717 |
| 5 | 3 | 10 | false | false | true | 0.013 |
| 5 | 3 | 10 | false | true | false | 0.055 |
| 5 | 3 | 11 | false | false | false | 11.384 |
| 5 | 3 | 11 | false | false | true | 1.171 |
| 5 | 3 | 11 | false | true | false | 0.059 |
| 5 | 3 | 12 | true | false | false | 26.338 |
| 5 | 3 | 12 | true | false | true | 1053.403 |
| 5 | 3 | 12 | true | true | false | 0.170 |
| 5 | 3 | 12 | true | true | true | 3.395 |
| 5 | 3 | 5 | false | false | false | 450.415 |
| 5 | 3 | 5 | false | false | true | 0.161 |
| 5 | 3 | 6 | false | false | false | 158.431 |
| 5 | 3 | 6 | false | false | true | 0.059 |
| 5 | 3 | 7 | false | false | false | 56.503 |
| 5 | 3 | 7 | false | false | true | 0.020 |
| 5 | 3 | 7 | false | true | false | 0.009 |
| 5 | 3 | 8 | false | false | false | 29.034 |
| 5 | 3 | 8 | false | false | true | 0.015 |
| 5 | 3 | 8 | false | true | false | 0.027 |
| 5 | 3 | 9 | false | false | false | 30.579 |
| 5 | 3 | 9 | false | false | true | 0.014 |
| 5 | 3 | 9 | false | true | false | 0.063 |
| 6 | 0 | 10 | false | false | false | 0.343 |
| 6 | 0 | 10 | false | true | false | 0.465 |
| 6 | 0 | 11 | false | false | false | 0.760 |
| 6 | 0 | 11 | false | false | true | 0.007 |
| 6 | 0 | 11 | false | true | false | 1.168 |
| 6 | 0 | 11 | false | true | true | 0.036 |
| 6 | 0 | 12 | true | false | false | 0.390 |
| 6 | 0 | 12 | true | false | true | 23.783 |
| 6 | 0 | 12 | true | true | false | 2.541 |
| 6 | 0 | 12 | true | true | true | 58.979 |
| 6 | 0 | 8 | false | false | false | 0.336 |
| 6 | 0 | 9 | false | false | false | 0.540 |
| 6 | 0 | 9 | false | true | false | 0.246 |
| 6 | 1 | 10 | false | false | false | 4.286 |
| 6 | 1 | 10 | false | false | true | 0.003 |
| 6 | 1 | 10 | false | true | false | 0.031 |
| 6 | 1 | 11 | false | false | false | 4.961 |
| 6 | 1 | 11 | false | false | true | 0.143 |
| 6 | 1 | 11 | false | true | false | 0.076 |
| 6 | 1 | 12 | true | false | false | 5.807 |
| 6 | 1 | 12 | true | false | true | 185.597 |
| 6 | 1 | 12 | true | true | false | 0.087 |
| 6 | 1 | 12 | true | true | true | 2.755 |
| 6 | 1 | 7 | false | false | false | 10.715 |
| 6 | 1 | 7 | false | false | true | 0.032 |
| 6 | 1 | 8 | false | false | false | 7.377 |
| 6 | 1 | 8 | false | false | true | 0.009 |
| 6 | 1 | 8 | false | true | false | 0.004 |
| 6 | 1 | 9 | false | false | false | 6.144 |
| 6 | 1 | 9 | false | false | true | 0.004 |
| 6 | 1 | 9 | false | true | false | 0.024 |
| 6 | 2 | 10 | false | false | false | 21.681 |
| 6 | 2 | 10 | false | false | true | 0.006 |
| 6 | 2 | 10 | false | true | false | 0.068 |
| 6 | 2 | 11 | false | false | false | 15.222 |
| 6 | 2 | 11 | false | false | true | 1.880 |
| 6 | 2 | 11 | false | true | false | 0.104 |
| 6 | 2 | 12 | true | false | false | 23.557 |
| 6 | 2 | 12 | true | false | true | 1305.205 |
| 6 | 2 | 12 | true | true | false | 0.155 |
| 6 | 2 | 12 | true | true | true | 4.550 |
| 6 | 2 | 6 | false | false | false | 305.681 |
| 6 | 2 | 6 | false | false | true | 0.074 |
| 6 | 2 | 7 | false | false | false | 104.999 |
| 6 | 2 | 7 | false | false | true | 0.031 |
| 6 | 2 | 7 | false | true | false | 0.004 |
| 6 | 2 | 8 | false | false | false | 48.368 |
| 6 | 2 | 8 | false | false | true | 0.009 |
| 6 | 2 | 8 | false | true | false | 0.026 |
| 6 | 2 | 9 | false | false | false | 41.100 |
| 6 | 2 | 9 | false | false | true | 0.007 |
| 6 | 2 | 9 | false | true | false | 0.049 |
| 7 | 0 | 10 | false | false | false | 6.242 |
| 7 | 0 | 10 | false | true | false | 12.462 |
| 7 | 0 | 10 | false | true | true | 0.009 |
| 7 | 0 | 11 | false | false | false | 8.317 |
| 7 | 0 | 11 | false | false | true | 0.255 |
| 7 | 0 | 11 | false | true | false | 25.015 |
| 7 | 0 | 11 | false | true | true | 0.978 |
| 7 | 0 | 12 | true | false | false | 8.193 |
| 7 | 0 | 12 | true | false | true | 309.925 |
| 7 | 0 | 12 | true | true | false | 24.500 |
| 7 | 0 | 12 | true | true | true | 1489.970 |
| 7 | 0 | 8 | false | false | false | 5.679 |
| 7 | 0 | 9 | false | false | false | 9.536 |
| 7 | 0 | 9 | false | true | false | 7.384 |
| 7 | 0 | 9 | false | true | true | 0.028 |
| 7 | 1 | 10 | false | false | false | 36.004 |
| 7 | 1 | 10 | false | false | true | 0.008 |
| 7 | 1 | 10 | false | true | false | 0.473 |
| 7 | 1 | 11 | false | false | false | 35.380 |
| 7 | 1 | 11 | false | false | true | 2.274 |
| 7 | 1 | 11 | false | true | false | 0.687 |
| 7 | 1 | 12 | true | false | false | 28.365 |
| 7 | 1 | 12 | true | false | true | 1840.339 |
| 7 | 1 | 12 | true | true | false | 0.828 |
| 7 | 1 | 12 | true | true | true | 37.733 |
| 7 | 1 | 7 | false | false | false | 146.787 |
| 7 | 1 | 7 | false | false | true | 0.087 |
| 7 | 1 | 8 | false | false | false | 83.676 |
| 7 | 1 | 8 | false | false | true | 0.031 |
| 7 | 1 | 8 | false | true | false | 0.017 |
| 7 | 1 | 9 | false | false | false | 67.476 |
| 7 | 1 | 9 | false | false | true | 0.010 |
| 7 | 1 | 9 | false | true | false | 0.373 |
| 8 | 0 | 10 | false | false | false | 43.979 |
| 8 | 0 | 10 | false | false | true | 0.006 |
| 8 | 0 | 10 | false | true | false | 137.034 |
| 8 | 0 | 10 | false | true | true | 0.010 |
| 8 | 0 | 11 | false | false | false | 35.937 |
| 8 | 0 | 11 | false | false | true | 2.114 |
| 8 | 0 | 11 | false | true | false | 237.813 |
| 8 | 0 | 11 | false | true | true | 9.942 |
| 8 | 0 | 12 | true | false | false | 25.190 |
| 8 | 0 | 12 | true | false | true | 1944.410 |
| 8 | 0 | 12 | true | true | false | 356.623 |
| 8 | 0 | 12 | true | true | true | 24343.607 |
| 8 | 0 | 8 | false | false | false | 133.320 |
| 8 | 0 | 8 | false | false | true | 0.044 |
| 8 | 0 | 9 | false | false | false | 67.422 |
| 8 | 0 | 9 | false | false | true | 0.016 |
| 8 | 0 | 9 | false | true | false | 82.017 |
| 8 | 0 | 9 | false | true | true | 0.025 |

Открытый шаг обнаружения при свободном месте окна — 6189.175 мс, из них без входящего запаса и готовой работы — 5650.272 мс. Шаг включает ожидание и возобновление. Чтение и декодирование содержимого приведены в bsl.read, bsl.decode и bsl.decodeHost.

### Границы стадий, мс

post — наблюдаемая длительность вызова postMessage. Датчик охватывает всю синхронную работу вызова. delivery — от его возврата до callback. Она включает нативную доставку, десериализацию и планирование. Если callback опередил возврат, delivery равна нулю, а callbackBeforeReturn хранит перекрытие. Длительности отправки и перекрытия складывать нельзя.

sourceCall заканчивается возвратом Promise или значения либо выбросом. awaitOutcome заканчивается в существующем продолжении и охватывает ожидание и возобновление. callbackToSettle заканчивается передачей ответа ожидающему Promise. По этой метке нельзя установить момент возобновления логики правила. Пакетные строки считают сообщения целиком.

tailOverlap охватывает пересечение интервалов от p95 включительно с индикатором задержки Host и GC. Каждый момент учитывается один раз в пределах столбца. Совпадение во времени не устанавливает причину.

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| discovery.batchDelivery | 541 | 0 | 0.079 | 0.115 | 0.163 | 1.186 | 44.138 | 44.138 | 0.000 | 0.000 |
| discovery.nextCall | 542 | 0 | 0.003 | 0.032 | 0.057 | 19.760 | 25.339 | 25.339 | 2.352 | 0.000 |
| discovery.nextWait | 542 | 0 | 46.638 | 223.794 | 407.681 | 3753.791 | 44705.637 | 44705.637 | 3434.570 | 457.529 |
| dispatcher.assignment.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.582 | 0.582 | 0.582 | 0.000 | 0.000 |
| dispatcher.assignment.delivery | 12276 | 0 | 0.055 | 0.119 | 0.371 | 6.630 | 976.908 | 962.960 | 13.112 | 3.912 |
| dispatcher.assignment.post | 12276 | 0 | 0.032 | 0.058 | 0.116 | 0.795 | 435.932 | 435.932 | 1.701 | 0.908 |
| dispatcher.assignment.sendToCallback | 12276 | 0 | 0.088 | 0.176 | 0.494 | 6.670 | 1412.258 | 1385.961 | 14.212 | 4.089 |
| host.gc | 497 | 0 | 2.663 | 4.976 | 7.767 | 39.908 | 1461.859 | 1461.859 | 52.314 | 199.010 |
| host.timerDelay | 1056 | 0 | 0.163 | 6.404 | 64.945 | 430.866 | 4223.072 | 4223.072 | 3380.347 | 161.073 |
| operation.accept | 18891 | missingBoundary 1 | 0.304 | 0.848 | 2.230 | 50.475 | 7963.432 | 7963.432 | 329.260 | 88.696 |
| operation.acceptToRelease | 18891 | missingBoundary 1 | 0.034 | 0.079 | 0.105 | 4.050 | 787.946 | 783.324 | 18.864 | 8.070 |
| operation.admission | 18892 | 0 | 4.750 | 2977.451 | 4434.911 | 4623.775 | 8911085.089 | 37069.902 | 1273.382 | 420.431 |
| operation.admitToPreparation | 18891 | missingBoundary 1 | 1.270 | 4.983 | 9.790 | 84.902 | 33541.465 | 15753.638 | 486.000 | 308.602 |
| operation.assignmentToExecution | 12276 | missingBoundary 6616 | 0.089 | 0.177 | 0.494 | 6.671 | 1422.630 | 1396.078 | 14.233 | 4.091 |
| operation.computeEndToWorkerFree | 12276 | missingBoundary 6616 | 0.068 | 0.442 | 1.487 | 19.272 | 1746.875 | 1687.062 | 22.359 | 30.628 |
| operation.execution | 12276 | missingBoundary 6616 | 2.121 | 108.200 | 324.110 | 5135.052 | 290105.698 | 42958.265 | 3037.157 | 1254.021 |
| operation.executionToAccept | 12276 | missingBoundary 6616 | 2.057 | 7.798 | 14.134 | 827.441 | 37875.872 | 20002.278 | 2030.082 | 325.842 |
| operation.preparation | 12276 | missingBoundary 6616 | 0.206 | 9.076 | 14.577 | 1405.445 | 36833.898 | 8807.854 | 2247.732 | 253.915 |
| operation.preparedToReady | 12276 | missingBoundary 6616 | 0.033 | 0.127 | 0.316 | 2.685 | 636.290 | 606.302 | 3.426 | 0.767 |
| operation.readyToAssignment | 12276 | missingBoundary 6616 | 0.008 | 32.640 | 66.243 | 2049.657 | 81397.366 | 26856.841 | 805.147 | 362.185 |
| operation.reservation | 18892 | 0 | 8.749 | 93.306 | 293.654 | 5171.136 | 493771.147 | 44754.145 | 4191.487 | 1329.888 |
| operation.reservationUnmeasured | 6616 | 0 | 0.111 | 0.181 | 0.228 | 2406.574 | 3206.551 | 3206.551 | 752.867 | 101.522 |
| result.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| result.delivery | 12276 | 0 | 1.851 | 7.201 | 13.122 | 827.384 | 34612.512 | 18370.674 | 2007.268 | 331.373 |
| result.post | 12276 | 0 | 0.028 | 0.384 | 1.368 | 19.218 | 1291.958 | 1262.928 | 21.166 | 26.286 |
| result.restore | 12276 | 0 | 0.011 | 0.045 | 0.119 | 1.350 | 206.899 | 206.899 | 4.755 | 0.000 |
| result.sendToCallback | 12276 | 0 | 1.931 | 7.448 | 13.361 | 827.393 | 35904.469 | 19149.608 | 2016.506 | 339.828 |
| source.awaitOutcome | 55266 | 0 | 0.141 | 1.036 | 10.267 | 2038.969 | 50392.304 | 23343.316 | 1436.544 | 537.336 |
| source.callbackToHandler | 55266 | 0 | 0.002 | 0.004 | 0.006 | 1.371 | 112.687 | 112.687 | 0.407 | 0.000 |
| source.callbackToSettle | 55266 | 0 | 0.003 | 0.006 | 0.009 | 0.320 | 200.447 | 200.290 | 0.791 | 0.244 |
| source.handlerToCall | 55266 | 0 | 0.004 | 0.009 | 0.012 | 1.010 | 267.530 | 267.530 | 1.056 | 0.000 |
| source.outcomeToSend | 55266 | 0 | 0.002 | 0.003 | 0.005 | 0.272 | 98.612 | 98.612 | 0.735 | 0.000 |
| source.request.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 0.053 | 0.053 | 0.053 | 0.000 | 0.000 |
| source.request.delivery | 55266 | 0 | 0.895 | 6.299 | 11.938 | 827.461 | 100311.535 | 33633.615 | 2365.341 | 776.704 |
| source.request.post | 55266 | 0 | 0.008 | 0.013 | 0.021 | 4.907 | 485.260 | 482.032 | 1.336 | 1.853 |
| source.request.sendToCallback | 55266 | 0 | 0.902 | 6.309 | 11.951 | 827.464 | 100796.742 | 33756.214 | 2365.437 | 776.992 |
| source.response.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 0.981 | 6.999 | 6.999 | 0.554 | 0.000 |
| source.response.delivery | 55266 | 0 | 0.032 | 0.314 | 0.803 | 16.255 | 5199.052 | 4935.406 | 105.590 | 15.328 |
| source.response.post | 55266 | 0 | 0.014 | 0.231 | 0.518 | 13.974 | 3749.849 | 3749.849 | 208.722 | 0.000 |
| source.response.sendToCallback | 55266 | 0 | 0.048 | 0.571 | 1.525 | 23.429 | 8941.902 | 8237.549 | 282.787 | 15.888 |
| source.sourceCall | 55266 | 0 | 0.026 | 0.072 | 0.120 | 5.066 | 1750.430 | 1750.430 | 14.686 | 0.000 |

#### Запросы по правилам и видам

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| source.bsp-predefined-values/scalar.readCommonModuleFlags.awaitOutcome | 265 | 0 | 4.252 | 19.831 | 31.320 | 60.918 | 1675.026 | 1353.517 | 42.507 | 45.748 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToHandler | 265 | 0 | 0.002 | 0.005 | 0.010 | 0.019 | 0.721 | 0.721 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToSettle | 265 | 0 | 0.005 | 0.008 | 0.011 | 0.025 | 1.501 | 1.501 | 0.000 | 0.009 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.handlerToCall | 265 | 0 | 0.003 | 0.005 | 0.007 | 0.019 | 0.869 | 0.869 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.outcomeToSend | 265 | 0 | 0.003 | 0.005 | 0.007 | 0.008 | 0.735 | 0.735 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.delivery | 265 | 0 | 1.158 | 12.429 | 28.942 | 44.768 | 773.426 | 655.000 | 120.613 | 13.420 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.post | 265 | 0 | 0.009 | 0.017 | 0.031 | 0.053 | 2.691 | 2.688 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.sendToCallback | 265 | 0 | 1.169 | 12.444 | 28.958 | 44.780 | 776.118 | 657.355 | 120.627 | 13.436 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 0.025 | 0.025 | 0.025 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.delivery | 265 | 0 | 0.025 | 0.485 | 5.311 | 6.904 | 35.969 | 35.649 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.post | 265 | 0 | 0.009 | 0.015 | 0.024 | 0.071 | 2.710 | 2.710 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.sendToCallback | 265 | 0 | 0.035 | 0.494 | 5.329 | 6.912 | 38.654 | 38.298 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.sourceCall | 265 | 0 | 0.106 | 0.156 | 0.187 | 0.214 | 28.538 | 28.538 | 0.162 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.awaitOutcome | 93 | 0 | 4.074 | 16.864 | 34.924 | 34.924 | 568.608 | 546.261 | 11.115 | 12.492 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToHandler | 93 | 0 | 0.002 | 0.004 | 0.006 | 0.006 | 0.228 | 0.228 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToSettle | 93 | 0 | 0.005 | 0.008 | 0.009 | 0.009 | 0.518 | 0.518 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.handlerToCall | 93 | 0 | 0.003 | 0.005 | 0.020 | 0.020 | 0.305 | 0.305 | 0.005 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.outcomeToSend | 93 | 0 | 0.003 | 0.005 | 0.028 | 0.028 | 0.287 | 0.287 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.delivery | 93 | 0 | 1.259 | 6.909 | 51.709 | 51.709 | 243.979 | 242.738 | 45.073 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.post | 93 | 0 | 0.010 | 0.016 | 0.038 | 0.038 | 1.020 | 1.020 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.sendToCallback | 93 | 0 | 1.270 | 6.914 | 51.718 | 51.718 | 244.999 | 243.749 | 45.073 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.delivery | 93 | 0 | 0.025 | 0.551 | 5.662 | 5.662 | 12.558 | 12.558 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.post | 93 | 0 | 0.010 | 0.019 | 0.069 | 0.069 | 1.020 | 1.020 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.sendToCallback | 93 | 0 | 0.035 | 0.558 | 5.698 | 5.698 | 13.578 | 13.578 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.sourceCall | 93 | 0 | 0.095 | 0.152 | 0.176 | 0.176 | 9.458 | 9.458 | 0.176 | 0.000 |
| source.common-module-type/scalar.readConfiguration.awaitOutcome | 1627 | 0 | 0.001 | 0.002 | 0.003 | 7.065 | 8.925 | 8.925 | 0.002 | 0.000 |
| source.common-module-type/scalar.readConfiguration.callbackToHandler | 1627 | 0 | 0.001 | 0.003 | 0.004 | 0.031 | 2.338 | 2.338 | 0.003 | 0.000 |
| source.common-module-type/scalar.readConfiguration.callbackToSettle | 1627 | 0 | 0.003 | 0.005 | 0.006 | 0.023 | 4.902 | 4.890 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.handlerToCall | 1627 | 0 | 0.002 | 0.003 | 0.004 | 0.069 | 2.944 | 2.944 | 0.006 | 0.000 |
| source.common-module-type/scalar.readConfiguration.outcomeToSend | 1627 | 0 | 0.001 | 0.002 | 0.003 | 0.012 | 1.802 | 1.802 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.delivery | 1627 | 0 | 1.227 | 3.582 | 5.328 | 827.461 | 3659.222 | 2138.895 | 780.374 | 71.649 |
| source.common-module-type/scalar.readConfiguration.request.post | 1627 | 0 | 0.003 | 0.005 | 0.009 | 0.524 | 6.646 | 6.620 | 0.000 | 0.007 |
| source.common-module-type/scalar.readConfiguration.request.sendToCallback | 1627 | 0 | 1.230 | 3.586 | 5.331 | 827.464 | 3665.867 | 2141.152 | 780.374 | 71.655 |
| source.common-module-type/scalar.readConfiguration.response.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.delivery | 1627 | 0 | 0.014 | 0.047 | 0.065 | 0.911 | 32.053 | 31.466 | 0.110 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.post | 1627 | 0 | 0.005 | 0.008 | 0.010 | 0.027 | 8.638 | 8.638 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.sendToCallback | 1627 | 0 | 0.019 | 0.053 | 0.071 | 0.918 | 40.691 | 39.955 | 0.129 | 0.000 |
| source.common-module-type/scalar.readConfiguration.sourceCall | 1627 | 0 | 0.003 | 0.005 | 0.008 | 0.067 | 5.558 | 5.558 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.awaitOutcome | 6304 | 0 | 0.231 | 0.656 | 1.032 | 2038.969 | 16061.444 | 3887.993 | 449.400 | 64.505 |
| source.query-ambiguous-field/batch.readQueryTable.callbackToHandler | 6304 | 0 | 0.002 | 0.004 | 0.006 | 0.022 | 13.913 | 13.913 | 0.049 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.callbackToSettle | 6304 | 0 | 0.004 | 0.007 | 0.009 | 0.201 | 25.247 | 25.247 | 0.341 | 0.024 |
| source.query-ambiguous-field/batch.readQueryTable.handlerToCall | 6304 | 0 | 0.005 | 0.009 | 0.012 | 0.201 | 33.967 | 33.967 | 0.093 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.outcomeToSend | 6304 | 0 | 0.002 | 0.004 | 0.005 | 0.272 | 14.285 | 14.285 | 0.329 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.request.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.request.delivery | 6304 | 0 | 0.926 | 6.213 | 11.741 | 112.568 | 11449.852 | 9008.824 | 435.246 | 220.947 |
| source.query-ambiguous-field/batch.readQueryTable.request.post | 6304 | 0 | 0.010 | 0.015 | 0.027 | 4.907 | 73.157 | 73.097 | 0.315 | 0.503 |
| source.query-ambiguous-field/batch.readQueryTable.request.sendToCallback | 6304 | 0 | 0.936 | 6.225 | 11.755 | 112.583 | 11523.008 | 9065.931 | 435.370 | 221.122 |
| source.query-ambiguous-field/batch.readQueryTable.response.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.554 | 1.021 | 1.021 | 0.554 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.response.delivery | 6304 | 0 | 0.048 | 0.156 | 0.525 | 16.255 | 536.744 | 531.776 | 5.976 | 0.182 |
| source.query-ambiguous-field/batch.readQueryTable.response.post | 6304 | 0 | 0.023 | 0.083 | 0.145 | 1.037 | 205.894 | 205.894 | 2.046 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.response.sendToCallback | 6304 | 0 | 0.072 | 0.242 | 0.617 | 16.279 | 741.616 | 735.052 | 6.442 | 0.182 |
| source.query-ambiguous-field/batch.readQueryTable.sourceCall | 6304 | 0 | 0.015 | 0.027 | 0.038 | 3.611 | 113.206 | 113.206 | 0.366 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.awaitOutcome | 4767 | 0 | 0.191 | 0.493 | 0.736 | 12.206 | 1128.562 | 1128.562 | 0.276 | 3.182 |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToHandler | 4767 | 0 | 0.002 | 0.003 | 0.005 | 0.027 | 8.760 | 8.760 | 0.008 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToSettle | 4767 | 0 | 0.003 | 0.006 | 0.007 | 0.023 | 15.085 | 15.085 | 0.007 | 0.033 |
| source.query-ambiguous-field/scalar.readQueryTable.handlerToCall | 4767 | 0 | 0.004 | 0.006 | 0.010 | 1.010 | 20.913 | 20.913 | 0.009 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.outcomeToSend | 4767 | 0 | 0.002 | 0.003 | 0.004 | 0.022 | 8.084 | 8.084 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.request.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.request.delivery | 4767 | 0 | 0.719 | 4.615 | 9.540 | 56.665 | 6139.561 | 5033.468 | 143.906 | 152.858 |
| source.query-ambiguous-field/scalar.readQueryTable.request.post | 4767 | 0 | 0.007 | 0.011 | 0.017 | 0.296 | 36.710 | 36.665 | 0.000 | 0.028 |
| source.query-ambiguous-field/scalar.readQueryTable.request.sendToCallback | 4767 | 0 | 0.726 | 4.625 | 9.550 | 56.673 | 6176.270 | 5060.948 | 143.906 | 152.936 |
| source.query-ambiguous-field/scalar.readQueryTable.response.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.110 | 0.135 | 0.135 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.response.delivery | 4767 | 0 | 0.062 | 0.131 | 0.203 | 12.823 | 360.546 | 359.611 | 0.194 | 2.922 |
| source.query-ambiguous-field/scalar.readQueryTable.response.post | 4767 | 0 | 0.034 | 0.084 | 0.132 | 0.527 | 194.161 | 194.161 | 0.111 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.response.sendToCallback | 4767 | 0 | 0.096 | 0.212 | 0.331 | 12.856 | 554.572 | 553.064 | 0.450 | 2.922 |
| source.query-ambiguous-field/scalar.readQueryTable.sourceCall | 4767 | 0 | 0.009 | 0.016 | 0.024 | 0.147 | 45.739 | 45.739 | 0.063 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.awaitOutcome | 4579 | 0 | 0.086 | 0.249 | 1.241 | 585.013 | 1284.613 | 1274.291 | 29.792 | 22.752 |
| source.query-ambiguous-field/scalar.readQueryType.callbackToHandler | 4579 | 0 | 0.002 | 0.004 | 0.005 | 0.156 | 9.245 | 9.245 | 0.010 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.callbackToSettle | 4579 | 0 | 0.003 | 0.006 | 0.008 | 0.320 | 16.324 | 16.324 | 0.007 | 0.014 |
| source.query-ambiguous-field/scalar.readQueryType.handlerToCall | 4579 | 0 | 0.005 | 0.008 | 0.012 | 0.157 | 23.168 | 23.168 | 0.021 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.outcomeToSend | 4579 | 0 | 0.002 | 0.003 | 0.005 | 0.030 | 7.905 | 7.905 | 0.010 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.request.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.request.delivery | 4579 | 0 | 0.787 | 4.758 | 8.909 | 27.482 | 6182.982 | 5200.876 | 164.953 | 132.071 |
| source.query-ambiguous-field/scalar.readQueryType.request.post | 4579 | 0 | 0.008 | 0.012 | 0.022 | 0.593 | 38.810 | 38.772 | 0.099 | 0.105 |
| source.query-ambiguous-field/scalar.readQueryType.request.sendToCallback | 4579 | 0 | 0.792 | 4.764 | 8.918 | 27.490 | 6221.792 | 5232.495 | 164.953 | 132.206 |
| source.query-ambiguous-field/scalar.readQueryType.response.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.delivery | 4579 | 0 | 0.030 | 0.064 | 0.139 | 13.475 | 226.445 | 224.735 | 0.371 | 0.051 |
| source.query-ambiguous-field/scalar.readQueryType.response.post | 4579 | 0 | 0.015 | 0.028 | 0.074 | 0.333 | 80.822 | 80.822 | 0.657 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.sendToCallback | 4579 | 0 | 0.046 | 0.091 | 0.227 | 13.499 | 307.267 | 305.190 | 0.975 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.sourceCall | 4579 | 0 | 0.038 | 0.073 | 0.128 | 4.176 | 199.829 | 199.829 | 0.647 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.awaitOutcome | 8 | 0 | 0.239 | 1.015 | 1.015 | 1.015 | 3.110 | 3.110 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToHandler | 8 | 0 | 0.001 | 0.002 | 0.002 | 0.002 | 0.014 | 0.014 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToSettle | 8 | 0 | 0.003 | 0.006 | 0.006 | 0.006 | 0.026 | 0.026 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.handlerToCall | 8 | 0 | 0.003 | 0.005 | 0.005 | 0.005 | 0.029 | 0.029 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.outcomeToSend | 8 | 0 | 0.001 | 0.002 | 0.002 | 0.002 | 0.013 | 0.013 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.delivery | 8 | 0 | 0.256 | 3.747 | 3.747 | 3.747 | 7.118 | 7.118 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.post | 8 | 0 | 0.008 | 0.012 | 0.012 | 0.012 | 0.071 | 0.071 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.sendToCallback | 8 | 0 | 0.262 | 3.756 | 3.756 | 3.756 | 7.189 | 7.189 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.delivery | 8 | 0 | 0.072 | 0.181 | 0.181 | 0.181 | 0.794 | 0.794 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.post | 8 | 0 | 0.046 | 0.127 | 0.127 | 0.127 | 0.490 | 0.490 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.sendToCallback | 8 | 0 | 0.118 | 0.266 | 0.266 | 0.266 | 1.284 | 1.284 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.sourceCall | 8 | 0 | 0.009 | 0.022 | 0.022 | 0.022 | 0.091 | 0.091 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.awaitOutcome | 10229 | 0 | 0.045 | 0.174 | 0.367 | 921.061 | 3538.494 | 1639.133 | 40.599 | 39.401 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToHandler | 10229 | 0 | 0.002 | 0.004 | 0.006 | 1.371 | 21.449 | 21.449 | 0.045 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToSettle | 10229 | 0 | 0.003 | 0.006 | 0.008 | 0.075 | 34.058 | 34.054 | 0.049 | 0.049 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.handlerToCall | 10229 | 0 | 0.004 | 0.008 | 0.011 | 0.543 | 49.816 | 49.816 | 0.134 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.outcomeToSend | 10229 | 0 | 0.001 | 0.003 | 0.004 | 0.058 | 15.703 | 15.703 | 0.040 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.delivery | 10229 | 0 | 0.613 | 4.334 | 9.206 | 56.399 | 12109.728 | 9075.554 | 293.700 | 265.930 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.post | 10229 | 0 | 0.007 | 0.012 | 0.020 | 0.482 | 82.579 | 82.433 | 0.121 | 0.364 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.sendToCallback | 10229 | 0 | 0.620 | 4.347 | 9.212 | 56.408 | 12192.307 | 9130.395 | 293.765 | 266.168 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 0.830 | 3.123 | 3.123 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.delivery | 10229 | 0 | 0.026 | 0.057 | 0.120 | 8.974 | 403.561 | 400.943 | 3.446 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.post | 10229 | 0 | 0.013 | 0.023 | 0.037 | 2.387 | 149.135 | 149.135 | 2.606 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.sendToCallback | 10229 | 0 | 0.039 | 0.074 | 0.162 | 9.008 | 549.574 | 545.473 | 6.055 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.sourceCall | 10229 | 0 | 0.034 | 0.073 | 0.110 | 3.226 | 401.403 | 401.403 | 0.283 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.awaitOutcome | 857 | 0 | 0.179 | 0.932 | 12.610 | 99.423 | 673.055 | 667.689 | 8.250 | 15.513 |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToHandler | 857 | 0 | 0.002 | 0.003 | 0.005 | 0.019 | 1.594 | 1.594 | 0.009 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToSettle | 857 | 0 | 0.003 | 0.006 | 0.007 | 0.024 | 2.904 | 2.904 | 0.006 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.handlerToCall | 857 | 0 | 0.005 | 0.009 | 0.014 | 0.026 | 4.456 | 4.456 | 0.017 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.outcomeToSend | 857 | 0 | 0.002 | 0.003 | 0.004 | 0.007 | 1.700 | 1.700 | 0.008 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.delivery | 857 | 0 | 0.746 | 4.967 | 11.335 | 90.628 | 1271.955 | 1234.586 | 95.810 | 64.714 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.post | 857 | 0 | 0.009 | 0.015 | 0.029 | 0.098 | 8.780 | 8.780 | 0.015 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.sendToCallback | 857 | 0 | 0.756 | 4.976 | 11.344 | 90.639 | 1280.735 | 1242.805 | 95.821 | 64.714 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.delivery | 857 | 0 | 0.036 | 0.082 | 0.148 | 3.358 | 41.398 | 41.398 | 1.093 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.post | 857 | 0 | 0.017 | 0.034 | 0.081 | 1.494 | 18.341 | 18.341 | 1.567 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.sendToCallback | 857 | 0 | 0.054 | 0.122 | 0.220 | 3.382 | 59.739 | 59.739 | 2.660 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.sourceCall | 857 | 0 | 0.031 | 0.056 | 0.156 | 0.261 | 31.116 | 31.116 | 0.088 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.awaitOutcome | 16008 | 0 | 0.177 | 0.501 | 13.452 | 437.728 | 12729.986 | 9578.979 | 614.413 | 247.901 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToHandler | 16008 | 0 | 0.002 | 0.003 | 0.005 | 0.337 | 30.478 | 30.478 | 0.126 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToSettle | 16008 | 0 | 0.003 | 0.006 | 0.008 | 0.082 | 54.039 | 54.039 | 0.081 | 0.080 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.handlerToCall | 16008 | 0 | 0.004 | 0.008 | 0.012 | 0.159 | 73.797 | 73.797 | 0.268 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.outcomeToSend | 16008 | 0 | 0.002 | 0.003 | 0.004 | 0.039 | 27.067 | 27.067 | 0.067 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.053 | 0.053 | 0.053 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.delivery | 16008 | 0 | 0.818 | 5.548 | 10.276 | 414.928 | 26581.640 | 16994.541 | 1349.362 | 442.271 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.post | 16008 | 0 | 0.008 | 0.013 | 0.019 | 1.637 | 146.282 | 145.969 | 0.259 | 0.189 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.sendToCallback | 16008 | 0 | 0.828 | 5.559 | 10.285 | 414.938 | 26727.869 | 17071.735 | 1349.382 | 442.458 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.981 | 1.775 | 1.775 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.delivery | 16008 | 0 | 0.026 | 0.063 | 0.104 | 7.414 | 636.118 | 632.347 | 2.103 | 4.739 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.post | 16008 | 0 | 0.010 | 0.024 | 0.036 | 1.935 | 208.869 | 208.869 | 0.268 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.sendToCallback | 16008 | 0 | 0.040 | 0.082 | 0.135 | 7.422 | 843.213 | 837.110 | 2.620 | 4.783 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.sourceCall | 16008 | 0 | 0.027 | 0.046 | 0.064 | 5.066 | 487.781 | 487.781 | 6.431 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.awaitOutcome | 2744 | 0 | 0.098 | 0.167 | 0.215 | 2036.034 | 2338.249 | 2336.550 | 441.605 | 64.505 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToHandler | 2744 | 0 | 0.002 | 0.003 | 0.005 | 0.021 | 5.267 | 5.267 | 0.037 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToSettle | 2744 | 0 | 0.004 | 0.006 | 0.008 | 0.032 | 10.403 | 10.403 | 0.059 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.handlerToCall | 2744 | 0 | 0.002 | 0.004 | 0.006 | 0.213 | 7.330 | 7.330 | 0.025 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.outcomeToSend | 2744 | 0 | 0.002 | 0.003 | 0.004 | 0.035 | 4.967 | 4.967 | 0.057 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.delivery | 2744 | 0 | 1.478 | 6.004 | 11.867 | 49.716 | 5836.734 | 4423.968 | 100.723 | 92.742 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.post | 2744 | 0 | 0.007 | 0.011 | 0.017 | 0.068 | 20.016 | 19.994 | 0.117 | 0.140 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.sendToCallback | 2744 | 0 | 1.485 | 6.012 | 11.872 | 49.722 | 5856.750 | 4436.693 | 100.737 | 92.767 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.delivery | 2744 | 0 | 0.023 | 0.057 | 0.263 | 6.745 | 149.029 | 148.504 | 1.437 | 0.073 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.post | 2744 | 0 | 0.009 | 0.013 | 0.018 | 0.053 | 25.308 | 25.308 | 0.111 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.sendToCallback | 2744 | 0 | 0.033 | 0.069 | 0.271 | 6.751 | 174.337 | 173.706 | 1.508 | 0.029 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.sourceCall | 2744 | 0 | 0.058 | 0.092 | 0.116 | 0.282 | 169.889 | 169.889 | 0.819 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.awaitOutcome | 1112 | 0 | 0.068 | 0.139 | 0.199 | 5.192 | 97.283 | 97.283 | 10.497 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToHandler | 1112 | 0 | 0.002 | 0.004 | 0.006 | 0.022 | 2.396 | 2.396 | 0.005 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToSettle | 1112 | 0 | 0.003 | 0.007 | 0.009 | 0.022 | 4.286 | 4.286 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.handlerToCall | 1112 | 0 | 0.006 | 0.011 | 0.017 | 0.033 | 7.842 | 7.842 | 0.016 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.outcomeToSend | 1112 | 0 | 0.001 | 0.003 | 0.005 | 0.021 | 1.854 | 1.854 | 0.014 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.delivery | 1112 | 0 | 1.374 | 6.560 | 12.196 | 130.662 | 2609.832 | 2339.796 | 163.460 | 62.494 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.post | 1112 | 0 | 0.008 | 0.014 | 0.026 | 0.084 | 10.509 | 10.509 | 0.000 | 0.063 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.sendToCallback | 1112 | 0 | 1.381 | 6.568 | 12.219 | 130.671 | 2620.341 | 2349.209 | 163.476 | 62.539 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.080 | 0.080 | 0.080 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.delivery | 1112 | 0 | 0.027 | 0.064 | 2.893 | 10.258 | 122.984 | 122.954 | 0.277 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.post | 1112 | 0 | 0.012 | 0.021 | 0.029 | 0.193 | 14.860 | 14.860 | 0.076 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.sendToCallback | 1112 | 0 | 0.041 | 0.080 | 2.907 | 10.285 | 137.764 | 137.715 | 0.314 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.sourceCall | 1112 | 0 | 0.025 | 0.044 | 0.060 | 0.177 | 30.772 | 30.772 | 0.175 | 0.000 |
| source.right-delete/scalar.readRoleRights.awaitOutcome | 769 | 0 | 0.999 | 1.561 | 2.100 | 15.388 | 842.016 | 842.016 | 5.139 | 0.000 |
| source.right-delete/scalar.readRoleRights.callbackToHandler | 769 | 0 | 0.002 | 0.003 | 0.005 | 0.080 | 1.435 | 1.435 | 0.003 | 0.000 |
| source.right-delete/scalar.readRoleRights.callbackToSettle | 769 | 0 | 0.004 | 0.007 | 0.009 | 0.023 | 3.568 | 3.568 | 0.022 | 0.000 |
| source.right-delete/scalar.readRoleRights.handlerToCall | 769 | 0 | 0.005 | 0.009 | 0.014 | 0.500 | 5.362 | 5.362 | 0.010 | 0.000 |
| source.right-delete/scalar.readRoleRights.outcomeToSend | 769 | 0 | 0.002 | 0.005 | 0.007 | 0.033 | 2.104 | 2.104 | 0.021 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.delivery | 769 | 0 | 3.654 | 11.003 | 15.729 | 26.332 | 3313.959 | 2922.511 | 30.897 | 10.443 |
| source.right-delete/scalar.readRoleRights.request.post | 769 | 0 | 0.004 | 0.006 | 0.009 | 0.013 | 3.239 | 3.239 | 0.014 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.sendToCallback | 769 | 0 | 3.658 | 11.009 | 15.734 | 26.335 | 3317.198 | 2925.043 | 30.905 | 10.443 |
| source.right-delete/scalar.readRoleRights.response.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.delivery | 769 | 0 | 0.344 | 0.598 | 0.872 | 9.023 | 317.983 | 317.661 | 2.410 | 1.474 |
| source.right-delete/scalar.readRoleRights.response.post | 769 | 0 | 0.285 | 0.547 | 0.678 | 0.794 | 257.475 | 257.475 | 3.053 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.sendToCallback | 769 | 0 | 0.634 | 1.128 | 1.476 | 9.522 | 575.459 | 574.552 | 6.897 | 1.474 |
| source.right-delete/scalar.readRoleRights.sourceCall | 769 | 0 | 0.101 | 0.158 | 0.217 | 0.422 | 85.850 | 85.850 | 0.297 | 0.000 |
| source.right-delete/scalar.resolveLocations.awaitOutcome | 37 | 0 | 0.006 | 0.009 | 0.011 | 0.011 | 0.233 | 0.233 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.callbackToHandler | 37 | 0 | 0.002 | 0.006 | 0.008 | 0.008 | 0.097 | 0.097 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.callbackToSettle | 37 | 0 | 0.004 | 0.008 | 0.009 | 0.009 | 0.165 | 0.165 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.handlerToCall | 37 | 0 | 0.004 | 0.005 | 0.006 | 0.006 | 0.142 | 0.142 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.outcomeToSend | 37 | 0 | 0.001 | 0.003 | 0.003 | 0.003 | 0.055 | 0.055 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.delivery | 37 | 0 | 2.828 | 12.845 | 17.469 | 17.469 | 151.673 | 123.740 | 7.251 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.post | 37 | 0 | 0.009 | 0.013 | 0.013 | 0.013 | 0.349 | 0.349 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.sendToCallback | 37 | 0 | 2.838 | 12.852 | 17.477 | 17.477 | 152.022 | 124.031 | 7.260 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.delivery | 37 | 0 | 0.023 | 0.089 | 1.334 | 1.334 | 2.383 | 2.383 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.post | 37 | 0 | 0.008 | 0.011 | 0.024 | 0.024 | 0.303 | 0.303 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.sendToCallback | 37 | 0 | 0.031 | 0.097 | 1.340 | 1.340 | 2.686 | 2.686 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.sourceCall | 37 | 0 | 0.007 | 0.011 | 0.011 | 0.011 | 0.285 | 0.285 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.awaitOutcome | 771 | 0 | 0.858 | 1.401 | 1.620 | 2.274 | 674.153 | 674.153 | 1.856 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.004 | 0.007 | 0.029 | 1.841 | 1.841 | 0.015 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.005 | 0.008 | 0.011 | 0.019 | 3.942 | 3.942 | 0.018 | 0.019 |
| source.right-interactive-delete/scalar.readRoleRights.handlerToCall | 771 | 0 | 0.005 | 0.010 | 0.014 | 0.041 | 4.579 | 4.579 | 0.051 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.outcomeToSend | 771 | 0 | 0.002 | 0.005 | 0.006 | 0.015 | 1.684 | 1.684 | 0.010 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.delivery | 771 | 0 | 4.103 | 11.736 | 17.007 | 25.707 | 3671.161 | 3078.103 | 55.664 | 3.294 |
| source.right-interactive-delete/scalar.readRoleRights.request.post | 771 | 0 | 0.008 | 0.013 | 0.024 | 0.038 | 6.929 | 6.929 | 0.000 | 0.042 |
| source.right-interactive-delete/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 4.120 | 11.759 | 17.012 | 25.723 | 3678.090 | 3083.068 | 55.680 | 8.713 |
| source.right-interactive-delete/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.delivery | 771 | 0 | 0.343 | 0.577 | 0.758 | 3.736 | 297.024 | 297.024 | 0.041 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.post | 771 | 0 | 0.272 | 0.509 | 0.619 | 0.781 | 243.130 | 243.130 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.617 | 1.053 | 1.294 | 4.314 | 540.154 | 540.070 | 0.492 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.sourceCall | 771 | 0 | 0.003 | 0.007 | 0.009 | 0.121 | 2.944 | 2.944 | 0.146 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.awaitOutcome | 1 | 0 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToHandler | 1 | 0 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToSettle | 1 | 0 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.handlerToCall | 1 | 0 | 0.003 | 0.003 | 0.003 | 0.003 | 0.003 | 0.003 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.outcomeToSend | 1 | 0 | 0.001 | 0.001 | 0.001 | 0.001 | 0.001 | 0.001 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.delivery | 1 | 0 | 3.529 | 3.529 | 3.529 | 3.529 | 3.529 | 3.529 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.post | 1 | 0 | 0.009 | 0.009 | 0.009 | 0.009 | 0.009 | 0.009 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.sendToCallback | 1 | 0 | 3.538 | 3.538 | 3.538 | 3.538 | 3.538 | 3.538 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.delivery | 1 | 0 | 0.051 | 0.051 | 0.051 | 0.051 | 0.051 | 0.051 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.post | 1 | 0 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.sendToCallback | 1 | 0 | 0.058 | 0.058 | 0.058 | 0.058 | 0.058 | 0.058 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.sourceCall | 1 | 0 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.awaitOutcome | 771 | 0 | 0.865 | 1.324 | 1.603 | 1.950 | 658.666 | 658.666 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.004 | 0.007 | 0.046 | 1.919 | 1.919 | 0.006 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.005 | 0.008 | 0.010 | 0.026 | 3.833 | 3.833 | 0.008 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.handlerToCall | 771 | 0 | 0.006 | 0.010 | 0.014 | 0.245 | 5.131 | 5.131 | 0.026 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.outcomeToSend | 771 | 0 | 0.002 | 0.004 | 0.006 | 0.020 | 1.681 | 1.681 | 0.013 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.delivery | 771 | 0 | 4.195 | 11.421 | 16.249 | 31.065 | 3717.886 | 2961.509 | 55.378 | 10.094 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.post | 771 | 0 | 0.009 | 0.013 | 0.016 | 0.035 | 7.106 | 7.106 | 0.045 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 4.202 | 11.429 | 16.258 | 31.077 | 3724.992 | 2966.412 | 55.378 | 10.094 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.delivery | 771 | 0 | 0.237 | 0.380 | 0.542 | 1.672 | 201.248 | 201.248 | 2.306 | 0.015 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.post | 771 | 0 | 0.179 | 0.324 | 0.403 | 0.452 | 156.828 | 156.828 | 0.596 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.417 | 0.683 | 0.815 | 2.048 | 358.076 | 358.076 | 2.771 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.sourceCall | 771 | 0 | 0.003 | 0.006 | 0.008 | 0.009 | 2.748 | 2.748 | 0.029 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.awaitOutcome | 271 | 0 | 0.020 | 0.031 | 0.043 | 3.777 | 9.274 | 9.274 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.callbackToHandler | 271 | 0 | 0.003 | 0.006 | 0.007 | 0.008 | 0.830 | 0.830 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.callbackToSettle | 271 | 0 | 0.006 | 0.010 | 0.011 | 0.019 | 1.616 | 1.616 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.handlerToCall | 271 | 0 | 0.006 | 0.009 | 0.012 | 0.031 | 1.620 | 1.620 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.outcomeToSend | 271 | 0 | 0.002 | 0.003 | 0.005 | 0.007 | 0.515 | 0.515 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.delivery | 271 | 0 | 1.660 | 12.666 | 18.205 | 37.040 | 1017.797 | 919.047 | 32.066 | 2.588 |
| source.right-related-role-consistency/scalar.listMetadata.request.post | 271 | 0 | 0.009 | 0.014 | 0.026 | 0.034 | 2.601 | 2.601 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.sendToCallback | 271 | 0 | 1.668 | 12.675 | 18.218 | 37.061 | 1020.398 | 921.451 | 32.066 | 2.588 |
| source.right-related-role-consistency/scalar.listMetadata.response.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.delivery | 271 | 0 | 0.814 | 1.181 | 2.093 | 3.563 | 228.393 | 227.633 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.post | 271 | 0 | 0.962 | 1.326 | 1.418 | 1.510 | 259.513 | 259.513 | 0.667 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.sendToCallback | 271 | 0 | 1.755 | 2.396 | 3.335 | 4.948 | 487.906 | 469.725 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.sourceCall | 271 | 0 | 0.022 | 0.042 | 0.056 | 0.217 | 6.774 | 6.774 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.awaitOutcome | 334 | 0 | 0.007 | 0.362 | 0.418 | 0.467 | 45.166 | 45.166 | 0.135 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToHandler | 334 | 0 | 0.003 | 0.006 | 0.008 | 0.010 | 1.070 | 1.070 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToSettle | 334 | 0 | 0.006 | 0.010 | 0.012 | 0.032 | 2.058 | 2.058 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.handlerToCall | 334 | 0 | 0.005 | 0.010 | 0.014 | 0.028 | 1.989 | 1.989 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.outcomeToSend | 334 | 0 | 0.002 | 0.004 | 0.005 | 0.009 | 0.702 | 0.702 | 0.009 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.delivery | 334 | 0 | 2.756 | 12.707 | 19.323 | 26.470 | 1418.023 | 1260.641 | 31.778 | 3.177 |
| source.right-related-role-consistency/scalar.readRoleRights.request.post | 334 | 0 | 0.010 | 0.017 | 0.029 | 0.058 | 3.792 | 3.792 | 0.000 | 0.019 |
| source.right-related-role-consistency/scalar.readRoleRights.request.sendToCallback | 334 | 0 | 2.765 | 12.717 | 19.330 | 26.479 | 1421.815 | 1263.972 | 31.778 | 3.197 |
| source.right-related-role-consistency/scalar.readRoleRights.response.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.delivery | 334 | 0 | 4.959 | 9.055 | 9.455 | 9.858 | 1207.994 | 1192.417 | 5.458 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.post | 334 | 0 | 0.054 | 12.495 | 13.509 | 13.974 | 1700.098 | 1700.098 | 31.017 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.sendToCallback | 334 | 0 | 5.264 | 20.790 | 21.913 | 23.429 | 2908.092 | 2703.114 | 31.116 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.sourceCall | 334 | 0 | 0.010 | 0.036 | 0.051 | 0.358 | 5.316 | 5.316 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.awaitOutcome | 31 | 0 | 0.007 | 0.012 | 0.012 | 0.012 | 0.225 | 0.225 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToHandler | 31 | 0 | 0.003 | 0.004 | 0.005 | 0.005 | 0.092 | 0.092 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToSettle | 31 | 0 | 0.007 | 0.023 | 0.032 | 0.032 | 0.245 | 0.245 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.handlerToCall | 31 | 0 | 0.004 | 0.009 | 0.148 | 0.148 | 0.288 | 0.288 | 0.148 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.outcomeToSend | 31 | 0 | 0.002 | 0.004 | 0.005 | 0.005 | 0.056 | 0.056 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.delivery | 31 | 0 | 2.372 | 13.562 | 15.924 | 15.924 | 114.565 | 114.565 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.post | 31 | 0 | 0.013 | 0.017 | 0.022 | 0.022 | 0.412 | 0.412 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.sendToCallback | 31 | 0 | 2.381 | 13.575 | 15.936 | 15.936 | 114.977 | 114.977 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.delivery | 31 | 0 | 0.023 | 0.120 | 2.479 | 2.479 | 3.387 | 3.387 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.post | 31 | 0 | 0.009 | 0.013 | 0.033 | 0.033 | 0.294 | 0.294 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.sendToCallback | 31 | 0 | 0.034 | 0.133 | 2.489 | 2.489 | 3.681 | 3.681 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.sourceCall | 31 | 0 | 0.009 | 0.014 | 0.014 | 0.014 | 0.290 | 0.290 | 0.014 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.awaitOutcome | 1075 | 0 | 0.236 | 24.705 | 31.593 | 41.876 | 6173.724 | 4626.537 | 70.331 | 26.680 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToHandler | 1075 | 0 | 0.003 | 0.004 | 0.007 | 0.128 | 3.006 | 3.006 | 0.030 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToSettle | 1075 | 0 | 0.004 | 0.007 | 0.009 | 0.024 | 4.967 | 4.967 | 0.022 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.handlerToCall | 1075 | 0 | 0.007 | 0.011 | 0.017 | 0.046 | 8.149 | 8.149 | 0.050 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.outcomeToSend | 1075 | 0 | 0.002 | 0.004 | 0.006 | 0.009 | 2.456 | 2.456 | 0.018 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.delivery | 1075 | 0 | 2.457 | 11.549 | 16.137 | 23.153 | 3817.356 | 3314.081 | 72.488 | 32.344 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.post | 1075 | 0 | 0.009 | 0.012 | 0.016 | 0.043 | 9.803 | 9.801 | 0.015 | 0.014 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.sendToCallback | 1075 | 0 | 2.468 | 11.556 | 16.145 | 23.165 | 3827.160 | 3322.481 | 72.488 | 32.350 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.delivery | 1075 | 0 | 0.032 | 0.065 | 0.106 | 7.054 | 64.252 | 64.043 | 0.265 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.post | 1075 | 0 | 0.012 | 0.017 | 0.023 | 0.074 | 13.463 | 13.463 | 0.108 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.sendToCallback | 1075 | 0 | 0.046 | 0.078 | 0.120 | 7.063 | 77.715 | 77.471 | 0.317 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.sourceCall | 1075 | 0 | 0.032 | 0.053 | 0.075 | 0.534 | 36.954 | 36.954 | 0.189 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.awaitOutcome | 116 | 0 | 0.074 | 4.577 | 5.048 | 5.481 | 55.677 | 55.677 | 4.907 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToHandler | 116 | 0 | 0.003 | 0.005 | 0.006 | 0.006 | 0.317 | 0.317 | 0.006 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToSettle | 116 | 0 | 0.004 | 0.006 | 0.008 | 0.008 | 0.506 | 0.506 | 0.008 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.handlerToCall | 116 | 0 | 0.005 | 0.007 | 0.010 | 0.010 | 0.588 | 0.588 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.outcomeToSend | 116 | 0 | 0.002 | 0.004 | 0.006 | 0.008 | 0.221 | 0.221 | 0.006 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.delivery | 116 | 0 | 5.120 | 13.058 | 15.100 | 15.186 | 651.075 | 651.075 | 9.618 | 7.160 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.post | 116 | 0 | 0.008 | 0.011 | 0.012 | 0.012 | 0.948 | 0.948 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.sendToCallback | 116 | 0 | 5.128 | 13.065 | 15.108 | 15.194 | 652.023 | 652.023 | 9.618 | 7.160 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.delivery | 116 | 0 | 0.055 | 0.084 | 0.120 | 0.121 | 5.921 | 5.921 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.post | 116 | 0 | 0.020 | 0.051 | 0.085 | 0.100 | 3.018 | 3.018 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.sendToCallback | 116 | 0 | 0.071 | 0.133 | 0.148 | 0.221 | 8.940 | 8.940 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.sourceCall | 116 | 0 | 0.030 | 0.053 | 0.087 | 0.264 | 4.051 | 4.051 | 0.264 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.awaitOutcome | 602 | 0 | 1.013 | 1.704 | 1.964 | 2.363 | 633.246 | 633.246 | 2.239 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToHandler | 602 | 0 | 0.002 | 0.004 | 0.006 | 0.011 | 1.418 | 1.418 | 0.014 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToSettle | 602 | 0 | 0.005 | 0.008 | 0.011 | 0.025 | 2.999 | 2.999 | 0.028 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.handlerToCall | 602 | 0 | 0.006 | 0.011 | 0.015 | 0.023 | 4.231 | 4.231 | 0.030 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.outcomeToSend | 602 | 0 | 0.002 | 0.004 | 0.006 | 0.012 | 1.316 | 1.316 | 0.012 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.delivery | 602 | 0 | 3.977 | 10.657 | 15.283 | 20.746 | 2744.753 | 2223.046 | 31.115 | 13.145 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.post | 602 | 0 | 0.009 | 0.014 | 0.020 | 0.072 | 6.155 | 6.155 | 0.000 | 0.064 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.sendToCallback | 602 | 0 | 3.987 | 10.666 | 15.293 | 20.763 | 2750.907 | 2227.152 | 31.115 | 13.145 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.delivery | 602 | 0 | 0.337 | 0.550 | 0.796 | 2.430 | 219.962 | 219.962 | 0.918 | 0.618 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.post | 602 | 0 | 0.246 | 0.442 | 0.534 | 0.819 | 166.936 | 166.936 | 0.468 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.sendToCallback | 602 | 0 | 0.586 | 0.901 | 1.283 | 3.075 | 386.898 | 386.898 | 2.072 | 0.618 |
| source.right-subordinate-register-update/scalar.readRoleRights.sourceCall | 602 | 0 | 0.003 | 0.006 | 0.008 | 0.010 | 2.023 | 2.023 | 0.016 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.awaitOutcome | 1895 | 0 | 0.080 | 0.848 | 5.256 | 706.511 | 1192.566 | 1165.570 | 34.308 | 25.934 |
| source.virtual-table-filters/scalar.readQueryType.callbackToHandler | 1895 | 0 | 0.002 | 0.004 | 0.007 | 0.024 | 4.256 | 4.256 | 0.014 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.callbackToSettle | 1895 | 0 | 0.003 | 0.007 | 0.009 | 0.028 | 7.251 | 7.251 | 0.045 | 0.008 |
| source.virtual-table-filters/scalar.readQueryType.handlerToCall | 1895 | 0 | 0.005 | 0.009 | 0.012 | 0.025 | 10.013 | 10.013 | 0.009 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.outcomeToSend | 1895 | 0 | 0.002 | 0.003 | 0.005 | 0.029 | 3.419 | 3.419 | 0.009 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.request.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.request.delivery | 1895 | 0 | 0.761 | 5.507 | 10.798 | 28.946 | 2823.732 | 2619.362 | 129.507 | 91.986 |
| source.virtual-table-filters/scalar.readQueryType.request.post | 1895 | 0 | 0.008 | 0.013 | 0.020 | 0.141 | 16.646 | 16.642 | 0.063 | 0.095 |
| source.virtual-table-filters/scalar.readQueryType.request.sendToCallback | 1895 | 0 | 0.769 | 5.516 | 10.812 | 28.953 | 2840.378 | 2634.571 | 129.545 | 92.057 |
| source.virtual-table-filters/scalar.readQueryType.response.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.409 | 0.840 | 0.840 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.delivery | 1895 | 0 | 0.032 | 0.086 | 0.358 | 4.298 | 92.252 | 92.167 | 0.506 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.post | 1895 | 0 | 0.015 | 0.051 | 0.095 | 0.601 | 38.535 | 38.535 | 0.498 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.sendToCallback | 1895 | 0 | 0.049 | 0.139 | 0.369 | 4.380 | 129.947 | 129.806 | 1.003 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.sourceCall | 1895 | 0 | 0.035 | 0.094 | 0.141 | 0.254 | 79.811 | 79.811 | 0.000 | 0.000 |

| Запрос | Исход | Сообщения |
|---|---|---|
| scalar | ok | 48105 |
| batch | ok | 7161 |

| Передача результата | Сообщения |
|---|---|
| ok | 12276 |

| Исход приёма на Host | Операции |
|---|---|
| unobserved | 1 |
| commit | 18891 |

### Таймер Host и GC

Период таймера — 40 мс. Отмечено callback — 1056, пропущено сроков — 66, конец шкалы без callback — 479.039 мс. Окна дают ориентир по шкале; очередь конкретного сообщения по ним не измеряется.

Событий GC Host, пересекающих проход — 497, начавшихся в проходе — 497. Полуширина интервала привязки часов — 0.014 мс. Типы GC приведены как коды Node.js.

| Тип GC | События |
|---|---|
| 1 | 495 |
| 4 | 1 |
| 8 | 1 |

### Поздние цепочки

Задания выбраны по самым поздним наблюдаемым выпускам. Этапы внутри каждой цепочки идут по одной шкале. Последний запрос сопоставлен по заданию; его вклад в ожидание правила не доказан. Зависимость следующего допуска отмечена только при наблюдаемой разблокировке головы очереди. От барьера ветки BSL до возврата scanProject остаются другие ветки и финальная обработка.

Операция -17281. Последний сопоставленный запрос — read-attributes-by-reference/scalar.readMetadataMembers. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.013 |
| batchSend | batchCallback | 0.064 |
| batchCallback | incoming | 0.010 |
| incoming | admit | 0.028 |
| admit | prepareStart | 0.916 |
| prepareStart | preparedOnHost | 0.154 |
| preparedOnHost | ready | 0.017 |
| ready | assigned | 0.003 |
| assigned | execute | 0.066 |
| execute | requestSent | 249.958 |
| requestSent | requestSettled | 0.291 |
| requestSettled | resultCallback | 4.071 |
| resultCallback | restored | 0.020 |
| restored | acceptStart | 5.685 |
| acceptStart | acceptEnd | 3.849 |
| acceptEnd | release | 0.091 |
| release | drainAccepted | 0.151 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 45085.815 мс, scanProject вернулся к 45399.015 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17298. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.070 |
| batchCallback | incoming | 0.012 |
| incoming | admit | 0.021 |
| admit | prepareStart | 21.110 |
| prepareStart | preparedOnHost | 0.154 |
| preparedOnHost | ready | 0.021 |
| ready | assigned | 0.003 |
| assigned | execute | 0.118 |
| execute | requestSent | 78.005 |
| requestSent | requestSettled | 0.246 |
| requestSettled | resultCallback | 0.923 |
| resultCallback | restored | 0.013 |
| restored | acceptStart | 0.744 |
| acceptStart | acceptEnd | 0.731 |
| acceptEnd | release | 0.048 |
| release | drainAccepted | 37.679 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 45085.815 мс, scanProject вернулся к 45399.015 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17292. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.070 |
| batchCallback | incoming | 0.003 |
| incoming | admit | 0.014 |
| admit | prepareStart | 19.922 |
| prepareStart | preparedOnHost | 0.274 |
| preparedOnHost | ready | 0.056 |
| ready | assigned | 0.007 |
| assigned | execute | 0.115 |
| execute | requestSent | 74.897 |
| requestSent | requestSettled | 0.510 |
| requestSettled | resultCallback | 1.294 |
| resultCallback | restored | 0.020 |
| restored | acceptStart | 0.682 |
| acceptStart | acceptEnd | 0.934 |
| acceptEnd | release | 0.058 |
| release | drainAccepted | 41.043 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 45085.815 мс, scanProject вернулся к 45399.015 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17300. Последний сопоставленный запрос — read-attributes-by-reference/scalar.readMetadataMembers. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.070 |
| batchCallback | incoming | 0.013 |
| incoming | admit | 0.022 |
| admit | prepareStart | 21.490 |
| prepareStart | preparedOnHost | 0.256 |
| preparedOnHost | ready | 0.052 |
| ready | assigned | 0.007 |
| assigned | execute | 0.090 |
| execute | requestSent | 45.163 |
| requestSent | requestSettled | 0.701 |
| requestSettled | resultCallback | 1.458 |
| resultCallback | restored | 0.014 |
| restored | acceptStart | 0.394 |
| acceptStart | acceptEnd | 0.626 |
| acceptEnd | release | 0.053 |
| release | drainAccepted | 69.487 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 45085.815 мс, scanProject вернулся к 45399.015 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17301. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.070 |
| batchCallback | incoming | 0.015 |
| incoming | admit | 0.022 |
| admit | prepareStart | 21.775 |
| prepareStart | preparedOnHost | 0.317 |
| preparedOnHost | ready | 0.051 |
| ready | assigned | 0.061 |
| assigned | execute | 0.092 |
| execute | requestSent | 27.226 |
| requestSent | requestSettled | 2.000 |
| requestSettled | resultCallback | 1.381 |
| resultCallback | restored | 0.013 |
| restored | acceptStart | 1.181 |
| acceptStart | acceptEnd | 3.464 |
| acceptEnd | release | 0.084 |
| release | drainAccepted | 82.146 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 45085.815 мс, scanProject вернулся к 45399.015 мс. Общий хвост к длительностям этого задания не отнесён.

Следующий участок для анализа — operation.readyToAssignment с p99 66.243 мс среди наблюдаемых границ доставки, приёма и назначения. Одна трасса и пересечения не устанавливают причину или ожидаемую экономию.

## Общая шкала

Отметки от начала scanProject в мс. tail — длительность от последнего результата до конца.

| Отметка | мс |
|---|---|
| assignment | 382.595 |
| batch | 381.062 |
| inventory | 44762.336 |
| lastResult | 44872.653 |
| tail | 526.363 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 2390.558 | 482.560 | 1860.995 | 0.000 |
| 1 | 1201.475 | 341.032 | 1169.120 | 0.000 |
| 2 | 2288.258 | 411.341 | 2280.902 | 0.000 |
| 3 | 1954.862 | 878.555 | 1924.712 | 0.000 |
| 4 | 1557.048 | 557.288 | 1539.231 | 0.000 |
| 5 | 1999.662 | 696.301 | 1986.634 | 0.000 |
| 6 | 2063.105 | 674.589 | 2061.686 | 0.000 |
| 7 | 2519.676 | 669.115 | 2511.348 | 0.000 |
| 8 | 29424.372 | 5083.681 | 29397.391 | 3241.295 |

Сумма интервалов — 45399.015 мс. Есть свободный запущенный Worker с готовой работой — 57.780 мс, без неё — 15916.863 мс. У всех открыты запросы к Host — 3241.295 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 9794.463 мс, шаги перечисления — 44732.020 мс, их пересечение — 9788.533 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 409.800 | 0.184 | 6.429 | 404.037 | 78.538 | 403.852 |
| bsl.read | 8651 | 973.520 | 0.174 | 2.995 | 962.196 | 191.083 | 961.016 |
| enumerate.bsl.next | 542 | 44729.658 | 223.796 | 3753.790 | 44729.658 | 9788.533 | 44729.658 |
| enumerate.metadata | 1 | 2361.854 | 2361.854 | 2361.854 | 2361.854 | 0.000 | 2361.854 |
| external.metadata | 4746 | 10233.689 | 5.254 | 207.881 | 5994.801 | 5994.801 | 5992.807 |
| external.query | 98 | 5611.225 | 128.455 | 432.954 | 4110.285 | 4110.285 | 4106.349 |
| members.common | 16287 | 432.536 | 0.036 | 5.076 | 387.354 | 81.860 | 385.316 |
| members.fieldsAndConflicts | 17045 | 629.440 | 0.094 | 0.681 | 629.440 | 119.571 | 622.773 |
| members.projectMembers | 17045 | 7814.673 | 0.194 | 437.591 | 5840.750 | 4442.688 | 5830.050 |
| members.readGroup | 17045 | 3568.912 | 0.028 | 95.064 | 2653.821 | 1163.395 | 2652.679 |
| prepare | 12276 | 35135.205 | 8.961 | 1405.351 | 7542.800 | 4114.474 | 7540.512 |
| query.cached | 10930 | 139.067 | 0.021 | 0.412 | 127.141 | 21.352 | 126.446 |
| query.composeQueryTables | 3535 | 1177.971 | 0.457 | 70.535 | 1103.662 | 470.373 | 1099.908 |
| query.fieldType | 16703 | 6402.492 | 0.254 | 921.054 | 3090.158 | 887.271 | 3082.530 |
| query.readLayer | 11030 | 6721.021 | 0.122 | 437.206 | 4946.538 | 4183.735 | 4938.528 |
| query.resolveTypes | 651 | 55.723 | 0.206 | 0.504 | 55.723 | 10.780 | 55.723 |
| queue.ready | 12276 | 81393.670 | 32.638 | 2049.656 | 26854.391 | 4502.674 | 26837.987 |
| queue.run | 10241 | 115501.853 | 50.250 | 317.443 | 20549.047 | 6051.408 | 20537.697 |
| request.host | 55266 | 52548.847 | 1.105 | 2039.021 | 24885.700 | 7657.942 | 24823.381 |
| request.open | 55266 | 162579.815 | 8.265 | 2045.958 | 40313.323 | 9172.666 | 40198.004 |
| request.toHost | 55266 | 100938.281 | 6.310 | 827.466 | 33790.918 | 7735.491 | 33695.683 |
| request.toWorker | 55266 | 9092.687 | 0.574 | 23.434 | 8376.628 | 1242.771 | 8347.988 |
| rights.cached | 935 | 11.454 | 0.019 | 0.054 | 11.454 | 1.791 | 11.454 |
| rights.compose | 2 | 19.513 | 13.050 | 13.050 | 19.513 | 1.818 | 19.513 |
| rights.extensionObjects | 1 | 0.235 | 0.235 | 0.235 | 0.235 | 0.000 | 0.235 |
| rights.filter | 935 | 54.473 | 0.106 | 7.166 | 54.473 | 9.602 | 54.473 |
| rights.read | 935 | 129.789 | 0.179 | 13.847 | 129.789 | 20.393 | 129.789 |
| rule.alignment | 8651 | 15027.703 | 7.571 | 278.545 | 10869.757 | 2163.310 | 10860.955 |
| rule.block-blank-lines | 8651 | 1223.244 | 0.510 | 23.339 | 1194.080 | 234.172 | 1193.189 |
| rule.bsp-predefined-values | 8651 | 5202.237 | 1.827 | 76.285 | 4243.083 | 967.606 | 4239.709 |
| rule.bsp-user-messages | 8651 | 4096.559 | 1.789 | 75.031 | 3740.559 | 795.730 | 3736.985 |
| rule.common-module-type | 1627 | 3818.070 | 3.742 | 827.597 | 2190.700 | 1405.895 | 2190.080 |
| rule.db-object-anyref-type | 1227 | 189.832 | 0.424 | 2.396 | 174.143 | 107.848 | 174.100 |
| rule.db-object-ref-non-ref-type | 1227 | 137.764 | 0.352 | 2.391 | 128.911 | 79.524 | 128.786 |
| rule.method-description | 8651 | 3750.498 | 1.909 | 53.200 | 3377.557 | 652.608 | 3374.847 |
| rule.query-ambiguous-field | 8651 | 73534.882 | 25.554 | 2105.034 | 27983.744 | 5202.155 | 27882.469 |
| rule.query-composite-reference-field-coverage | 8651 | 24663.154 | 6.813 | 939.358 | 15099.523 | 2927.856 | 15068.874 |
| rule.read-attributes-by-reference | 8651 | 77802.198 | 42.000 | 2046.109 | 34404.126 | 7915.874 | 34302.374 |
| rule.right-delete | 771 | 5626.428 | 14.660 | 31.132 | 4478.851 | 771.594 | 4478.257 |
| rule.right-interactive-delete | 771 | 5556.128 | 14.332 | 28.100 | 4257.003 | 765.064 | 4256.231 |
| rule.right-predefined-data-deletion | 771 | 6009.070 | 14.584 | 33.897 | 4381.638 | 751.591 | 4379.941 |
| rule.right-related-role-consistency | 271 | 27475.802 | 187.944 | 237.675 | 5295.333 | 414.379 | 5290.840 |
| rule.right-subordinate-register-update | 771 | 16055.475 | 34.699 | 5097.076 | 7824.098 | 1744.342 | 7820.514 |
| rule.temp-table-index | 8651 | 4906.884 | 2.106 | 117.720 | 4454.484 | 720.092 | 4447.534 |
| rule.virtual-table-filters | 8651 | 12856.940 | 4.436 | 728.499 | 10465.028 | 1822.339 | 10431.109 |
| source.listMetadata | 271 | 15.589 | 0.070 | 3.794 | 15.589 | 4.220 | 15.589 |
| source.readCommonModuleFlags | 358 | 2280.872 | 19.453 | 61.031 | 1762.424 | 568.897 | 1761.655 |
| source.readConfiguration | 1627 | 12.610 | 0.005 | 7.128 | 12.610 | 5.593 | 12.610 |
| source.readKnownBatch | 7161 | 16867.345 | 0.679 | 2038.972 | 4669.677 | 793.161 | 4662.907 |
| source.readMetadataMembers | 17045 | 14371.045 | 0.741 | 437.761 | 10417.214 | 5543.789 | 10386.181 |
| source.readMetadataOwner | 2744 | 2504.002 | 0.253 | 2036.062 | 2501.538 | 107.393 | 2500.470 |
| source.readMetadataProperties | 1075 | 6208.722 | 24.735 | 41.915 | 4651.966 | 1528.290 | 4651.025 |
| source.readMetadataRelations | 116 | 59.558 | 4.619 | 5.501 | 59.558 | 2.710 | 59.558 |
| source.readQueryTable | 12120 | 25900.768 | 0.661 | 2038.922 | 5115.760 | 595.423 | 5098.273 |
| source.readQueryType | 16703 | 6677.274 | 0.278 | 921.087 | 3362.268 | 928.720 | 3353.594 |
| source.readRoleRights | 3247 | 2944.358 | 1.569 | 15.481 | 2944.354 | 535.239 | 2944.354 |
| source.resolveLocations | 69 | 0.939 | 0.022 | 0.024 | 0.939 | 0.046 | 0.939 |
| source.resolveMetadataType | 1112 | 126.485 | 0.174 | 5.267 | 126.485 | 28.198 | 125.790 |
| store.apply | 18891 | 223.548 | 0.025 | 0.635 | 223.548 | 58.348 | 223.325 |
| store.assessInputs | 18891 | 3969.810 | 0.376 | 8.885 | 3969.810 | 1132.095 | 3962.529 |
| store.commitMetadata | 10240 | 3188.277 | 0.489 | 15.532 | 3188.277 | 1178.073 | 3188.277 |
| store.commitTarget | 8651 | 4678.171 | 1.282 | 50.455 | 4678.171 | 959.952 | 4665.258 |
| store.publish | 18891 | 9.406 | 0.001 | 0.028 | 9.406 | 2.599 | 9.398 |
| store.reconcileFull | 2 | 102.492 | 54.105 | 54.105 | 102.492 | 0.000 | 48.388 |
| worker.assigned | 12276 | 293280.413 | 108.493 | 5136.865 | 43008.457 | 9311.903 | 42871.025 |
| worker.delivery | 12276 | 1398.364 | 0.175 | 6.666 | 1372.652 | 419.490 | 1371.137 |
| worker.dispatch | 12276 | 12.688 | 0.002 | 0.023 | 12.688 | 3.744 | 12.673 |
| worker.execute | 12276 | 290156.131 | 108.204 | 5135.057 | 42959.659 | 9283.950 | 42822.920 |
| worker.restore | 12276 | 239.465 | 0.049 | 1.357 | 239.465 | 56.267 | 239.272 |
| worker.result | 12276 | 35949.564 | 7.453 | 827.398 | 19167.236 | 5268.945 | 19152.166 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/host | 265 | 1705.460 | 19.925 | 61.042 | 1376.736 | 435.202 | 1376.149 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 2522.418 | 30.577 | 61.149 | 1873.337 | 507.855 | 1872.389 |
| bsp-predefined-values/readCommonModuleFlags/toHost | 265 | 777.151 | 12.449 | 44.783 | 658.271 | 131.216 | 657.859 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 39.807 | 0.497 | 6.916 | 39.434 | 7.859 | 39.381 |
| bsp-user-messages/readCommonModuleFlags/host | 93 | 578.725 | 16.953 | 35.101 | 555.485 | 210.906 | 555.213 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 838.080 | 23.228 | 60.736 | 794.680 | 241.791 | 794.312 |
| bsp-user-messages/readCommonModuleFlags/toHost | 93 | 245.360 | 6.917 | 51.721 | 244.105 | 32.700 | 244.083 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 13.995 | 0.562 | 5.702 | 13.995 | 2.910 | 13.921 |
| common-module-type/readConfiguration/host | 1627 | 19.835 | 0.012 | 7.139 | 19.835 | 11.205 | 19.835 |
| common-module-type/readConfiguration/open | 1627 | 3732.998 | 3.670 | 827.541 | 2166.950 | 1387.166 | 2166.352 |
| common-module-type/readConfiguration/toHost | 1627 | 3668.768 | 3.588 | 827.466 | 2142.048 | 1371.495 | 2141.458 |
| common-module-type/readConfiguration/toWorker | 1627 | 44.396 | 0.055 | 0.923 | 43.514 | 34.413 | 43.506 |
| query-ambiguous-field/readKnownBatch.readQueryTable/host | 6304 | 16227.849 | 0.688 | 2039.021 | 4053.534 | 409.913 | 4049.219 |
| query-ambiguous-field/readKnownBatch.readQueryTable/open | 6304 | 28530.708 | 6.915 | 2042.169 | 13113.821 | 2143.158 | 13085.963 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toHost | 6304 | 11541.765 | 6.229 | 112.586 | 9080.186 | 1719.815 | 9054.802 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toWorker | 6304 | 761.094 | 0.246 | 16.285 | 754.145 | 136.618 | 752.130 |
| query-ambiguous-field/readQueryTable/host | 4767 | 1206.136 | 0.510 | 12.226 | 1206.136 | 211.504 | 1192.307 |
| query-ambiguous-field/readQueryTable/open | 4767 | 7958.557 | 5.132 | 57.029 | 6307.145 | 1068.681 | 6226.568 |
| query-ambiguous-field/readQueryTable/toHost | 4767 | 6186.382 | 4.627 | 56.675 | 5068.497 | 828.922 | 5010.795 |
| query-ambiguous-field/readQueryTable/toWorker | 4767 | 566.040 | 0.215 | 12.862 | 564.479 | 102.087 | 554.614 |
| query-ambiguous-field/readQueryType/host | 4579 | 1519.123 | 0.325 | 585.033 | 1507.411 | 504.818 | 1506.767 |
| query-ambiguous-field/readQueryType/open | 4579 | 8071.855 | 5.240 | 585.762 | 6753.274 | 1375.342 | 6748.833 |
| query-ambiguous-field/readQueryType/toHost | 4579 | 6233.269 | 4.766 | 27.492 | 5241.772 | 878.889 | 5238.144 |
| query-ambiguous-field/readQueryType/toWorker | 4579 | 319.462 | 0.095 | 13.508 | 317.334 | 49.942 | 317.097 |
| query-composite-reference-field-coverage/readQueryTable/host | 8 | 3.248 | 1.035 | 1.035 | 3.248 | 0.000 | 3.248 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 11.761 | 4.085 | 4.085 | 11.761 | 0.329 | 11.761 |
| query-composite-reference-field-coverage/readQueryTable/toHost | 8 | 7.210 | 3.758 | 3.758 | 7.210 | 0.329 | 7.210 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 1.304 | 0.270 | 0.270 | 1.304 | 0.000 | 1.304 |
| query-composite-reference-field-coverage/readQueryType/host | 10229 | 4013.083 | 0.242 | 921.108 | 2109.521 | 730.716 | 2105.827 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 16805.656 | 4.735 | 923.759 | 11057.772 | 2110.030 | 11042.417 |
| query-composite-reference-field-coverage/readQueryType/toHost | 10229 | 12218.235 | 4.350 | 56.412 | 9148.368 | 1433.059 | 9139.485 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10229 | 574.337 | 0.077 | 9.015 | 569.900 | 82.556 | 567.061 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/host | 857 | 710.869 | 0.969 | 99.464 | 704.438 | 412.096 | 701.818 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/open | 857 | 2055.644 | 6.605 | 121.079 | 1940.204 | 743.514 | 1933.861 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toHost | 857 | 1282.840 | 4.978 | 90.642 | 1244.761 | 364.359 | 1241.194 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toWorker | 857 | 61.935 | 0.125 | 3.388 | 61.935 | 10.650 | 61.458 |
| read-attributes-by-reference/readMetadataMembers/host | 16008 | 13328.967 | 0.554 | 437.773 | 10059.182 | 5343.333 | 10029.851 |
| read-attributes-by-reference/readMetadataMembers/open | 16008 | 40979.606 | 7.110 | 439.592 | 22708.229 | 7071.780 | 22622.919 |
| read-attributes-by-reference/readMetadataMembers/toHost | 16008 | 26766.514 | 5.561 | 414.942 | 17092.270 | 3883.500 | 17022.711 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 16008 | 884.125 | 0.086 | 7.429 | 877.695 | 177.506 | 870.336 |
| read-attributes-by-reference/readMetadataOwner/host | 2744 | 2522.098 | 0.263 | 2036.208 | 2519.553 | 111.517 | 2518.451 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 8568.785 | 6.483 | 2045.958 | 6886.119 | 1083.071 | 6871.354 |
| read-attributes-by-reference/readMetadataOwner/toHost | 2744 | 5864.401 | 6.015 | 49.724 | 4441.630 | 976.366 | 4427.891 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 182.285 | 0.072 | 6.757 | 181.624 | 35.235 | 181.161 |
| read-attributes-by-reference/resolveMetadataType/host | 1112 | 138.691 | 0.191 | 5.285 | 138.691 | 30.579 | 137.942 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 2903.271 | 7.021 | 136.013 | 2603.355 | 575.338 | 2588.174 |
| read-attributes-by-reference/resolveMetadataType/toHost | 1112 | 2623.627 | 6.570 | 130.675 | 2352.155 | 519.971 | 2337.973 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 140.953 | 0.083 | 10.291 | 140.901 | 26.143 | 138.414 |
| right-delete/readRoleRights/host | 769 | 935.612 | 1.718 | 15.499 | 935.612 | 169.499 | 935.612 |
| right-delete/readRoleRights/open | 769 | 4832.636 | 13.243 | 28.927 | 4017.408 | 701.556 | 4017.021 |
| right-delete/readRoleRights/toHost | 769 | 3318.672 | 11.011 | 26.336 | 2926.209 | 520.515 | 2925.966 |
| right-delete/readRoleRights/toWorker | 769 | 578.352 | 1.132 | 9.529 | 577.441 | 103.368 | 577.297 |
| right-delete/resolveLocations/host | 37 | 0.753 | 0.028 | 0.033 | 0.753 | 0.056 | 0.753 |
| right-delete/resolveLocations/open | 37 | 155.710 | 12.908 | 17.533 | 127.277 | 6.656 | 127.277 |
| right-delete/resolveLocations/toHost | 37 | 152.151 | 12.854 | 17.480 | 124.140 | 6.495 | 124.140 |
| right-delete/resolveLocations/toWorker | 37 | 2.807 | 0.099 | 1.345 | 2.807 | 0.104 | 2.807 |
| right-interactive-delete/readRoleRights/host | 771 | 684.044 | 1.419 | 2.372 | 684.044 | 115.289 | 684.044 |
| right-interactive-delete/readRoleRights/open | 771 | 4907.462 | 13.632 | 27.341 | 3889.372 | 698.381 | 3888.695 |
| right-interactive-delete/readRoleRights/toHost | 771 | 3680.317 | 11.767 | 25.726 | 3084.700 | 567.004 | 3084.071 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 543.101 | 1.056 | 4.321 | 543.009 | 96.366 | 542.792 |
| right-interactive-delete/resolveLocations/host | 1 | 0.017 | 0.017 | 0.017 | 0.017 | 0.017 | 0.017 |
| right-interactive-delete/resolveLocations/open | 1 | 3.619 | 3.619 | 3.619 | 3.619 | 3.374 | 3.619 |
| right-interactive-delete/resolveLocations/toHost | 1 | 3.541 | 3.541 | 3.541 | 3.541 | 3.296 | 3.541 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.062 | 0.062 | 0.062 | 0.062 | 0.062 | 0.062 |
| right-predefined-data-deletion/readRoleRights/host | 771 | 668.973 | 1.347 | 1.973 | 668.973 | 108.844 | 668.973 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 4757.199 | 12.887 | 32.475 | 3658.712 | 621.761 | 3658.091 |
| right-predefined-data-deletion/readRoleRights/toHost | 771 | 3727.282 | 11.431 | 31.082 | 2968.021 | 512.037 | 2967.662 |
| right-predefined-data-deletion/readRoleRights/toWorker | 771 | 360.944 | 0.687 | 2.054 | 360.944 | 62.886 | 360.640 |
| right-related-role-consistency/listMetadata/host | 271 | 18.508 | 0.088 | 3.808 | 18.508 | 4.344 | 18.508 |
| right-related-role-consistency/listMetadata/open | 271 | 1529.055 | 14.679 | 39.357 | 1348.945 | 92.066 | 1348.287 |
| right-related-role-consistency/listMetadata/toHost | 271 | 1021.476 | 12.679 | 37.067 | 922.452 | 70.081 | 922.290 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 489.071 | 2.404 | 4.953 | 470.734 | 24.446 | 470.185 |
| right-related-role-consistency/readRoleRights/host | 334 | 53.605 | 0.409 | 0.728 | 53.605 | 4.589 | 53.605 |
| right-related-role-consistency/readRoleRights/open | 334 | 4386.546 | 28.308 | 41.044 | 3187.227 | 238.503 | 3185.286 |
| right-related-role-consistency/readRoleRights/toHost | 334 | 1423.295 | 12.720 | 26.484 | 1265.271 | 77.405 | 1265.054 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 2909.646 | 20.796 | 23.434 | 2704.082 | 203.133 | 2702.265 |
| right-related-role-consistency/resolveLocations/host | 31 | 0.902 | 0.037 | 0.170 | 0.902 | 0.000 | 0.902 |
| right-related-role-consistency/resolveLocations/open | 31 | 119.902 | 13.657 | 16.021 | 119.902 | 20.470 | 119.902 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 115.134 | 13.581 | 15.941 | 115.134 | 20.470 | 115.134 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 3.866 | 0.154 | 2.493 | 3.866 | 0.000 | 3.866 |
| right-subordinate-register-update/readMetadataProperties/host | 1075 | 6222.738 | 24.748 | 41.932 | 4662.155 | 1529.256 | 4661.214 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 10134.417 | 30.442 | 44.905 | 6625.530 | 1699.997 | 6623.299 |
| right-subordinate-register-update/readMetadataProperties/toHost | 1075 | 3830.227 | 11.561 | 23.174 | 3325.097 | 574.036 | 3323.748 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 81.453 | 0.082 | 7.068 | 81.192 | 11.592 | 81.047 |
| right-subordinate-register-update/readMetadataRelations/host | 116 | 60.699 | 4.629 | 5.515 | 60.699 | 2.955 | 60.699 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 722.377 | 13.248 | 15.667 | 722.377 | 128.262 | 722.241 |
| right-subordinate-register-update/readMetadataRelations/toHost | 116 | 652.355 | 13.067 | 15.198 | 652.355 | 123.078 | 652.219 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 9.323 | 0.136 | 0.224 | 9.323 | 2.228 | 9.323 |
| right-subordinate-register-update/readRoleRights/host | 602 | 641.371 | 1.723 | 2.375 | 641.371 | 143.931 | 641.371 |
| right-subordinate-register-update/readRoleRights/open | 602 | 3783.286 | 12.290 | 22.857 | 2876.541 | 646.320 | 2876.192 |
| right-subordinate-register-update/readRoleRights/toHost | 602 | 2752.803 | 10.669 | 20.767 | 2228.440 | 501.165 | 2228.215 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 389.112 | 0.906 | 3.081 | 389.112 | 90.760 | 388.901 |
| virtual-table-filters/readQueryType/host | 1895 | 1287.541 | 0.946 | 706.544 | 1259.562 | 472.068 | 1253.524 |
| virtual-table-filters/readQueryType/open | 1895 | 4268.266 | 6.503 | 710.487 | 3920.870 | 859.265 | 3903.404 |
| virtual-table-filters/readQueryType/toHost | 1895 | 2845.505 | 5.520 | 28.956 | 2639.249 | 397.127 | 2628.452 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 135.220 | 0.141 | 4.388 | 135.068 | 16.799 | 134.437 |

## Пакетные чтения

Логические позиции включают попадания в кэш и повторы. Промахи — позиции в отправленных пакетах. Ошибки и отмены считаются по позициям. Открытое ожидание суммируется по конвертам и может перекрываться с работой CPU.

| Вид | Логические | Попадания/повторы | Промахи | Worker → Host | Host → Worker | 1 | 2 | 3+ | Макс. | Ошибки | Отмены | Открыто, мс |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| readQueryTable | 63222 | 55877 | 7345 | 6304 | 6304 | 5599 | 522 | 183 | 26 | 0 | 0 | 28530.708 |
| readMetadataMembers | 2038 | 1001 | 1037 | 857 | 857 | 829 | 8 | 20 | 19 | 0 | 0 | 2055.644 |

## Повторное использование

Подготовлено полей — 517806, отдано позиций — 17045. Гистограмма показывает, сколько ключей встретилось N раз.

Группа, секция и представление · уникальных ключей 888

| N | Ключи |
|---|---|
| 1 | 55 |
| 2 | 62 |
| 3 | 62 |
| 4 | 41 |
| 5 | 22 |
| 6 | 40 |
| 7 | 35 |
| 8 | 28 |
| 9 | 30 |
| 10 | 23 |
| 11 | 27 |
| 12 | 24 |
| 13 | 29 |
| 14 | 24 |
| 15 | 24 |
| 16 | 20 |
| 17 | 22 |
| 18 | 11 |
| 19 | 10 |
| 20 | 15 |
| 21 | 10 |
| 22 | 12 |
| 23 | 13 |
| 24 | 14 |
| 25 | 17 |
| 26 | 10 |
| 27 | 10 |
| 28 | 10 |
| 29 | 13 |
| 30 | 8 |
| 31 | 8 |
| 32 | 7 |
| 33 | 3 |
| 34 | 9 |
| 35 | 8 |
| 36 | 7 |
| 37 | 7 |
| 38 | 2 |
| 39 | 4 |
| 40 | 4 |
| 41 | 2 |
| 42 | 2 |
| 43 | 5 |
| 44 | 2 |
| 45 | 1 |
| 46 | 3 |
| 47 | 5 |
| 48 | 4 |
| 49 | 4 |
| 50 | 1 |
| 51 | 7 |
| 52 | 2 |
| 53 | 2 |
| 54 | 2 |
| 55 | 3 |
| 56 | 3 |
| 57 | 5 |
| 59 | 1 |
| 60 | 1 |
| 62 | 1 |
| 64 | 3 |
| 65 | 3 |
| 66 | 3 |
| 67 | 2 |
| 69 | 3 |
| 70 | 5 |
| 71 | 1 |
| 72 | 1 |
| 73 | 2 |
| 74 | 1 |
| 75 | 2 |
| 76 | 1 |
| 77 | 1 |
| 78 | 1 |
| 80 | 2 |
| 81 | 1 |
| 83 | 2 |
| 84 | 3 |
| 85 | 1 |
| 93 | 1 |
| 95 | 1 |
| 96 | 1 |
| 98 | 2 |
| 99 | 2 |
| 100 | 1 |
| 108 | 1 |
| 109 | 1 |
| 123 | 1 |
| 135 | 1 |
| 154 | 1 |
| 166 | 1 |

Слои composeQueryTables · уникальных ключей 83

| N | Ключи |
|---|---|
| 1 | 10 |
| 2 | 2 |
| 3 | 2 |
| 4 | 3 |
| 6 | 4 |
| 7 | 1 |
| 8 | 1 |
| 9 | 1 |
| 10 | 2 |
| 11 | 1 |
| 12 | 1 |
| 14 | 1 |
| 15 | 3 |
| 16 | 3 |
| 18 | 1 |
| 19 | 3 |
| 20 | 2 |
| 24 | 1 |
| 25 | 1 |
| 26 | 1 |
| 28 | 1 |
| 29 | 1 |
| 31 | 1 |
| 33 | 1 |
| 36 | 2 |
| 37 | 1 |
| 38 | 1 |
| 40 | 1 |
| 41 | 1 |
| 42 | 1 |
| 43 | 2 |
| 45 | 2 |
| 49 | 1 |
| 54 | 1 |
| 56 | 1 |
| 60 | 1 |
| 61 | 1 |
| 67 | 1 |
| 72 | 1 |
| 73 | 1 |
| 83 | 3 |
| 93 | 1 |
| 98 | 1 |
| 101 | 1 |
| 107 | 1 |
| 110 | 1 |
| 115 | 1 |
| 116 | 1 |
| 130 | 2 |
| 155 | 1 |
| 173 | 1 |
| 180 | 1 |
| 299 | 1 |

| Счётчик | Число |
|---|---|
| acceptIO | 0 |
| bsl.backlog | 688 |
| bsl.fast | 8651 |
| groups | 18891 |
| inventoryRetry | 0 |
| logical.readMetadataMembers | 2038 |
| logical.readQueryTable | 63222 |
| observed | 12276 |
| query.bypass | 98 |
| query.cached | 10930 |
| query.loader | 0 |
| query.reread | 0 |
| query.rereadTypes | 0 |
| query.shared | 2 |
| query.sharedTypes | 0 |
| related.full | 167 |
| related.reuseRequested | 167 |
| related.sameAsCurrent | 167 |
| retryPairs | 0 |
| rights.cached | 935 |
| rights.extensionIndex | 1 |
| rights.first | 1 |
| rights.loader | 0 |
| rights.reuse | 933 |
| rights.shared | 0 |
| subordinate.objectKinds | 602 |
| subordinate.objects | 366576 |

## CPU и память

Задержка цикла Host p95 / максимум — 27.001 / 467.141 мс. Наблюдаемый пик heap Host / RSS процесса — 2013.303 / 3860.738 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Dispatcher · всего 8187, Code Style 108, датчики 16

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/dispatcher:dispatch@128 | 82 |
| workers/dispatcher:<anonymous>@190 | 8 |
| core/kindQueues:take@28 | 4 |
| core/kindQueues:add@14 | 3 |
| workers/dispatcher:reply@66 | 3 |
| core/kindQueues:canAdmit@51 | 2 |
| workers/dispatcher:<anonymous>@335 | 2 |
| workers/dispatcher:<anonymous>@353 | 2 |
| workers/dispatcher:<anonymous>@142 | 1 |
| workers/dispatcher:<anonymous>@102 | 1 |

### Host · всего 8124, Code Style 3260, датчики 65

| Функция и строка сборки | Сэмплы |
|---|---|
| core/metadata/roleRights:selectByName@854 | 320 |
| sources/freshness/inputGroups:add@15811 | 288 |
| core/store/contracts:pairKey@16691 | 118 |
| core/metadata/roleRights:<anonymous>@868 | 100 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@36536 | 96 |
| sources/metadata/metadataInventory:candidateIdentity@35070 | 91 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@35291 | 70 |
| sources/metadata/composition/metadataComposition:prepare@35544 | 55 |
| sources/freshness/inputs:resolve@5119 | 50 |
| sources/metadata/metadataSource:read@39002 | 46 |
| execution/engine:checkTarget@16446 | 42 |
| core/metadata/metadataPropertyKeys:itemPath@36015 | 41 |
| sources/project/projectSource:excludedDirectory@3902 | 37 |
| core/settings:effectiveRule@4494 | 37 |
| sources/metadata/composition/metadataComposition:lookup@35384 | 36 |
| core/store/results:<anonymous>@20889 | 36 |
| sources/metadata/composition/metadataComposition:readGroup@35630 | 34 |
| cache/internal:getOrCreate@4865 | 31 |
| core/store/resultCoverage:unitKey@20644 | 31 |
| core/store/results:sameShape@20871 | 31 |
| sources/metadata/metadataObjectSource:<anonymous>@37444 | 29 |
| sources/project/projectSource:<anonymous>@3998 | 27 |
| sources/bsl/bslSource:walk2@26689 | 27 |
| sources/metadata/metadataObjectSource:members@37423 | 27 |
| core/store/freshness:sequence@19448 | 23 |

### Worker1 · всего 8241, Code Style 1614, датчики 13

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11769 | 185 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 154 |
| core/freezeSnapshot:freezeSnapshot@4113 | 117 |
| ruleApi/metadataApi:remember@10099 | 114 |
| ruleApi/roleRightsResult:rightKey@9751 | 80 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 71 |
| analysis/bsl/tokenize:tokenize@4155 | 61 |
| analysis/bsl/tokenize:emit@4161 | 54 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 49 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 35 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 33 |
| workers/workerTransport:post@11801 | 32 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 23 |
| execution/normalizeIssues:normalizeIssues@10393 | 20 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 19 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 18 |
| execution/targetRunner:runTarget@10498 | 16 |
| ruleApi/roleRightsResult:candidateKey@9748 | 16 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 15 |
| analysis/sdbl/resolution/resolveQuerySelect:condition@8583 | 13 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 12 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 12 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8280 | 12 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 12 |

### Worker2 · всего 8266, Code Style 1732, датчики 13

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 196 |
| workers/workerTransport:get isCancellationRequested@11769 | 193 |
| core/freezeSnapshot:freezeSnapshot@4113 | 121 |
| ruleApi/metadataApi:remember@10099 | 111 |
| ruleApi/roleRightsResult:rightKey@9751 | 93 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 84 |
| analysis/bsl/tokenize:emit@4161 | 71 |
| analysis/bsl/tokenize:tokenize@4155 | 58 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 52 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 42 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 33 |
| workers/workerTransport:post@11801 | 30 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 24 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 22 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 19 |
| cache/internal:getOrCreate@4459 | 17 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 16 |
| execution/normalizeIssues:normalizeIssues@10393 | 16 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 16 |
| ruleApi/roleRightsResult:candidateKey@9748 | 13 |
| analysis/sdbl/resolution/resolveQueryFields:directScopeSignature@7859 | 13 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 12 |
| analysis/sdbl/values/queryFieldPath:queryPathStep@6350 | 12 |
| execution/targetRunner:checkCancellation@10609 | 11 |

### Worker3 · всего 8261, Code Style 1758, датчики 13

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 204 |
| workers/workerTransport:get isCancellationRequested@11769 | 155 |
| ruleApi/metadataApi:remember@10099 | 147 |
| core/freezeSnapshot:freezeSnapshot@4113 | 119 |
| ruleApi/roleRightsResult:rightKey@9751 | 96 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 83 |
| analysis/bsl/tokenize:tokenize@4155 | 54 |
| analysis/bsl/tokenize:emit@4161 | 47 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 41 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 37 |
| workers/workerTransport:post@11801 | 37 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 33 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 30 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 26 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 23 |
| execution/targetRunner:runTarget@10498 | 21 |
| ruleApi/roleRightsResult:candidateKey@9748 | 20 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 19 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 18 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 16 |
| analysis/sdbl/queryMetadata:remember@6558 | 13 |
| execution/targetRunner:assertActive@10604 | 13 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 13 |
| analysis/sdbl/syntax/extractQueryLiterals:sourcePosition@5579 | 13 |
| execution/normalizeIssues:normalizeIssues@10393 | 12 |

### Worker4 · всего 8249, Code Style 1753, датчики 14

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 180 |
| workers/workerTransport:get isCancellationRequested@11769 | 177 |
| ruleApi/metadataApi:remember@10099 | 106 |
| core/freezeSnapshot:freezeSnapshot@4113 | 105 |
| ruleApi/roleRightsResult:rightKey@9751 | 92 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 89 |
| analysis/bsl/tokenize:emit@4161 | 81 |
| analysis/bsl/tokenize:tokenize@4155 | 75 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 59 |
| workers/workerTransport:post@11801 | 42 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 34 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 30 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 29 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 25 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 25 |
| execution/normalizeIssues:normalizeIssues@10393 | 23 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 20 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 19 |
| ruleApi/roleRightsResult:candidateKey@9748 | 19 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 19 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 15 |
| execution/targetRunner:assertActive@10604 | 15 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 14 |
| execution/targetRunner:runTarget@10498 | 13 |
| execution/targetRunner:checkCancellation@10609 | 13 |

### Worker5 · всего 8311, Code Style 1898, датчики 12

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11769 | 169 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 168 |
| ruleApi/metadataApi:remember@10099 | 145 |
| core/freezeSnapshot:freezeSnapshot@4113 | 144 |
| ruleApi/roleRightsResult:rightKey@9751 | 89 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 85 |
| analysis/bsl/tokenize:tokenize@4155 | 58 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 58 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 58 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 52 |
| analysis/bsl/tokenize:emit@4161 | 46 |
| workers/workerTransport:post@11801 | 41 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 34 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 27 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 24 |
| ruleApi/roleRightsResult:candidateKey@9748 | 23 |
| execution/targetRunner:runTarget@10498 | 22 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 19 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 17 |
| analysis/sdbl/resolution/resolveQueryFields:canProvide@8144 | 16 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 16 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 14 |
| analysis/bsl/analyzeBsl:parseBodies@4300 | 12 |
| analysis/sdbl/queryMetadata:remember@6558 | 12 |

### Worker6 · всего 8267, Code Style 1897, датчики 10

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 205 |
| workers/workerTransport:get isCancellationRequested@11769 | 187 |
| core/freezeSnapshot:freezeSnapshot@4113 | 150 |
| ruleApi/metadataApi:remember@10099 | 139 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 91 |
| ruleApi/roleRightsResult:rightKey@9751 | 83 |
| analysis/bsl/tokenize:tokenize@4155 | 71 |
| analysis/bsl/tokenize:emit@4161 | 62 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 55 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 38 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 36 |
| workers/workerTransport:post@11801 | 33 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 33 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 32 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 24 |
| execution/normalizeIssues:normalizeIssues@10393 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 22 |
| ruleApi/roleRightsResult:candidateKey@9748 | 20 |
| execution/targetRunner:runTarget@10498 | 17 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 15 |
| execution/targetRunner:checkCancellation@10609 | 14 |
| ruleApi/metadataApiMembers:readOwner@9481 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:confirmedSources@8092 | 14 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 13 |

### Worker7 · всего 8234, Code Style 1725, датчики 15

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 178 |
| workers/workerTransport:get isCancellationRequested@11769 | 172 |
| ruleApi/metadataApi:remember@10099 | 149 |
| core/freezeSnapshot:freezeSnapshot@4113 | 143 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 77 |
| ruleApi/roleRightsResult:rightKey@9751 | 75 |
| analysis/bsl/tokenize:tokenize@4155 | 64 |
| analysis/bsl/tokenize:emit@4161 | 58 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 42 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 27 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 27 |
| workers/workerTransport:post@11801 | 27 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 27 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 25 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 24 |
| execution/normalizeIssues:normalizeIssues@10393 | 22 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 21 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 18 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 18 |
| ruleApi/roleRightsResult:candidateKey@9748 | 17 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 14 |
| analysis/sdbl/queryMetadata:remember@6558 | 13 |
| execution/targetRunner:checkCancellation@10609 | 13 |
| analysis/sdbl/values/queryFieldPath:include@6433 | 13 |
| analysis/sdbl/resolution/resolveQueryFields:rebaseDirectField@7876 | 12 |

### Worker8 · всего 8260, Code Style 1713, датчики 10

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 191 |
| workers/workerTransport:get isCancellationRequested@11769 | 179 |
| ruleApi/metadataApi:remember@10099 | 104 |
| core/freezeSnapshot:freezeSnapshot@4113 | 102 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 93 |
| ruleApi/roleRightsResult:rightKey@9751 | 71 |
| analysis/bsl/tokenize:tokenize@4155 | 69 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 60 |
| analysis/bsl/tokenize:emit@4161 | 52 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 35 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 33 |
| workers/workerTransport:post@11801 | 31 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 29 |
| execution/normalizeIssues:normalizeIssues@10393 | 23 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 22 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 22 |
| ruleApi/roleRightsResult:candidateKey@9748 | 21 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 20 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 17 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 15 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 14 |
| execution/targetRunner:runTarget@10498 | 14 |
| cache/internal:getOrCreate@4459 | 12 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 11 |
