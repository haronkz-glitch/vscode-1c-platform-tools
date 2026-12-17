# Горячий профиль УТ · detailed

Полный анализ — **48.180 с**. События commit с непустыми issueBuckets не было.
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

Отпечатки #80 · правила — совпали, настройки — совпали. Происхождение снимка УТ — не подтверждено.

## Условия

2026-12-17T20:21:57.696Z · ut74 · SHA `e4fef27a55d71447709671fc97fe9fb34dcca2cb`

Стенд `c3e00ca259fbf324af5170b1156f95eb43e227e8bb2ae8b232eba09f4d204b25`

Правила `d4ad88638df2600fc9e6ad124e084819cc8bb27a1869ac68be29584b93546ae4`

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

Отпечаток диагностической сборки `8c18935d7bb4b4fd5648f4e5ad9bd683d15e0532d6369eab0d3633fedebfb9e5`.

## Доставка, окно и завершение

Маршрут #80 подтверждён. Прямой обмен данными: Worker↔Host, результат: Worker→Host. Назначения через диспетчер: 12276, прямые назначения: 0, порции BSL: 541, ответы на промежуточном порту: 0.

Сопоставлено физических пересылок · запросы 55266, ответы с порта Host 55266, результаты 12276. Полных пар запрос–ответ — 55266.

Наблюдавшиеся лимиты допуска — 12, зарегистрированных перед стартом горячего прохода — 8, пик зарегистрированных доступных диспетчеру Worker — 8, пик занятых мест — 12.

| Событие от начала прохода | мс |
|---|---|
| inventoryDone | 47561.014 |
| producerEnd | 47561.066 |
| resultSent | 47660.279 |
| resultCallback | 47660.460 |
| acceptEnd | 47670.136 |
| release | 47670.215 |
| workerFree | 47660.516 |
| drainAccepted | 47670.327 |
| producerDrained | 47670.347 |
| routesSettled | 47874.731 |
| scanReturned | 48179.965 |
| releaseObserved | 47670.215 |

release учитывает выпуски до возврата scanProject. releaseObserved включает наблюдённые поздние выпуски. После возврата зафиксировано 0 выпусков, без отметки выпуска осталось 0 допущенных операций.

### Совместные состояния

Строки разбивают шкалу на непересекающиеся участки. Активность отмечает границы исполнения в Worker. Свободный Worker доступен диспетчеру для нового назначения. Между окончанием вычисления и освобождением Worker может оставаться назначенным. Полное окно допуска не мешает назначать уже готовые задания. Входящие описания входят в занятые места только после допуска.

| Активных | Свободных | Мест занято | Полное окно | Готовая работа | Входящий запас | мс |
|---|---|---|---|---|---|---|
| 0 | 0 | 11 | false | false | true | 0.004 |
| 0 | 0 | 11 | false | true | true | 0.007 |
| 0 | 0 | 12 | true | false | false | 2.195 |
| 0 | 0 | 12 | true | false | true | 1.118 |
| 0 | 0 | 12 | true | true | false | 2.990 |
| 0 | 0 | 12 | true | true | true | 2.058 |
| 0 | 1 | 11 | false | false | true | 0.020 |
| 0 | 1 | 12 | true | false | false | 11.218 |
| 0 | 1 | 12 | true | false | true | 4.160 |
| 0 | 1 | 12 | true | true | false | 0.031 |
| 0 | 1 | 12 | true | true | true | 0.029 |
| 0 | 1 | 7 | false | false | false | 0.078 |
| 0 | 1 | 8 | false | false | false | 0.292 |
| 0 | 2 | 11 | false | false | true | 0.037 |
| 0 | 2 | 12 | true | false | false | 15.589 |
| 0 | 2 | 12 | true | false | true | 7.638 |
| 0 | 2 | 12 | true | true | false | 0.009 |
| 0 | 2 | 12 | true | true | true | 0.005 |
| 0 | 2 | 6 | false | false | false | 0.040 |
| 0 | 2 | 7 | false | false | false | 0.446 |
| 0 | 3 | 11 | false | false | true | 0.044 |
| 0 | 3 | 12 | true | false | false | 26.399 |
| 0 | 3 | 12 | true | false | true | 9.480 |
| 0 | 3 | 12 | true | true | false | 0.030 |
| 0 | 3 | 12 | true | true | true | 0.009 |
| 0 | 3 | 5 | false | false | false | 0.056 |
| 0 | 3 | 6 | false | false | false | 0.345 |
| 0 | 4 | 11 | false | false | true | 0.060 |
| 0 | 4 | 12 | true | false | false | 37.353 |
| 0 | 4 | 12 | true | false | true | 8.550 |
| 0 | 4 | 12 | true | true | false | 0.034 |
| 0 | 4 | 12 | true | true | true | 0.012 |
| 0 | 4 | 4 | false | false | false | 0.044 |
| 0 | 4 | 5 | false | false | false | 0.268 |
| 0 | 5 | 11 | false | false | true | 0.078 |
| 0 | 5 | 12 | true | false | false | 43.089 |
| 0 | 5 | 12 | true | false | true | 13.758 |
| 0 | 5 | 12 | true | true | false | 0.050 |
| 0 | 5 | 12 | true | true | true | 0.022 |
| 0 | 5 | 3 | false | false | false | 0.136 |
| 0 | 5 | 4 | false | false | false | 0.490 |
| 0 | 6 | 11 | false | false | true | 0.081 |
| 0 | 6 | 12 | true | false | false | 70.540 |
| 0 | 6 | 12 | true | false | true | 17.555 |
| 0 | 6 | 12 | true | true | false | 0.083 |
| 0 | 6 | 12 | true | true | true | 0.038 |
| 0 | 6 | 2 | false | false | false | 0.527 |
| 0 | 6 | 3 | false | false | false | 0.763 |
| 0 | 7 | 1 | false | false | false | 7.775 |
| 0 | 7 | 1 | false | false | true | 0.063 |
| 0 | 7 | 10 | false | false | true | 0.005 |
| 0 | 7 | 11 | false | false | true | 0.377 |
| 0 | 7 | 12 | true | false | false | 97.244 |
| 0 | 7 | 12 | true | false | true | 256.127 |
| 0 | 7 | 12 | true | true | false | 0.158 |
| 0 | 7 | 12 | true | true | true | 0.106 |
| 0 | 7 | 2 | false | false | false | 16.164 |
| 0 | 7 | 2 | false | false | true | 0.020 |
| 0 | 7 | 3 | false | false | true | 0.006 |
| 0 | 7 | 4 | false | false | true | 0.004 |
| 0 | 7 | 5 | false | false | true | 0.006 |
| 0 | 7 | 6 | false | false | true | 0.005 |
| 0 | 7 | 7 | false | false | true | 0.005 |
| 0 | 7 | 8 | false | false | true | 0.004 |
| 0 | 7 | 9 | false | false | true | 0.005 |
| 0 | 8 | 0 | false | false | false | 617.642 |
| 0 | 8 | 0 | false | false | true | 0.573 |
| 0 | 8 | 1 | false | false | false | 406.380 |
| 0 | 8 | 1 | false | false | true | 0.219 |
| 0 | 8 | 10 | false | false | true | 0.041 |
| 0 | 8 | 11 | false | false | true | 0.273 |
| 0 | 8 | 12 | true | false | false | 215.527 |
| 0 | 8 | 12 | true | false | true | 21.607 |
| 0 | 8 | 12 | true | true | false | 0.284 |
| 0 | 8 | 12 | true | true | true | 0.219 |
| 0 | 8 | 2 | false | false | true | 0.089 |
| 0 | 8 | 3 | false | false | true | 0.044 |
| 0 | 8 | 4 | false | false | true | 0.038 |
| 0 | 8 | 5 | false | false | true | 0.054 |
| 0 | 8 | 6 | false | false | true | 0.039 |
| 0 | 8 | 7 | false | false | true | 0.039 |
| 0 | 8 | 8 | false | false | true | 0.039 |
| 0 | 8 | 9 | false | false | true | 0.047 |
| 1 | 0 | 10 | false | true | false | 0.078 |
| 1 | 0 | 11 | false | false | true | 0.008 |
| 1 | 0 | 11 | false | true | true | 0.009 |
| 1 | 0 | 12 | true | false | false | 4.319 |
| 1 | 0 | 12 | true | false | true | 7.509 |
| 1 | 0 | 12 | true | true | false | 2.753 |
| 1 | 0 | 12 | true | true | true | 18.054 |
| 1 | 0 | 8 | false | false | false | 0.165 |
| 1 | 1 | 10 | false | true | false | 0.002 |
| 1 | 1 | 11 | false | false | false | 0.086 |
| 1 | 1 | 11 | false | false | true | 0.042 |
| 1 | 1 | 12 | true | false | false | 4.936 |
| 1 | 1 | 12 | true | false | true | 22.295 |
| 1 | 1 | 12 | true | true | false | 0.030 |
| 1 | 1 | 12 | true | true | true | 0.157 |
| 1 | 1 | 7 | false | false | false | 49.609 |
| 1 | 1 | 8 | false | false | false | 21.367 |
| 1 | 2 | 10 | false | false | false | 0.590 |
| 1 | 2 | 11 | false | false | false | 1.732 |
| 1 | 2 | 11 | false | false | true | 0.035 |
| 1 | 2 | 11 | false | true | false | 0.006 |
| 1 | 2 | 12 | true | false | false | 13.673 |
| 1 | 2 | 12 | true | false | true | 29.715 |
| 1 | 2 | 12 | true | true | false | 0.039 |
| 1 | 2 | 12 | true | true | true | 0.050 |
| 1 | 2 | 6 | false | false | false | 2.964 |
| 1 | 2 | 7 | false | false | false | 4.387 |
| 1 | 3 | 10 | false | false | false | 3.243 |
| 1 | 3 | 10 | false | true | false | 0.025 |
| 1 | 3 | 11 | false | false | false | 4.010 |
| 1 | 3 | 11 | false | false | true | 0.048 |
| 1 | 3 | 11 | false | true | false | 0.005 |
| 1 | 3 | 12 | true | false | false | 15.270 |
| 1 | 3 | 12 | true | false | true | 38.454 |
| 1 | 3 | 12 | true | true | false | 0.042 |
| 1 | 3 | 12 | true | true | true | 0.054 |
| 1 | 3 | 5 | false | false | false | 1.203 |
| 1 | 3 | 6 | false | false | false | 3.928 |
| 1 | 3 | 9 | false | false | false | 0.508 |
| 1 | 4 | 10 | false | false | false | 1.668 |
| 1 | 4 | 11 | false | false | true | 0.066 |
| 1 | 4 | 12 | true | false | false | 21.968 |
| 1 | 4 | 12 | true | false | true | 54.052 |
| 1 | 4 | 12 | true | true | false | 0.078 |
| 1 | 4 | 12 | true | true | true | 0.095 |
| 1 | 4 | 4 | false | false | false | 1.334 |
| 1 | 4 | 5 | false | false | false | 4.187 |
| 1 | 4 | 9 | false | false | false | 1.229 |
| 1 | 4 | 9 | false | true | false | 0.024 |
| 1 | 5 | 11 | false | false | true | 0.070 |
| 1 | 5 | 12 | true | false | false | 22.969 |
| 1 | 5 | 12 | true | false | true | 62.406 |
| 1 | 5 | 12 | true | true | false | 0.111 |
| 1 | 5 | 12 | true | true | true | 0.159 |
| 1 | 5 | 3 | false | false | false | 4.080 |
| 1 | 5 | 4 | false | false | false | 12.634 |
| 1 | 6 | 10 | false | false | true | 0.004 |
| 1 | 6 | 11 | false | false | true | 0.086 |
| 1 | 6 | 12 | true | false | false | 43.531 |
| 1 | 6 | 12 | true | false | true | 134.191 |
| 1 | 6 | 12 | true | true | false | 0.147 |
| 1 | 6 | 12 | true | true | true | 0.296 |
| 1 | 6 | 2 | false | false | false | 31.438 |
| 1 | 6 | 2 | false | false | true | 0.063 |
| 1 | 6 | 3 | false | false | false | 22.370 |
| 1 | 6 | 3 | false | false | true | 0.025 |
| 1 | 6 | 4 | false | false | true | 0.007 |
| 1 | 6 | 5 | false | false | true | 0.005 |
| 1 | 6 | 6 | false | false | true | 0.004 |
| 1 | 6 | 7 | false | false | true | 0.004 |
| 1 | 6 | 8 | false | false | true | 0.006 |
| 1 | 6 | 9 | false | false | true | 0.005 |
| 1 | 7 | 1 | false | false | false | 513.877 |
| 1 | 7 | 1 | false | false | true | 1.102 |
| 1 | 7 | 10 | false | false | true | 0.084 |
| 1 | 7 | 11 | false | false | true | 0.683 |
| 1 | 7 | 12 | true | false | false | 25.231 |
| 1 | 7 | 12 | true | false | true | 538.832 |
| 1 | 7 | 12 | true | true | false | 0.143 |
| 1 | 7 | 12 | true | true | true | 0.687 |
| 1 | 7 | 2 | false | false | false | 54.193 |
| 1 | 7 | 2 | false | false | true | 0.392 |
| 1 | 7 | 3 | false | false | true | 0.111 |
| 1 | 7 | 4 | false | false | true | 0.084 |
| 1 | 7 | 5 | false | false | true | 0.110 |
| 1 | 7 | 6 | false | false | true | 0.084 |
| 1 | 7 | 7 | false | false | true | 0.082 |
| 1 | 7 | 8 | false | false | true | 0.080 |
| 1 | 7 | 9 | false | false | true | 0.106 |
| 2 | 0 | 10 | false | false | false | 0.115 |
| 2 | 0 | 10 | false | true | false | 1.309 |
| 2 | 0 | 11 | false | false | false | 0.084 |
| 2 | 0 | 11 | false | false | true | 0.038 |
| 2 | 0 | 11 | false | true | false | 0.122 |
| 2 | 0 | 11 | false | true | true | 0.109 |
| 2 | 0 | 12 | true | false | false | 4.057 |
| 2 | 0 | 12 | true | false | true | 21.720 |
| 2 | 0 | 12 | true | true | false | 3.588 |
| 2 | 0 | 12 | true | true | true | 43.201 |
| 2 | 0 | 8 | false | false | false | 0.929 |
| 2 | 0 | 9 | false | false | false | 1.486 |
| 2 | 0 | 9 | false | true | false | 0.697 |
| 2 | 1 | 10 | false | false | false | 0.629 |
| 2 | 1 | 10 | false | true | false | 0.009 |
| 2 | 1 | 11 | false | false | false | 0.353 |
| 2 | 1 | 11 | false | false | true | 0.048 |
| 2 | 1 | 11 | false | true | false | 0.004 |
| 2 | 1 | 12 | true | false | false | 5.146 |
| 2 | 1 | 12 | true | false | true | 35.444 |
| 2 | 1 | 12 | true | true | false | 0.053 |
| 2 | 1 | 12 | true | true | true | 0.359 |
| 2 | 1 | 7 | false | false | false | 3.887 |
| 2 | 1 | 8 | false | false | false | 5.672 |
| 2 | 1 | 8 | false | true | false | 0.004 |
| 2 | 1 | 9 | false | false | false | 0.382 |
| 2 | 1 | 9 | false | true | false | 0.033 |
| 2 | 2 | 10 | false | false | false | 1.166 |
| 2 | 2 | 10 | false | true | false | 0.019 |
| 2 | 2 | 11 | false | false | false | 1.009 |
| 2 | 2 | 11 | false | false | true | 0.067 |
| 2 | 2 | 11 | false | true | false | 0.003 |
| 2 | 2 | 12 | true | false | false | 9.167 |
| 2 | 2 | 12 | true | false | true | 54.312 |
| 2 | 2 | 12 | true | true | false | 0.012 |
| 2 | 2 | 12 | true | true | true | 0.097 |
| 2 | 2 | 6 | false | false | false | 1.160 |
| 2 | 2 | 7 | false | false | false | 1.466 |
| 2 | 2 | 9 | false | false | false | 0.619 |
| 2 | 3 | 10 | false | false | false | 1.018 |
| 2 | 3 | 10 | false | true | false | 0.004 |
| 2 | 3 | 11 | false | false | false | 0.258 |
| 2 | 3 | 11 | false | false | true | 0.076 |
| 2 | 3 | 12 | true | false | false | 14.061 |
| 2 | 3 | 12 | true | false | true | 65.711 |
| 2 | 3 | 12 | true | true | false | 0.038 |
| 2 | 3 | 12 | true | true | true | 0.138 |
| 2 | 3 | 5 | false | false | false | 2.521 |
| 2 | 3 | 6 | false | false | false | 9.792 |
| 2 | 3 | 7 | false | false | false | 0.143 |
| 2 | 3 | 9 | false | false | false | 0.933 |
| 2 | 3 | 9 | false | true | false | 0.022 |
| 2 | 4 | 11 | false | false | true | 0.085 |
| 2 | 4 | 12 | true | false | false | 15.671 |
| 2 | 4 | 12 | true | false | true | 104.201 |
| 2 | 4 | 12 | true | true | false | 0.045 |
| 2 | 4 | 12 | true | true | true | 0.165 |
| 2 | 4 | 4 | false | false | false | 12.424 |
| 2 | 4 | 5 | false | false | false | 15.358 |
| 2 | 4 | 5 | false | true | false | 0.005 |
| 2 | 4 | 6 | false | false | false | 0.348 |
| 2 | 5 | 10 | false | false | true | 0.004 |
| 2 | 5 | 11 | false | false | true | 0.117 |
| 2 | 5 | 12 | true | false | false | 43.131 |
| 2 | 5 | 12 | true | false | true | 145.815 |
| 2 | 5 | 12 | true | true | false | 0.068 |
| 2 | 5 | 12 | true | true | true | 0.398 |
| 2 | 5 | 3 | false | false | false | 52.731 |
| 2 | 5 | 3 | false | false | true | 0.039 |
| 2 | 5 | 4 | false | false | false | 21.980 |
| 2 | 5 | 4 | false | false | true | 0.015 |
| 2 | 5 | 5 | false | false | true | 0.005 |
| 2 | 5 | 6 | false | false | true | 0.005 |
| 2 | 5 | 7 | false | false | true | 0.003 |
| 2 | 5 | 8 | false | false | true | 0.004 |
| 2 | 5 | 9 | false | false | true | 0.004 |
| 2 | 6 | 10 | false | false | true | 0.060 |
| 2 | 6 | 11 | false | false | true | 0.130 |
| 2 | 6 | 12 | true | false | false | 13.653 |
| 2 | 6 | 12 | true | false | true | 109.710 |
| 2 | 6 | 12 | true | true | false | 0.068 |
| 2 | 6 | 12 | true | true | true | 0.763 |
| 2 | 6 | 2 | false | false | false | 348.218 |
| 2 | 6 | 2 | false | false | true | 0.739 |
| 2 | 6 | 3 | false | false | false | 78.330 |
| 2 | 6 | 3 | false | false | true | 0.259 |
| 2 | 6 | 4 | false | false | true | 0.075 |
| 2 | 6 | 5 | false | false | true | 0.064 |
| 2 | 6 | 6 | false | false | true | 0.068 |
| 2 | 6 | 7 | false | false | true | 0.056 |
| 2 | 6 | 8 | false | false | true | 0.080 |
| 2 | 6 | 9 | false | false | true | 0.057 |
| 3 | 0 | 10 | false | false | false | 1.447 |
| 3 | 0 | 10 | false | true | false | 6.707 |
| 3 | 0 | 11 | false | false | false | 0.328 |
| 3 | 0 | 11 | false | false | true | 0.055 |
| 3 | 0 | 11 | false | true | false | 4.445 |
| 3 | 0 | 11 | false | true | true | 0.137 |
| 3 | 0 | 12 | true | false | false | 3.884 |
| 3 | 0 | 12 | true | false | true | 37.829 |
| 3 | 0 | 12 | true | true | false | 5.661 |
| 3 | 0 | 12 | true | true | true | 82.203 |
| 3 | 0 | 8 | false | false | false | 0.769 |
| 3 | 0 | 9 | false | false | false | 3.386 |
| 3 | 0 | 9 | false | true | false | 3.438 |
| 3 | 1 | 10 | false | false | false | 0.880 |
| 3 | 1 | 10 | false | true | false | 0.073 |
| 3 | 1 | 11 | false | false | false | 0.417 |
| 3 | 1 | 11 | false | false | true | 0.060 |
| 3 | 1 | 11 | false | true | false | 0.049 |
| 3 | 1 | 12 | true | false | false | 4.143 |
| 3 | 1 | 12 | true | false | true | 51.593 |
| 3 | 1 | 12 | true | true | false | 0.060 |
| 3 | 1 | 12 | true | true | true | 0.687 |
| 3 | 1 | 7 | false | false | false | 4.497 |
| 3 | 1 | 8 | false | false | false | 2.819 |
| 3 | 1 | 9 | false | false | false | 1.921 |
| 3 | 1 | 9 | false | true | false | 0.037 |
| 3 | 2 | 10 | false | false | false | 0.098 |
| 3 | 2 | 10 | false | true | false | 0.002 |
| 3 | 2 | 11 | false | false | false | 0.113 |
| 3 | 2 | 11 | false | false | true | 0.077 |
| 3 | 2 | 12 | true | false | false | 3.697 |
| 3 | 2 | 12 | true | false | true | 68.697 |
| 3 | 2 | 12 | true | true | false | 0.015 |
| 3 | 2 | 12 | true | true | true | 0.180 |
| 3 | 2 | 6 | false | false | false | 4.680 |
| 3 | 2 | 7 | false | false | false | 7.057 |
| 3 | 2 | 7 | false | true | false | 0.005 |
| 3 | 2 | 8 | false | false | false | 1.028 |
| 3 | 2 | 8 | false | true | false | 0.004 |
| 3 | 2 | 9 | false | false | false | 1.498 |
| 3 | 2 | 9 | false | true | false | 0.017 |
| 3 | 3 | 11 | false | false | true | 0.097 |
| 3 | 3 | 12 | true | false | false | 5.324 |
| 3 | 3 | 12 | true | false | true | 108.987 |
| 3 | 3 | 12 | true | true | false | 0.020 |
| 3 | 3 | 12 | true | true | true | 0.385 |
| 3 | 3 | 5 | false | false | false | 12.290 |
| 3 | 3 | 6 | false | false | false | 13.250 |
| 3 | 3 | 7 | false | false | false | 0.534 |
| 3 | 3 | 7 | false | true | false | 0.008 |
| 3 | 3 | 8 | false | false | false | 0.614 |
| 3 | 4 | 11 | false | false | true | 0.086 |
| 3 | 4 | 12 | true | false | false | 8.004 |
| 3 | 4 | 12 | true | false | true | 126.808 |
| 3 | 4 | 12 | true | true | false | 0.043 |
| 3 | 4 | 12 | true | true | true | 0.488 |
| 3 | 4 | 4 | false | false | false | 79.746 |
| 3 | 4 | 5 | false | false | false | 35.173 |
| 3 | 5 | 10 | false | false | true | 0.046 |
| 3 | 5 | 11 | false | false | true | 0.659 |
| 3 | 5 | 12 | true | false | false | 7.685 |
| 3 | 5 | 12 | true | false | true | 526.889 |
| 3 | 5 | 12 | true | true | false | 0.041 |
| 3 | 5 | 12 | true | true | true | 0.811 |
| 3 | 5 | 3 | false | false | false | 488.816 |
| 3 | 5 | 3 | false | false | true | 0.656 |
| 3 | 5 | 4 | false | false | false | 74.323 |
| 3 | 5 | 4 | false | false | true | 0.246 |
| 3 | 5 | 5 | false | false | true | 0.091 |
| 3 | 5 | 6 | false | false | true | 0.065 |
| 3 | 5 | 7 | false | false | true | 0.048 |
| 3 | 5 | 8 | false | false | true | 0.044 |
| 3 | 5 | 9 | false | false | true | 0.084 |
| 4 | 0 | 10 | false | false | false | 2.400 |
| 4 | 0 | 10 | false | true | false | 11.343 |
| 4 | 0 | 11 | false | false | false | 2.103 |
| 4 | 0 | 11 | false | false | true | 0.071 |
| 4 | 0 | 11 | false | true | false | 7.671 |
| 4 | 0 | 11 | false | true | true | 0.315 |
| 4 | 0 | 12 | true | false | false | 2.460 |
| 4 | 0 | 12 | true | false | true | 64.072 |
| 4 | 0 | 12 | true | true | false | 20.355 |
| 4 | 0 | 12 | true | true | true | 250.571 |
| 4 | 0 | 8 | false | false | false | 1.326 |
| 4 | 0 | 9 | false | false | false | 6.446 |
| 4 | 0 | 9 | false | true | false | 6.087 |
| 4 | 1 | 10 | false | false | false | 1.457 |
| 4 | 1 | 10 | false | true | false | 0.081 |
| 4 | 1 | 11 | false | false | true | 0.662 |
| 4 | 1 | 11 | false | true | false | 0.050 |
| 4 | 1 | 12 | true | false | false | 4.225 |
| 4 | 1 | 12 | true | false | true | 558.306 |
| 4 | 1 | 12 | true | true | false | 0.126 |
| 4 | 1 | 12 | true | true | true | 1.849 |
| 4 | 1 | 7 | false | false | false | 5.978 |
| 4 | 1 | 8 | false | false | false | 20.024 |
| 4 | 1 | 8 | false | true | false | 0.011 |
| 4 | 1 | 9 | false | false | false | 2.819 |
| 4 | 1 | 9 | false | true | false | 0.110 |
| 4 | 2 | 10 | false | false | false | 0.126 |
| 4 | 2 | 11 | false | false | false | 0.087 |
| 4 | 2 | 11 | false | false | true | 0.152 |
| 4 | 2 | 12 | true | false | false | 3.468 |
| 4 | 2 | 12 | true | false | true | 149.090 |
| 4 | 2 | 12 | true | true | false | 0.010 |
| 4 | 2 | 12 | true | true | true | 0.457 |
| 4 | 2 | 6 | false | false | false | 17.392 |
| 4 | 2 | 7 | false | false | false | 11.532 |
| 4 | 2 | 7 | false | true | false | 0.012 |
| 4 | 2 | 8 | false | false | false | 1.128 |
| 4 | 2 | 9 | false | false | false | 0.127 |
| 4 | 3 | 10 | false | false | false | 0.451 |
| 4 | 3 | 10 | false | false | true | 0.006 |
| 4 | 3 | 10 | false | true | false | 0.008 |
| 4 | 3 | 11 | false | false | false | 0.375 |
| 4 | 3 | 11 | false | false | true | 0.119 |
| 4 | 3 | 12 | true | false | false | 5.529 |
| 4 | 3 | 12 | true | false | true | 142.460 |
| 4 | 3 | 12 | true | true | false | 0.033 |
| 4 | 3 | 12 | true | true | true | 0.674 |
| 4 | 3 | 5 | false | false | false | 74.465 |
| 4 | 3 | 5 | false | false | true | 0.072 |
| 4 | 3 | 6 | false | false | false | 28.127 |
| 4 | 3 | 6 | false | false | true | 0.024 |
| 4 | 3 | 7 | false | false | false | 0.066 |
| 4 | 3 | 7 | false | false | true | 0.007 |
| 4 | 3 | 7 | false | true | false | 0.008 |
| 4 | 3 | 8 | false | false | true | 0.007 |
| 4 | 3 | 9 | false | false | true | 0.006 |
| 4 | 4 | 10 | false | false | true | 0.034 |
| 4 | 4 | 11 | false | false | true | 0.291 |
| 4 | 4 | 12 | true | false | false | 3.679 |
| 4 | 4 | 12 | true | false | true | 258.650 |
| 4 | 4 | 12 | true | true | false | 0.020 |
| 4 | 4 | 12 | true | true | true | 0.923 |
| 4 | 4 | 4 | false | false | false | 423.504 |
| 4 | 4 | 4 | false | false | true | 0.505 |
| 4 | 4 | 5 | false | false | false | 79.985 |
| 4 | 4 | 5 | false | false | true | 0.159 |
| 4 | 4 | 6 | false | false | true | 0.054 |
| 4 | 4 | 7 | false | false | true | 0.048 |
| 4 | 4 | 8 | false | false | true | 0.037 |
| 4 | 4 | 9 | false | false | true | 0.034 |
| 5 | 0 | 10 | false | false | false | 2.773 |
| 5 | 0 | 10 | false | true | false | 24.942 |
| 5 | 0 | 11 | false | false | false | 6.965 |
| 5 | 0 | 11 | false | false | true | 0.120 |
| 5 | 0 | 11 | false | true | false | 27.000 |
| 5 | 0 | 11 | false | true | true | 1.075 |
| 5 | 0 | 12 | true | false | false | 3.038 |
| 5 | 0 | 12 | true | false | true | 134.135 |
| 5 | 0 | 12 | true | true | false | 91.408 |
| 5 | 0 | 12 | true | true | true | 944.476 |
| 5 | 0 | 8 | false | false | false | 14.559 |
| 5 | 0 | 9 | false | false | false | 11.767 |
| 5 | 0 | 9 | false | true | false | 13.787 |
| 5 | 1 | 10 | false | false | false | 3.169 |
| 5 | 1 | 10 | false | true | false | 0.128 |
| 5 | 1 | 11 | false | false | false | 0.171 |
| 5 | 1 | 11 | false | false | true | 0.175 |
| 5 | 1 | 11 | false | true | false | 0.177 |
| 5 | 1 | 12 | true | false | false | 5.031 |
| 5 | 1 | 12 | true | false | true | 165.251 |
| 5 | 1 | 12 | true | true | false | 0.217 |
| 5 | 1 | 12 | true | true | true | 4.921 |
| 5 | 1 | 7 | false | false | false | 23.743 |
| 5 | 1 | 8 | false | false | false | 17.367 |
| 5 | 1 | 9 | false | false | false | 1.082 |
| 5 | 1 | 9 | false | true | false | 0.151 |
| 5 | 2 | 10 | false | false | false | 0.352 |
| 5 | 2 | 10 | false | true | false | 0.009 |
| 5 | 2 | 11 | false | false | false | 0.506 |
| 5 | 2 | 11 | false | false | true | 0.124 |
| 5 | 2 | 11 | false | true | false | 0.003 |
| 5 | 2 | 12 | true | false | false | 3.600 |
| 5 | 2 | 12 | true | false | true | 175.409 |
| 5 | 2 | 12 | true | true | false | 0.026 |
| 5 | 2 | 12 | true | true | true | 0.726 |
| 5 | 2 | 6 | false | false | false | 93.287 |
| 5 | 2 | 7 | false | false | false | 28.387 |
| 5 | 2 | 7 | false | true | false | 0.004 |
| 5 | 2 | 8 | false | false | false | 0.421 |
| 5 | 2 | 8 | false | true | false | 0.004 |
| 5 | 2 | 9 | false | false | false | 1.416 |
| 5 | 3 | 10 | false | false | true | 0.014 |
| 5 | 3 | 11 | false | false | true | 0.081 |
| 5 | 3 | 12 | true | false | false | 4.563 |
| 5 | 3 | 12 | true | false | true | 90.392 |
| 5 | 3 | 12 | true | true | false | 0.026 |
| 5 | 3 | 12 | true | true | true | 0.899 |
| 5 | 3 | 5 | false | false | false | 371.899 |
| 5 | 3 | 5 | false | false | true | 0.187 |
| 5 | 3 | 6 | false | false | false | 93.088 |
| 5 | 3 | 6 | false | false | true | 0.063 |
| 5 | 3 | 7 | false | false | false | 0.373 |
| 5 | 3 | 7 | false | false | true | 0.020 |
| 5 | 3 | 8 | false | false | false | 0.392 |
| 5 | 3 | 8 | false | false | true | 0.014 |
| 5 | 3 | 9 | false | false | true | 0.020 |
| 6 | 0 | 10 | false | false | false | 3.712 |
| 6 | 0 | 10 | false | true | false | 45.743 |
| 6 | 0 | 11 | false | false | false | 4.316 |
| 6 | 0 | 11 | false | false | true | 0.304 |
| 6 | 0 | 11 | false | true | false | 49.348 |
| 6 | 0 | 11 | false | true | true | 3.060 |
| 6 | 0 | 12 | true | false | false | 4.931 |
| 6 | 0 | 12 | true | false | true | 239.069 |
| 6 | 0 | 12 | true | true | false | 507.461 |
| 6 | 0 | 12 | true | true | true | 3237.912 |
| 6 | 0 | 8 | false | false | false | 32.541 |
| 6 | 0 | 9 | false | false | false | 19.595 |
| 6 | 0 | 9 | false | true | false | 33.892 |
| 6 | 1 | 10 | false | false | false | 2.385 |
| 6 | 1 | 10 | false | true | false | 0.340 |
| 6 | 1 | 11 | false | false | false | 1.020 |
| 6 | 1 | 11 | false | false | true | 0.241 |
| 6 | 1 | 11 | false | true | false | 0.240 |
| 6 | 1 | 12 | true | false | false | 3.125 |
| 6 | 1 | 12 | true | false | true | 249.584 |
| 6 | 1 | 12 | true | true | false | 0.717 |
| 6 | 1 | 12 | true | true | true | 13.402 |
| 6 | 1 | 7 | false | false | false | 59.931 |
| 6 | 1 | 8 | false | false | false | 26.519 |
| 6 | 1 | 8 | false | true | false | 0.002 |
| 6 | 1 | 9 | false | false | false | 1.655 |
| 6 | 1 | 9 | false | true | false | 0.415 |
| 6 | 2 | 10 | false | false | true | 0.007 |
| 6 | 2 | 11 | false | false | true | 0.673 |
| 6 | 2 | 12 | true | false | false | 1.598 |
| 6 | 2 | 12 | true | false | true | 548.071 |
| 6 | 2 | 12 | true | true | false | 0.024 |
| 6 | 2 | 12 | true | true | true | 1.032 |
| 6 | 2 | 6 | false | false | false | 325.483 |
| 6 | 2 | 6 | false | false | true | 0.082 |
| 6 | 2 | 7 | false | false | false | 44.344 |
| 6 | 2 | 7 | false | false | true | 0.029 |
| 6 | 2 | 8 | false | false | false | 0.553 |
| 6 | 2 | 8 | false | false | true | 0.010 |
| 6 | 2 | 9 | false | false | false | 0.379 |
| 6 | 2 | 9 | false | false | true | 0.008 |
| 7 | 0 | 10 | false | false | false | 4.562 |
| 7 | 0 | 10 | false | true | false | 88.137 |
| 7 | 0 | 11 | false | false | false | 6.143 |
| 7 | 0 | 11 | false | false | true | 0.366 |
| 7 | 0 | 11 | false | true | false | 81.863 |
| 7 | 0 | 11 | false | true | true | 6.038 |
| 7 | 0 | 12 | true | false | false | 7.034 |
| 7 | 0 | 12 | true | false | true | 283.146 |
| 7 | 0 | 12 | true | true | false | 679.897 |
| 7 | 0 | 12 | true | true | true | 9390.861 |
| 7 | 0 | 8 | false | false | false | 51.309 |
| 7 | 0 | 9 | false | false | false | 36.319 |
| 7 | 0 | 9 | false | true | false | 46.155 |
| 7 | 1 | 10 | false | false | false | 0.944 |
| 7 | 1 | 10 | false | false | true | 0.002 |
| 7 | 1 | 10 | false | true | false | 0.401 |
| 7 | 1 | 11 | false | false | false | 0.933 |
| 7 | 1 | 11 | false | false | true | 0.104 |
| 7 | 1 | 11 | false | true | false | 0.406 |
| 7 | 1 | 12 | true | false | false | 1.388 |
| 7 | 1 | 12 | true | false | true | 136.980 |
| 7 | 1 | 12 | true | true | false | 0.845 |
| 7 | 1 | 12 | true | true | true | 27.446 |
| 7 | 1 | 7 | false | false | false | 132.243 |
| 7 | 1 | 7 | false | false | true | 0.027 |
| 7 | 1 | 8 | false | false | false | 29.428 |
| 7 | 1 | 8 | false | false | true | 0.010 |
| 7 | 1 | 8 | false | true | false | 0.003 |
| 7 | 1 | 9 | false | false | false | 0.499 |
| 7 | 1 | 9 | false | false | true | 0.003 |
| 7 | 1 | 9 | false | true | false | 0.398 |
| 8 | 0 | 10 | false | false | false | 1.175 |
| 8 | 0 | 10 | false | true | false | 106.559 |
| 8 | 0 | 10 | false | true | true | 0.007 |
| 8 | 0 | 11 | false | false | false | 1.531 |
| 8 | 0 | 11 | false | false | true | 0.530 |
| 8 | 0 | 11 | false | true | false | 148.496 |
| 8 | 0 | 11 | false | true | true | 8.897 |
| 8 | 0 | 12 | true | false | false | 170.371 |
| 8 | 0 | 12 | true | false | true | 151.962 |
| 8 | 0 | 12 | true | true | false | 424.361 |
| 8 | 0 | 12 | true | true | true | 19218.670 |
| 8 | 0 | 8 | false | false | false | 72.428 |
| 8 | 0 | 9 | false | false | false | 18.385 |
| 8 | 0 | 9 | false | true | false | 59.147 |
| 8 | 0 | 9 | false | true | true | 0.022 |

Открытый шаг обнаружения при свободном месте окна — 5493.354 мс, из них без входящего запаса и готовой работы — 4689.836 мс. Шаг включает ожидание и возобновление. Чтение и декодирование содержимого приведены в bsl.read, bsl.decode и bsl.decodeHost.

### Границы стадий, мс

post — наблюдаемая длительность вызова postMessage. Датчик охватывает всю синхронную работу вызова. delivery — от его возврата до callback. Она включает нативную доставку, десериализацию и планирование. Если callback опередил возврат, delivery равна нулю, а callbackBeforeReturn хранит перекрытие. Длительности отправки и перекрытия складывать нельзя.

sourceCall заканчивается возвратом Promise или значения либо выбросом. awaitOutcome заканчивается в существующем продолжении и охватывает ожидание и возобновление. callbackToSettle заканчивается передачей ответа ожидающему Promise. По этой метке нельзя установить момент возобновления логики правила. Пакетные строки считают сообщения целиком.

tailOverlap охватывает пересечение интервалов от p95 включительно с индикатором задержки Host и GC. Каждый момент учитывается один раз в пределах столбца. Совпадение во времени не устанавливает причину.

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| discovery.batchDelivery | 541 | 0 | 0.077 | 0.114 | 0.171 | 2.170 | 44.482 | 44.482 | 0.000 | 0.000 |
| discovery.nextCall | 542 | 0 | 0.004 | 0.035 | 0.062 | 18.433 | 30.168 | 30.168 | 1.079 | 0.000 |
| discovery.nextWait | 542 | 0 | 44.457 | 274.942 | 618.937 | 3250.165 | 47499.147 | 47499.147 | 4449.455 | 338.501 |
| dispatcher.assignment.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| dispatcher.assignment.delivery | 12276 | 0 | 0.062 | 0.134 | 0.366 | 9.875 | 984.256 | 975.525 | 6.146 | 1.510 |
| dispatcher.assignment.post | 12276 | 0 | 0.030 | 0.055 | 0.109 | 0.782 | 417.628 | 417.628 | 1.390 | 0.000 |
| dispatcher.assignment.sendToCallback | 12276 | 0 | 0.095 | 0.194 | 0.473 | 9.930 | 1401.883 | 1386.011 | 7.162 | 1.510 |
| host.gc | 497 | 0 | 2.734 | 4.784 | 7.812 | 9.914 | 1429.989 | 1429.989 | 21.869 | 156.803 |
| host.timerDelay | 1115 | 0 | 0.249 | 9.730 | 75.789 | 431.484 | 5175.209 | 5175.209 | 3882.799 | 109.212 |
| operation.accept | 18891 | missingBoundary 1 | 0.303 | 0.851 | 2.152 | 15.601 | 7821.506 | 7821.506 | 248.221 | 52.098 |
| operation.acceptToRelease | 18891 | missingBoundary 1 | 0.034 | 0.078 | 0.105 | 4.344 | 788.120 | 777.561 | 21.768 | 1.091 |
| operation.admission | 18892 | 0 | 1.722 | 2333.461 | 3264.072 | 3910.077 | 6756281.832 | 39313.795 | 648.045 | 331.067 |
| operation.admitToPreparation | 18891 | missingBoundary 1 | 1.270 | 4.637 | 10.421 | 28.809 | 32559.788 | 16590.595 | 631.553 | 355.342 |
| operation.assignmentToExecution | 12276 | missingBoundary 6616 | 0.096 | 0.195 | 0.473 | 9.931 | 1412.657 | 1396.646 | 7.181 | 1.510 |
| operation.computeEndToWorkerFree | 12276 | missingBoundary 6616 | 1.722 | 7.566 | 15.081 | 440.768 | 33600.502 | 20469.134 | 1803.666 | 232.876 |
| operation.execution | 12276 | missingBoundary 6616 | 2.030 | 111.983 | 337.664 | 4515.599 | 303173.473 | 46260.877 | 4461.454 | 1238.158 |
| operation.executionToAccept | 12276 | missingBoundary 6616 | 1.803 | 7.829 | 15.645 | 440.772 | 34960.103 | 21176.951 | 1811.192 | 217.991 |
| operation.preparation | 12276 | missingBoundary 6616 | 0.210 | 9.227 | 13.263 | 1300.273 | 31459.484 | 8593.057 | 2179.564 | 192.520 |
| operation.preparedToReady | 12276 | missingBoundary 6616 | 0.031 | 0.129 | 0.304 | 3.993 | 634.611 | 595.495 | 2.586 | 0.322 |
| operation.readyToAssignment | 12276 | missingBoundary 6616 | 2.278 | 40.409 | 78.370 | 2034.988 | 116414.190 | 35778.964 | 1767.262 | 385.198 |
| operation.reservation | 18892 | 0 | 9.421 | 100.523 | 329.236 | 4569.623 | 532434.391 | 47561.750 | 5090.939 | 1300.617 |
| operation.reservationUnmeasured | 6616 | 0 | 0.115 | 0.173 | 0.230 | 2383.611 | 3210.459 | 3210.459 | 754.928 | 119.899 |
| result.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| result.delivery | 12276 | 0 | 1.596 | 7.263 | 14.617 | 440.721 | 31595.695 | 19253.872 | 1793.245 | 244.795 |
| result.post | 12276 | 0 | 0.028 | 0.410 | 1.374 | 20.026 | 1317.814 | 1285.661 | 13.229 | 14.013 |
| result.restore | 12276 | 0 | 0.011 | 0.042 | 0.115 | 0.914 | 207.541 | 207.541 | 4.062 | 0.000 |
| result.sendToCallback | 12276 | 0 | 1.669 | 7.463 | 14.987 | 440.731 | 32913.509 | 20126.077 | 1804.191 | 234.475 |
| source.awaitOutcome | 55266 | 0 | 0.145 | 1.022 | 8.792 | 2031.566 | 49837.220 | 23475.701 | 1297.021 | 447.052 |
| source.callbackToHandler | 55266 | 0 | 0.002 | 0.004 | 0.006 | 0.614 | 116.816 | 116.816 | 0.524 | 0.000 |
| source.callbackToSettle | 55266 | 0 | 0.004 | 0.007 | 0.009 | 0.240 | 225.913 | 225.687 | 1.154 | 0.256 |
| source.handlerToCall | 55266 | 0 | 0.005 | 0.010 | 0.017 | 0.554 | 314.845 | 314.845 | 1.791 | 0.000 |
| source.outcomeToSend | 55266 | 0 | 0.002 | 0.004 | 0.005 | 0.183 | 103.369 | 103.369 | 0.682 | 0.000 |
| source.request.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 0.031 | 0.046 | 0.046 | 0.000 | 0.000 |
| source.request.delivery | 55266 | 0 | 0.877 | 6.657 | 13.743 | 867.648 | 105327.597 | 36649.941 | 3863.703 | 586.251 |
| source.request.post | 55266 | 0 | 0.008 | 0.013 | 0.023 | 1.315 | 495.495 | 491.429 | 1.504 | 1.873 |
| source.request.sendToCallback | 55266 | 0 | 0.886 | 6.668 | 13.750 | 867.657 | 105823.046 | 36774.525 | 3863.951 | 586.463 |
| source.response.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 2.589 | 6.874 | 6.874 | 0.000 | 0.000 |
| source.response.delivery | 55266 | 0 | 0.034 | 0.330 | 1.538 | 13.206 | 6685.949 | 6298.989 | 352.500 | 32.997 |
| source.response.post | 55266 | 0 | 0.014 | 0.258 | 1.695 | 14.187 | 6427.137 | 6427.137 | 790.391 | 0.000 |
| source.response.sendToCallback | 55266 | 0 | 0.050 | 0.601 | 3.207 | 24.502 | 13106.213 | 11592.822 | 1006.272 | 33.294 |
| source.sourceCall | 55266 | 0 | 0.028 | 0.076 | 0.124 | 5.886 | 1841.773 | 1841.773 | 11.606 | 0.000 |

#### Запросы по правилам и видам

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| source.bsp-predefined-values/scalar.readCommonModuleFlags.awaitOutcome | 265 | 0 | 2.953 | 13.041 | 18.577 | 19.622 | 1064.476 | 876.472 | 14.211 | 28.822 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToHandler | 265 | 0 | 0.003 | 0.005 | 0.007 | 0.010 | 0.761 | 0.761 | 0.010 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToSettle | 265 | 0 | 0.006 | 0.008 | 0.012 | 0.020 | 1.686 | 1.686 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.handlerToCall | 265 | 0 | 0.004 | 0.007 | 0.010 | 0.011 | 1.235 | 1.235 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.outcomeToSend | 265 | 0 | 0.003 | 0.004 | 0.006 | 0.006 | 0.723 | 0.723 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.delivery | 265 | 0 | 0.588 | 6.341 | 17.717 | 29.800 | 427.024 | 373.100 | 26.654 | 26.784 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.post | 265 | 0 | 0.010 | 0.017 | 0.024 | 0.097 | 2.790 | 2.790 | 0.019 | 0.057 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.sendToCallback | 265 | 0 | 0.597 | 6.352 | 17.729 | 29.811 | 429.814 | 375.693 | 26.663 | 26.798 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 1.228 | 1.228 | 1.228 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.delivery | 265 | 0 | 0.024 | 0.297 | 8.659 | 12.065 | 49.985 | 49.942 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.post | 265 | 0 | 0.010 | 0.017 | 0.035 | 1.266 | 4.052 | 4.052 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.sendToCallback | 265 | 0 | 0.034 | 0.305 | 8.666 | 12.075 | 52.808 | 52.750 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.sourceCall | 265 | 0 | 0.108 | 0.147 | 0.190 | 5.371 | 34.481 | 34.481 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.awaitOutcome | 93 | 0 | 2.804 | 8.915 | 10.022 | 10.022 | 353.430 | 340.834 | 0.000 | 10.921 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToHandler | 93 | 0 | 0.003 | 0.005 | 0.048 | 0.048 | 0.334 | 0.334 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToSettle | 93 | 0 | 0.007 | 0.009 | 0.011 | 0.011 | 0.621 | 0.621 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.handlerToCall | 93 | 0 | 0.005 | 0.009 | 0.036 | 0.036 | 0.510 | 0.510 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.outcomeToSend | 93 | 0 | 0.003 | 0.005 | 0.008 | 0.008 | 0.270 | 0.270 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.delivery | 93 | 0 | 0.509 | 9.698 | 24.141 | 24.141 | 175.468 | 173.143 | 25.420 | 20.737 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.post | 93 | 0 | 0.010 | 0.018 | 0.021 | 0.021 | 1.009 | 1.009 | 0.019 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.sendToCallback | 93 | 0 | 0.517 | 9.708 | 24.153 | 24.153 | 176.477 | 174.137 | 25.420 | 20.749 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.delivery | 93 | 0 | 0.025 | 1.883 | 8.161 | 8.161 | 33.347 | 33.347 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.post | 93 | 0 | 0.010 | 0.019 | 0.036 | 0.036 | 1.001 | 1.001 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.sendToCallback | 93 | 0 | 0.035 | 1.893 | 8.176 | 8.176 | 34.347 | 34.347 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.sourceCall | 93 | 0 | 0.111 | 0.150 | 0.188 | 0.188 | 10.237 | 10.237 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.awaitOutcome | 1627 | 0 | 0.001 | 0.002 | 0.003 | 4.597 | 9.750 | 6.303 | 0.002 | 0.000 |
| source.common-module-type/scalar.readConfiguration.callbackToHandler | 1627 | 0 | 0.001 | 0.002 | 0.003 | 0.020 | 2.342 | 2.342 | 0.006 | 0.000 |
| source.common-module-type/scalar.readConfiguration.callbackToSettle | 1627 | 0 | 0.003 | 0.005 | 0.006 | 0.008 | 4.710 | 4.677 | 0.006 | 0.005 |
| source.common-module-type/scalar.readConfiguration.handlerToCall | 1627 | 0 | 0.003 | 0.004 | 0.005 | 0.021 | 4.128 | 4.128 | 0.018 | 0.000 |
| source.common-module-type/scalar.readConfiguration.outcomeToSend | 1627 | 0 | 0.001 | 0.002 | 0.003 | 0.023 | 1.969 | 1.969 | 0.010 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.delivery | 1627 | 0 | 1.078 | 3.029 | 5.740 | 439.912 | 3888.671 | 2020.979 | 971.863 | 53.205 |
| source.common-module-type/scalar.readConfiguration.request.post | 1627 | 0 | 0.003 | 0.005 | 0.009 | 0.075 | 6.066 | 6.063 | 0.004 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.sendToCallback | 1627 | 0 | 1.081 | 3.032 | 5.743 | 439.916 | 3894.736 | 2022.976 | 971.869 | 53.205 |
| source.common-module-type/scalar.readConfiguration.response.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.delivery | 1627 | 0 | 0.013 | 0.046 | 0.064 | 0.695 | 31.255 | 30.338 | 0.138 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.post | 1627 | 0 | 0.005 | 0.008 | 0.010 | 0.090 | 8.803 | 8.803 | 0.036 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.sendToCallback | 1627 | 0 | 0.018 | 0.052 | 0.075 | 0.701 | 40.058 | 38.819 | 0.156 | 0.000 |
| source.common-module-type/scalar.readConfiguration.sourceCall | 1627 | 0 | 0.004 | 0.006 | 0.008 | 0.056 | 6.265 | 6.265 | 0.021 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.awaitOutcome | 6304 | 0 | 0.240 | 0.680 | 1.049 | 2031.566 | 15983.629 | 3925.314 | 423.897 | 71.520 |
| source.query-ambiguous-field/batch.readQueryTable.callbackToHandler | 6304 | 0 | 0.002 | 0.004 | 0.006 | 0.069 | 14.516 | 14.516 | 0.039 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.callbackToSettle | 6304 | 0 | 0.004 | 0.007 | 0.009 | 0.240 | 28.158 | 28.152 | 0.372 | 0.088 |
| source.query-ambiguous-field/batch.readQueryTable.handlerToCall | 6304 | 0 | 0.006 | 0.011 | 0.017 | 0.120 | 40.238 | 40.238 | 0.103 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.outcomeToSend | 6304 | 0 | 0.002 | 0.004 | 0.005 | 0.024 | 13.594 | 13.594 | 0.030 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.request.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.request.delivery | 6304 | 0 | 0.857 | 5.438 | 11.847 | 75.275 | 9861.234 | 8150.034 | 368.785 | 159.645 |
| source.query-ambiguous-field/batch.readQueryTable.request.post | 6304 | 0 | 0.010 | 0.016 | 0.029 | 0.779 | 70.485 | 70.115 | 0.302 | 0.582 |
| source.query-ambiguous-field/batch.readQueryTable.request.sendToCallback | 6304 | 0 | 0.867 | 5.447 | 11.863 | 75.286 | 9931.718 | 8206.843 | 369.056 | 159.825 |
| source.query-ambiguous-field/batch.readQueryTable.response.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.314 | 0.448 | 0.448 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.response.delivery | 6304 | 0 | 0.048 | 0.155 | 0.470 | 7.626 | 496.769 | 490.878 | 2.658 | 0.609 |
| source.query-ambiguous-field/batch.readQueryTable.response.post | 6304 | 0 | 0.023 | 0.084 | 0.152 | 1.201 | 209.194 | 209.194 | 0.635 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.response.sendToCallback | 6304 | 0 | 0.073 | 0.238 | 0.601 | 7.649 | 705.515 | 698.236 | 3.630 | 0.609 |
| source.query-ambiguous-field/batch.readQueryTable.sourceCall | 6304 | 0 | 0.016 | 0.029 | 0.041 | 3.278 | 114.842 | 114.842 | 0.153 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.awaitOutcome | 4767 | 0 | 0.197 | 0.524 | 0.761 | 8.577 | 1170.502 | 1170.502 | 1.441 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToHandler | 4767 | 0 | 0.002 | 0.003 | 0.005 | 0.024 | 8.718 | 8.718 | 0.014 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToSettle | 4767 | 0 | 0.003 | 0.006 | 0.008 | 0.025 | 17.722 | 17.722 | 0.013 | 0.037 |
| source.query-ambiguous-field/scalar.readQueryTable.handlerToCall | 4767 | 0 | 0.004 | 0.008 | 0.014 | 0.302 | 23.083 | 23.083 | 0.045 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.outcomeToSend | 4767 | 0 | 0.001 | 0.003 | 0.004 | 0.028 | 7.995 | 7.995 | 0.021 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.request.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.request.delivery | 4767 | 0 | 0.749 | 3.944 | 8.164 | 27.292 | 5733.399 | 4882.940 | 88.124 | 164.007 |
| source.query-ambiguous-field/scalar.readQueryTable.request.post | 4767 | 0 | 0.007 | 0.011 | 0.024 | 0.201 | 38.203 | 38.189 | 0.025 | 0.083 |
| source.query-ambiguous-field/scalar.readQueryTable.request.sendToCallback | 4767 | 0 | 0.756 | 3.951 | 8.174 | 27.299 | 5771.602 | 4912.483 | 88.143 | 164.151 |
| source.query-ambiguous-field/scalar.readQueryTable.response.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.191 | 0.191 | 0.191 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.response.delivery | 4767 | 0 | 0.063 | 0.140 | 0.209 | 9.660 | 373.744 | 373.443 | 0.400 | 4.062 |
| source.query-ambiguous-field/scalar.readQueryTable.response.post | 4767 | 0 | 0.035 | 0.088 | 0.135 | 0.429 | 199.802 | 199.802 | 0.322 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.response.sendToCallback | 4767 | 0 | 0.099 | 0.222 | 0.331 | 9.690 | 573.356 | 572.733 | 0.666 | 4.062 |
| source.query-ambiguous-field/scalar.readQueryTable.sourceCall | 4767 | 0 | 0.010 | 0.017 | 0.026 | 2.483 | 53.014 | 53.014 | 2.080 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.awaitOutcome | 4579 | 0 | 0.093 | 0.267 | 1.243 | 549.691 | 1268.166 | 1259.141 | 7.860 | 21.145 |
| source.query-ambiguous-field/scalar.readQueryType.callbackToHandler | 4579 | 0 | 0.002 | 0.004 | 0.006 | 0.287 | 9.769 | 9.769 | 0.012 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.callbackToSettle | 4579 | 0 | 0.004 | 0.007 | 0.009 | 0.055 | 18.408 | 18.408 | 0.008 | 0.007 |
| source.query-ambiguous-field/scalar.readQueryType.handlerToCall | 4579 | 0 | 0.005 | 0.010 | 0.015 | 0.075 | 26.872 | 26.872 | 0.034 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.outcomeToSend | 4579 | 0 | 0.002 | 0.003 | 0.005 | 0.020 | 8.188 | 8.188 | 0.033 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.request.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.request.delivery | 4579 | 0 | 0.809 | 4.418 | 9.780 | 26.318 | 6100.803 | 4941.386 | 124.121 | 145.004 |
| source.query-ambiguous-field/scalar.readQueryType.request.post | 4579 | 0 | 0.008 | 0.012 | 0.022 | 0.246 | 39.732 | 39.696 | 0.000 | 0.089 |
| source.query-ambiguous-field/scalar.readQueryType.request.sendToCallback | 4579 | 0 | 0.816 | 4.427 | 9.787 | 26.327 | 6140.535 | 4974.174 | 123.524 | 142.473 |
| source.query-ambiguous-field/scalar.readQueryType.response.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 0.412 | 0.457 | 0.457 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.delivery | 4579 | 0 | 0.031 | 0.066 | 0.294 | 11.573 | 253.653 | 243.748 | 0.415 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.post | 4579 | 0 | 0.016 | 0.030 | 0.072 | 0.609 | 86.059 | 86.059 | 0.360 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.sendToCallback | 4579 | 0 | 0.049 | 0.097 | 0.429 | 11.596 | 339.254 | 328.725 | 0.594 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.sourceCall | 4579 | 0 | 0.041 | 0.081 | 0.135 | 2.401 | 214.237 | 214.237 | 0.208 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.awaitOutcome | 8 | 0 | 0.221 | 1.113 | 1.113 | 1.113 | 3.353 | 3.353 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToHandler | 8 | 0 | 0.001 | 0.005 | 0.005 | 0.005 | 0.018 | 0.018 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToSettle | 8 | 0 | 0.004 | 0.006 | 0.006 | 0.006 | 0.030 | 0.030 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.handlerToCall | 8 | 0 | 0.004 | 0.012 | 0.012 | 0.012 | 0.045 | 0.045 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.outcomeToSend | 8 | 0 | 0.001 | 0.003 | 0.003 | 0.003 | 0.014 | 0.014 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.delivery | 8 | 0 | 0.250 | 8.504 | 8.504 | 8.504 | 13.543 | 13.543 | 0.000 | 2.542 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.post | 8 | 0 | 0.007 | 0.012 | 0.012 | 0.012 | 0.064 | 0.064 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.sendToCallback | 8 | 0 | 0.262 | 8.510 | 8.510 | 8.510 | 13.607 | 13.607 | 0.000 | 2.542 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.delivery | 8 | 0 | 0.076 | 0.161 | 0.161 | 0.161 | 0.648 | 0.648 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.post | 8 | 0 | 0.036 | 0.109 | 0.109 | 0.109 | 0.417 | 0.417 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.sendToCallback | 8 | 0 | 0.112 | 0.269 | 0.269 | 0.269 | 1.066 | 1.066 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.sourceCall | 8 | 0 | 0.010 | 0.021 | 0.021 | 0.021 | 0.098 | 0.098 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.awaitOutcome | 10229 | 0 | 0.046 | 0.183 | 0.366 | 864.740 | 3350.420 | 1575.448 | 17.353 | 30.939 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToHandler | 10229 | 0 | 0.002 | 0.004 | 0.006 | 0.194 | 20.854 | 20.854 | 0.048 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToSettle | 10229 | 0 | 0.003 | 0.007 | 0.009 | 0.090 | 38.941 | 38.937 | 0.073 | 0.057 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.handlerToCall | 10229 | 0 | 0.005 | 0.009 | 0.013 | 0.554 | 57.197 | 57.197 | 0.129 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.outcomeToSend | 10229 | 0 | 0.001 | 0.003 | 0.005 | 0.183 | 16.459 | 16.459 | 0.073 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 0.015 | 0.015 | 0.015 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.delivery | 10229 | 0 | 0.631 | 3.991 | 8.151 | 45.220 | 11460.379 | 8836.080 | 223.678 | 302.291 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.post | 10229 | 0 | 0.008 | 0.012 | 0.019 | 0.320 | 85.459 | 85.201 | 0.056 | 0.386 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.sendToCallback | 10229 | 0 | 0.640 | 4.001 | 8.160 | 45.231 | 11545.823 | 8895.009 | 223.705 | 302.604 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 2.589 | 3.427 | 3.427 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.delivery | 10229 | 0 | 0.027 | 0.059 | 0.117 | 11.420 | 441.819 | 437.053 | 0.864 | 4.116 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.post | 10229 | 0 | 0.013 | 0.024 | 0.037 | 2.772 | 154.419 | 154.419 | 1.432 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.sendToCallback | 10229 | 0 | 0.041 | 0.077 | 0.151 | 11.434 | 592.810 | 586.750 | 2.262 | 4.089 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.sourceCall | 10229 | 0 | 0.036 | 0.078 | 0.110 | 4.410 | 424.917 | 424.917 | 0.356 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.awaitOutcome | 857 | 0 | 0.191 | 0.998 | 14.109 | 108.540 | 664.513 | 660.541 | 4.132 | 14.699 |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToHandler | 857 | 0 | 0.002 | 0.004 | 0.005 | 0.019 | 1.723 | 1.723 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToSettle | 857 | 0 | 0.004 | 0.006 | 0.008 | 0.023 | 3.352 | 3.352 | 0.015 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.handlerToCall | 857 | 0 | 0.005 | 0.010 | 0.018 | 0.065 | 5.246 | 5.246 | 0.015 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.outcomeToSend | 857 | 0 | 0.002 | 0.003 | 0.005 | 0.021 | 1.738 | 1.738 | 0.008 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.delivery | 857 | 0 | 0.837 | 5.111 | 7.880 | 867.648 | 2078.300 | 2053.437 | 857.199 | 47.242 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.post | 857 | 0 | 0.010 | 0.015 | 0.031 | 1.315 | 10.369 | 10.369 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.sendToCallback | 857 | 0 | 0.847 | 5.122 | 7.892 | 867.657 | 2088.669 | 2063.357 | 857.217 | 47.260 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.006 | 0.006 | 0.006 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.delivery | 857 | 0 | 0.037 | 0.087 | 0.148 | 6.449 | 51.670 | 51.539 | 4.260 | 0.286 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.post | 857 | 0 | 0.017 | 0.035 | 0.092 | 1.667 | 19.122 | 19.122 | 0.211 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.sendToCallback | 857 | 0 | 0.057 | 0.119 | 0.255 | 6.482 | 70.787 | 70.636 | 4.448 | 0.286 |
| source.read-attributes-by-reference/batch.readMetadataMembers.sourceCall | 857 | 0 | 0.033 | 0.059 | 0.167 | 0.411 | 33.063 | 33.063 | 0.058 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.awaitOutcome | 16008 | 0 | 0.185 | 0.522 | 12.591 | 271.330 | 12447.778 | 9274.697 | 218.792 | 230.498 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToHandler | 16008 | 0 | 0.002 | 0.004 | 0.006 | 0.038 | 31.567 | 31.567 | 0.106 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToSettle | 16008 | 0 | 0.004 | 0.007 | 0.009 | 0.041 | 62.082 | 62.080 | 0.121 | 0.027 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.handlerToCall | 16008 | 0 | 0.005 | 0.010 | 0.017 | 0.404 | 87.534 | 87.534 | 0.568 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.outcomeToSend | 16008 | 0 | 0.002 | 0.003 | 0.005 | 0.055 | 28.743 | 28.743 | 0.124 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.031 | 0.031 | 0.031 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.delivery | 16008 | 0 | 0.916 | 5.775 | 12.587 | 858.968 | 30575.901 | 19590.049 | 2401.165 | 341.673 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.post | 16008 | 0 | 0.009 | 0.013 | 0.021 | 0.253 | 149.631 | 149.255 | 0.158 | 0.353 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.sendToCallback | 16008 | 0 | 0.925 | 5.787 | 12.595 | 858.974 | 30725.501 | 19666.876 | 2401.204 | 341.747 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.delivery | 16008 | 0 | 0.028 | 0.064 | 0.106 | 6.631 | 635.661 | 633.567 | 2.229 | 2.229 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.post | 16008 | 0 | 0.010 | 0.025 | 0.037 | 2.114 | 211.194 | 211.194 | 0.643 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.sendToCallback | 16008 | 0 | 0.042 | 0.083 | 0.135 | 6.642 | 846.855 | 843.018 | 3.114 | 2.229 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.sourceCall | 16008 | 0 | 0.028 | 0.049 | 0.069 | 5.886 | 514.279 | 514.279 | 1.169 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.awaitOutcome | 2744 | 0 | 0.098 | 0.169 | 0.212 | 2013.340 | 2312.210 | 2310.751 | 417.980 | 61.910 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToHandler | 2744 | 0 | 0.002 | 0.004 | 0.006 | 0.021 | 5.597 | 5.597 | 0.030 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToSettle | 2744 | 0 | 0.004 | 0.006 | 0.008 | 0.048 | 11.072 | 11.072 | 0.077 | 0.009 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.handlerToCall | 2744 | 0 | 0.003 | 0.006 | 0.009 | 0.116 | 9.293 | 9.293 | 0.054 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.outcomeToSend | 2744 | 0 | 0.002 | 0.003 | 0.005 | 0.019 | 5.046 | 5.046 | 0.037 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.delivery | 2744 | 0 | 1.305 | 5.813 | 11.931 | 31.186 | 5168.295 | 4068.487 | 118.194 | 88.452 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.post | 2744 | 0 | 0.007 | 0.011 | 0.019 | 1.149 | 21.633 | 21.609 | 0.019 | 0.060 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.sendToCallback | 2744 | 0 | 1.313 | 5.819 | 11.938 | 31.191 | 5189.928 | 4084.021 | 118.227 | 88.525 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.795 | 0.897 | 0.897 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.delivery | 2744 | 0 | 0.022 | 0.057 | 0.203 | 12.967 | 124.838 | 124.718 | 2.702 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.post | 2744 | 0 | 0.009 | 0.014 | 0.022 | 1.088 | 27.383 | 27.383 | 0.113 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.sendToCallback | 2744 | 0 | 0.033 | 0.069 | 0.237 | 12.977 | 151.324 | 151.162 | 2.825 | 0.034 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.sourceCall | 2744 | 0 | 0.058 | 0.092 | 0.115 | 0.283 | 170.115 | 170.115 | 1.055 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.awaitOutcome | 1112 | 0 | 0.069 | 0.133 | 0.188 | 0.587 | 88.103 | 88.103 | 0.301 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToHandler | 1112 | 0 | 0.002 | 0.004 | 0.006 | 0.022 | 2.420 | 2.420 | 0.006 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToSettle | 1112 | 0 | 0.004 | 0.007 | 0.010 | 0.023 | 4.704 | 4.704 | 0.010 | 0.010 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.handlerToCall | 1112 | 0 | 0.007 | 0.013 | 0.020 | 0.075 | 8.974 | 8.974 | 0.050 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.outcomeToSend | 1112 | 0 | 0.002 | 0.003 | 0.005 | 0.052 | 1.986 | 1.986 | 0.009 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.delivery | 1112 | 0 | 1.262 | 6.046 | 12.323 | 34.775 | 2192.819 | 2028.510 | 83.862 | 39.126 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.post | 1112 | 0 | 0.009 | 0.015 | 0.027 | 0.247 | 11.001 | 11.000 | 0.060 | 0.016 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.sendToCallback | 1112 | 0 | 1.270 | 6.053 | 12.331 | 34.784 | 2203.820 | 2038.288 | 83.926 | 39.144 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.delivery | 1112 | 0 | 0.028 | 0.063 | 1.048 | 13.206 | 89.705 | 89.617 | 4.095 | 3.848 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.post | 1112 | 0 | 0.012 | 0.021 | 0.027 | 0.053 | 14.831 | 14.831 | 0.049 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.sendToCallback | 1112 | 0 | 0.042 | 0.079 | 1.057 | 13.223 | 104.536 | 104.418 | 4.107 | 3.848 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.sourceCall | 1112 | 0 | 0.025 | 0.047 | 0.062 | 0.192 | 31.328 | 31.328 | 0.157 | 0.000 |
| source.right-delete/scalar.readRoleRights.awaitOutcome | 769 | 0 | 1.061 | 1.704 | 2.947 | 16.005 | 885.926 | 884.885 | 15.707 | 0.000 |
| source.right-delete/scalar.readRoleRights.callbackToHandler | 769 | 0 | 0.002 | 0.004 | 0.006 | 0.020 | 1.633 | 1.633 | 0.011 | 0.000 |
| source.right-delete/scalar.readRoleRights.callbackToSettle | 769 | 0 | 0.004 | 0.008 | 0.010 | 0.024 | 3.412 | 3.412 | 0.028 | 0.000 |
| source.right-delete/scalar.readRoleRights.handlerToCall | 769 | 0 | 0.007 | 0.012 | 0.024 | 0.111 | 5.761 | 5.761 | 0.041 | 0.000 |
| source.right-delete/scalar.readRoleRights.outcomeToSend | 769 | 0 | 0.003 | 0.006 | 0.010 | 0.028 | 2.557 | 2.557 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.delivery | 769 | 0 | 0.359 | 0.967 | 10.792 | 20.074 | 473.611 | 460.100 | 20.462 | 10.046 |
| source.right-delete/scalar.readRoleRights.request.post | 769 | 0 | 0.004 | 0.008 | 0.010 | 0.089 | 4.037 | 4.037 | 0.154 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.sendToCallback | 769 | 0 | 0.364 | 0.971 | 10.796 | 20.078 | 477.649 | 464.087 | 20.505 | 10.054 |
| source.right-delete/scalar.readRoleRights.response.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.219 | 0.219 | 0.219 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.delivery | 769 | 0 | 0.338 | 0.589 | 0.732 | 3.031 | 295.203 | 295.203 | 4.056 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.post | 769 | 0 | 0.302 | 0.552 | 0.686 | 0.851 | 262.126 | 262.126 | 2.124 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.sendToCallback | 769 | 0 | 0.647 | 1.092 | 1.298 | 3.485 | 557.110 | 557.110 | 6.556 | 0.000 |
| source.right-delete/scalar.readRoleRights.sourceCall | 769 | 0 | 0.105 | 0.162 | 0.208 | 0.350 | 88.634 | 88.634 | 0.178 | 0.000 |
| source.right-delete/scalar.resolveLocations.awaitOutcome | 37 | 0 | 0.006 | 0.013 | 0.058 | 0.058 | 0.300 | 0.300 | 0.013 | 0.000 |
| source.right-delete/scalar.resolveLocations.callbackToHandler | 37 | 0 | 0.003 | 0.006 | 0.007 | 0.007 | 0.116 | 0.116 | 0.007 | 0.000 |
| source.right-delete/scalar.resolveLocations.callbackToSettle | 37 | 0 | 0.005 | 0.009 | 0.010 | 0.010 | 0.195 | 0.195 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.handlerToCall | 37 | 0 | 0.006 | 0.011 | 0.011 | 0.011 | 0.236 | 0.236 | 0.011 | 0.000 |
| source.right-delete/scalar.resolveLocations.outcomeToSend | 37 | 0 | 0.002 | 0.005 | 0.005 | 0.005 | 0.074 | 0.074 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.delivery | 37 | 0 | 5.702 | 28.467 | 29.289 | 29.289 | 318.904 | 304.733 | 3.615 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.post | 37 | 0 | 0.008 | 0.015 | 0.016 | 0.016 | 0.332 | 0.332 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.sendToCallback | 37 | 0 | 5.709 | 28.473 | 29.301 | 29.301 | 319.236 | 305.050 | 3.615 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.delivery | 37 | 0 | 0.024 | 0.129 | 0.152 | 0.152 | 1.289 | 1.289 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.post | 37 | 0 | 0.009 | 0.013 | 0.025 | 0.025 | 0.340 | 0.340 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.sendToCallback | 37 | 0 | 0.035 | 0.139 | 0.162 | 0.162 | 1.630 | 1.630 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.sourceCall | 37 | 0 | 0.008 | 0.014 | 0.025 | 0.025 | 0.321 | 0.321 | 0.014 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.awaitOutcome | 771 | 0 | 0.938 | 1.451 | 1.744 | 2.556 | 719.483 | 719.483 | 7.241 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.005 | 0.008 | 0.021 | 2.132 | 2.132 | 0.029 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.005 | 0.009 | 0.012 | 0.023 | 4.416 | 4.416 | 0.020 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.handlerToCall | 771 | 0 | 0.007 | 0.014 | 0.022 | 0.101 | 6.086 | 6.086 | 0.165 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.outcomeToSend | 771 | 0 | 0.002 | 0.005 | 0.008 | 0.023 | 2.159 | 2.159 | 0.051 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.delivery | 771 | 0 | 3.791 | 14.638 | 25.963 | 277.130 | 4893.489 | 3937.138 | 512.366 | 19.732 |
| source.right-interactive-delete/scalar.readRoleRights.request.post | 771 | 0 | 0.007 | 0.012 | 0.023 | 0.115 | 6.279 | 6.279 | 0.128 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 3.799 | 14.649 | 25.969 | 277.137 | 4899.767 | 3942.188 | 512.372 | 19.732 |
| source.right-interactive-delete/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.delivery | 771 | 0 | 0.342 | 0.580 | 0.685 | 3.925 | 301.492 | 301.492 | 2.639 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.post | 771 | 0 | 0.293 | 0.526 | 0.658 | 0.753 | 255.291 | 255.291 | 2.475 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.640 | 1.072 | 1.270 | 4.286 | 556.784 | 556.730 | 5.016 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.sourceCall | 771 | 0 | 0.003 | 0.007 | 0.010 | 0.120 | 3.268 | 3.268 | 0.054 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.awaitOutcome | 1 | 0 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToHandler | 1 | 0 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToSettle | 1 | 0 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.handlerToCall | 1 | 0 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.005 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.outcomeToSend | 1 | 0 | 0.001 | 0.001 | 0.001 | 0.001 | 0.001 | 0.001 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.delivery | 1 | 0 | 1.996 | 1.996 | 1.996 | 1.996 | 1.996 | 1.996 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.post | 1 | 0 | 0.008 | 0.008 | 0.008 | 0.008 | 0.008 | 0.008 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.sendToCallback | 1 | 0 | 2.003 | 2.003 | 2.003 | 2.003 | 2.003 | 2.003 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.delivery | 1 | 0 | 0.046 | 0.046 | 0.046 | 0.046 | 0.046 | 0.046 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.post | 1 | 0 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.sendToCallback | 1 | 0 | 0.053 | 0.053 | 0.053 | 0.053 | 0.053 | 0.053 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.sourceCall | 1 | 0 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.awaitOutcome | 771 | 0 | 0.932 | 1.468 | 1.726 | 2.105 | 717.320 | 717.320 | 1.502 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.005 | 0.011 | 0.036 | 2.245 | 2.245 | 0.012 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.006 | 0.009 | 0.012 | 0.029 | 4.602 | 4.602 | 0.042 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.handlerToCall | 771 | 0 | 0.007 | 0.015 | 0.022 | 0.038 | 6.428 | 6.428 | 0.051 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.outcomeToSend | 771 | 0 | 0.002 | 0.006 | 0.008 | 0.014 | 2.221 | 2.221 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.delivery | 771 | 0 | 6.007 | 15.762 | 23.729 | 266.827 | 5830.223 | 4680.174 | 532.175 | 9.893 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.post | 771 | 0 | 0.009 | 0.015 | 0.022 | 0.044 | 7.493 | 7.493 | 0.114 | 0.032 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 6.015 | 15.772 | 23.739 | 266.836 | 5837.716 | 4685.318 | 532.199 | 9.893 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.delivery | 771 | 0 | 0.236 | 0.385 | 0.498 | 2.899 | 205.134 | 205.134 | 3.059 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.post | 771 | 0 | 0.188 | 0.344 | 0.417 | 0.485 | 164.265 | 164.265 | 0.322 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.430 | 0.711 | 0.832 | 3.189 | 369.399 | 369.399 | 4.200 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.sourceCall | 771 | 0 | 0.003 | 0.007 | 0.011 | 0.031 | 3.136 | 3.136 | 0.008 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.awaitOutcome | 271 | 0 | 0.021 | 0.037 | 0.053 | 4.129 | 10.249 | 10.249 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.callbackToHandler | 271 | 0 | 0.003 | 0.007 | 0.011 | 0.013 | 1.002 | 1.002 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.callbackToSettle | 271 | 0 | 0.006 | 0.010 | 0.011 | 0.013 | 1.804 | 1.804 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.handlerToCall | 271 | 0 | 0.007 | 0.016 | 0.023 | 0.028 | 2.283 | 2.283 | 0.038 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.outcomeToSend | 271 | 0 | 0.002 | 0.004 | 0.008 | 0.066 | 0.720 | 0.720 | 0.066 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.delivery | 271 | 0 | 3.054 | 18.481 | 29.018 | 37.291 | 1581.379 | 1481.653 | 51.282 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.post | 271 | 0 | 0.009 | 0.017 | 0.027 | 0.046 | 2.764 | 2.764 | 0.018 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.sendToCallback | 271 | 0 | 3.068 | 18.488 | 29.028 | 37.300 | 1584.142 | 1484.174 | 51.282 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.delivery | 271 | 0 | 0.718 | 1.163 | 1.406 | 1.737 | 217.644 | 217.644 | 0.019 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.post | 271 | 0 | 1.030 | 1.476 | 1.711 | 1.828 | 275.287 | 275.287 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.sendToCallback | 271 | 0 | 1.746 | 2.568 | 2.881 | 3.025 | 492.931 | 483.001 | 1.273 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.sourceCall | 271 | 0 | 0.025 | 0.047 | 0.064 | 0.086 | 7.264 | 7.264 | 0.048 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.awaitOutcome | 334 | 0 | 0.007 | 0.354 | 0.446 | 0.581 | 44.137 | 44.137 | 0.935 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToHandler | 334 | 0 | 0.003 | 0.007 | 0.011 | 0.029 | 1.265 | 1.265 | 0.007 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToSettle | 334 | 0 | 0.007 | 0.011 | 0.014 | 0.019 | 2.462 | 2.462 | 0.040 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.handlerToCall | 334 | 0 | 0.007 | 0.014 | 0.019 | 0.181 | 2.791 | 2.791 | 0.068 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.outcomeToSend | 334 | 0 | 0.002 | 0.004 | 0.005 | 0.025 | 0.816 | 0.816 | 0.009 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.delivery | 334 | 0 | 4.907 | 20.470 | 25.166 | 36.445 | 2349.629 | 2060.832 | 105.792 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.post | 334 | 0 | 0.011 | 0.020 | 0.029 | 0.063 | 4.050 | 4.050 | 0.093 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.sendToCallback | 334 | 0 | 4.915 | 20.490 | 25.182 | 36.463 | 2353.679 | 2064.049 | 105.792 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.delivery | 334 | 0 | 6.259 | 9.091 | 9.716 | 11.661 | 2203.916 | 2203.916 | 41.059 | 2.615 |
| source.right-related-role-consistency/scalar.readRoleRights.response.post | 334 | 0 | 10.040 | 12.841 | 13.653 | 14.187 | 3429.152 | 3429.152 | 76.212 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.sendToCallback | 334 | 0 | 16.523 | 20.777 | 22.767 | 24.502 | 5633.068 | 4941.964 | 72.074 | 2.615 |
| source.right-related-role-consistency/scalar.readRoleRights.sourceCall | 334 | 0 | 0.014 | 0.036 | 0.056 | 0.257 | 5.142 | 5.142 | 0.104 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.awaitOutcome | 31 | 0 | 0.008 | 0.014 | 0.016 | 0.016 | 0.256 | 0.256 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToHandler | 31 | 0 | 0.003 | 0.009 | 0.009 | 0.009 | 0.132 | 0.132 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToSettle | 31 | 0 | 0.008 | 0.025 | 0.029 | 0.029 | 0.287 | 0.287 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.handlerToCall | 31 | 0 | 0.007 | 0.014 | 0.022 | 0.022 | 0.246 | 0.246 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.outcomeToSend | 31 | 0 | 0.002 | 0.004 | 0.005 | 0.005 | 0.076 | 0.076 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.delivery | 31 | 0 | 5.375 | 25.832 | 36.173 | 36.173 | 257.511 | 255.362 | 12.975 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.post | 31 | 0 | 0.013 | 0.021 | 0.028 | 0.028 | 0.438 | 0.438 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.sendToCallback | 31 | 0 | 5.383 | 25.846 | 36.185 | 36.185 | 257.949 | 255.785 | 12.975 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.delivery | 31 | 0 | 0.026 | 2.180 | 2.677 | 2.677 | 7.766 | 7.766 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.post | 31 | 0 | 0.010 | 0.016 | 0.018 | 0.018 | 0.320 | 0.320 | 0.018 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.sendToCallback | 31 | 0 | 0.036 | 2.189 | 2.692 | 2.692 | 8.086 | 8.086 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.sourceCall | 31 | 0 | 0.010 | 0.018 | 0.019 | 0.019 | 0.329 | 0.329 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.awaitOutcome | 1075 | 0 | 0.286 | 31.370 | 41.990 | 220.452 | 6986.808 | 5028.300 | 343.562 | 16.320 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToHandler | 1075 | 0 | 0.002 | 0.005 | 0.009 | 0.039 | 2.884 | 2.884 | 0.017 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToSettle | 1075 | 0 | 0.005 | 0.009 | 0.014 | 0.027 | 4.849 | 4.846 | 0.049 | 0.009 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.handlerToCall | 1075 | 0 | 0.008 | 0.017 | 0.024 | 0.030 | 9.471 | 9.471 | 0.039 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.outcomeToSend | 1075 | 0 | 0.002 | 0.004 | 0.006 | 0.010 | 2.650 | 2.650 | 0.029 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.delivery | 1075 | 0 | 1.396 | 13.511 | 21.117 | 263.306 | 4497.254 | 3682.544 | 399.099 | 15.340 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.post | 1075 | 0 | 0.008 | 0.013 | 0.024 | 0.058 | 8.803 | 8.799 | 0.030 | 0.016 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.sendToCallback | 1075 | 0 | 1.403 | 13.520 | 21.130 | 263.315 | 4506.057 | 3689.899 | 399.115 | 15.350 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.delivery | 1075 | 0 | 0.032 | 0.066 | 0.181 | 5.687 | 54.539 | 54.068 | 0.334 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.post | 1075 | 0 | 0.011 | 0.018 | 0.027 | 0.038 | 12.776 | 12.776 | 0.088 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.sendToCallback | 1075 | 0 | 0.045 | 0.081 | 0.190 | 5.698 | 67.315 | 66.733 | 0.374 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.sourceCall | 1075 | 0 | 0.027 | 0.062 | 0.097 | 0.473 | 35.928 | 35.928 | 0.333 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.awaitOutcome | 116 | 0 | 0.072 | 4.626 | 5.289 | 5.610 | 56.036 | 56.036 | 5.289 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToHandler | 116 | 0 | 0.003 | 0.004 | 0.008 | 0.009 | 0.312 | 0.312 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToSettle | 116 | 0 | 0.005 | 0.008 | 0.010 | 0.013 | 0.610 | 0.610 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.handlerToCall | 116 | 0 | 0.006 | 0.011 | 0.014 | 0.016 | 0.765 | 0.765 | 0.011 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.outcomeToSend | 116 | 0 | 0.002 | 0.005 | 0.005 | 0.010 | 0.263 | 0.263 | 0.005 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.delivery | 116 | 0 | 7.120 | 17.734 | 19.646 | 20.957 | 938.837 | 938.837 | 11.425 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.post | 116 | 0 | 0.008 | 0.011 | 0.017 | 0.021 | 0.935 | 0.935 | 0.017 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.sendToCallback | 116 | 0 | 7.128 | 17.742 | 19.654 | 20.964 | 939.772 | 939.772 | 11.425 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.delivery | 116 | 0 | 0.057 | 0.087 | 0.119 | 0.263 | 6.439 | 6.439 | 0.007 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.post | 116 | 0 | 0.023 | 0.054 | 0.062 | 0.076 | 3.032 | 3.032 | 0.054 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.sendToCallback | 116 | 0 | 0.079 | 0.126 | 0.155 | 0.286 | 9.471 | 9.471 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.sourceCall | 116 | 0 | 0.031 | 0.056 | 0.066 | 0.114 | 3.912 | 3.912 | 0.056 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.awaitOutcome | 602 | 0 | 0.871 | 1.394 | 1.716 | 2.042 | 518.152 | 518.152 | 1.413 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToHandler | 602 | 0 | 0.002 | 0.005 | 0.008 | 0.020 | 1.556 | 1.556 | 0.015 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToSettle | 602 | 0 | 0.006 | 0.009 | 0.012 | 0.018 | 3.726 | 3.726 | 0.027 | 0.009 |
| source.right-subordinate-register-update/scalar.readRoleRights.handlerToCall | 602 | 0 | 0.006 | 0.013 | 0.023 | 0.056 | 4.475 | 4.475 | 0.042 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.outcomeToSend | 602 | 0 | 0.002 | 0.005 | 0.007 | 0.011 | 1.602 | 1.602 | 0.013 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.delivery | 602 | 0 | 5.354 | 12.937 | 17.338 | 168.321 | 4027.836 | 3068.329 | 231.141 | 10.446 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.post | 602 | 0 | 0.009 | 0.015 | 0.027 | 0.044 | 6.137 | 6.137 | 0.017 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.sendToCallback | 602 | 0 | 5.364 | 12.952 | 17.349 | 168.365 | 4033.974 | 3072.270 | 231.151 | 10.446 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.delivery | 602 | 0 | 1.083 | 1.880 | 2.104 | 3.440 | 724.498 | 723.843 | 1.986 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.post | 602 | 0 | 1.635 | 2.410 | 2.909 | 3.876 | 1048.516 | 1048.516 | 2.948 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.sendToCallback | 602 | 0 | 2.761 | 3.951 | 4.727 | 5.829 | 1773.014 | 1756.828 | 6.806 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.sourceCall | 602 | 0 | 0.003 | 0.007 | 0.009 | 0.021 | 2.196 | 2.196 | 0.017 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.awaitOutcome | 1895 | 0 | 0.089 | 0.921 | 5.001 | 676.946 | 1182.220 | 1151.876 | 8.145 | 24.629 |
| source.virtual-table-filters/scalar.readQueryType.callbackToHandler | 1895 | 0 | 0.002 | 0.004 | 0.006 | 0.614 | 4.917 | 4.917 | 0.015 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.callbackToSettle | 1895 | 0 | 0.004 | 0.007 | 0.008 | 0.023 | 8.062 | 8.062 | 0.018 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.handlerToCall | 1895 | 0 | 0.006 | 0.010 | 0.014 | 0.228 | 11.942 | 11.942 | 0.024 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.outcomeToSend | 1895 | 0 | 0.002 | 0.004 | 0.005 | 0.019 | 3.504 | 3.504 | 0.008 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.request.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.request.delivery | 1895 | 0 | 0.788 | 4.317 | 9.232 | 28.720 | 2481.092 | 2303.310 | 56.449 | 67.404 |
| source.virtual-table-filters/scalar.readQueryType.request.post | 1895 | 0 | 0.008 | 0.013 | 0.020 | 0.756 | 17.779 | 17.775 | 0.063 | 0.064 |
| source.virtual-table-filters/scalar.readQueryType.request.sendToCallback | 1895 | 0 | 0.799 | 4.326 | 9.240 | 28.741 | 2498.871 | 2319.808 | 56.477 | 67.450 |
| source.virtual-table-filters/scalar.readQueryType.response.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.delivery | 1895 | 0 | 0.032 | 0.088 | 0.331 | 0.983 | 84.887 | 84.804 | 0.331 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.post | 1895 | 0 | 0.016 | 0.055 | 0.091 | 0.500 | 39.748 | 39.748 | 0.635 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.sendToCallback | 1895 | 0 | 0.050 | 0.146 | 0.365 | 1.003 | 124.635 | 124.496 | 0.912 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.sourceCall | 1895 | 0 | 0.039 | 0.096 | 0.150 | 0.307 | 84.759 | 84.759 | 0.000 | 0.000 |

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

Период таймера — 40 мс. Отмечено callback — 1115, пропущено сроков — 76, конец шкалы без callback — 499.990 мс. Окна дают ориентир по шкале; очередь конкретного сообщения по ним не измеряется.

Событий GC Host, пересекающих проход — 497, начавшихся в проходе — 497. Полуширина интервала привязки часов — 0.013 мс. Типы GC приведены как коды Node.js.

| Тип GC | События |
|---|---|
| 1 | 497 |

### Поздние цепочки

Задания выбраны по самым поздним наблюдаемым выпускам. Этапы внутри каждой цепочки идут по одной шкале. Последний запрос сопоставлен по заданию; его вклад в ожидание правила не доказан. Зависимость следующего допуска отмечена только при наблюдаемой разблокировке головы очереди. От барьера ветки BSL до возврата scanProject остаются другие ветки и финальная обработка.

Операция -17281. Последний сопоставленный запрос — read-attributes-by-reference/scalar.readMetadataMembers. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.012 |
| batchSend | batchCallback | 0.063 |
| batchCallback | incoming | 0.011 |
| incoming | admit | 0.026 |
| admit | prepareStart | 0.986 |
| prepareStart | preparedOnHost | 0.143 |
| preparedOnHost | ready | 0.019 |
| ready | assigned | 0.003 |
| assigned | execute | 0.085 |
| execute | requestSent | 250.846 |
| requestSent | requestSettled | 0.278 |
| requestSettled | resultCallback | 3.870 |
| resultCallback | restored | 0.021 |
| restored | acceptStart | 5.581 |
| acceptStart | acceptEnd | 4.074 |
| acceptEnd | release | 0.080 |
| release | drainAccepted | 0.112 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 47874.731 мс, scanProject вернулся к 48179.965 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17292. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.077 |
| batchCallback | incoming | 0.004 |
| incoming | admit | 0.011 |
| admit | prepareStart | 18.839 |
| prepareStart | preparedOnHost | 0.188 |
| preparedOnHost | ready | 0.030 |
| ready | assigned | 0.007 |
| assigned | execute | 0.093 |
| execute | requestSent | 71.209 |
| requestSent | requestSettled | 0.233 |
| requestSettled | resultCallback | 1.294 |
| resultCallback | restored | 0.026 |
| restored | acceptStart | 0.772 |
| acceptStart | acceptEnd | 1.001 |
| acceptEnd | release | 0.034 |
| release | drainAccepted | 33.961 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 47874.731 мс, scanProject вернулся к 48179.965 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17298. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.077 |
| batchCallback | incoming | 0.010 |
| incoming | admit | 0.020 |
| admit | prepareStart | 19.948 |
| prepareStart | preparedOnHost | 0.173 |
| preparedOnHost | ready | 0.021 |
| ready | assigned | 1.059 |
| assigned | execute | 0.083 |
| execute | requestSent | 65.893 |
| requestSent | requestSettled | 0.386 |
| requestSettled | resultCallback | 0.939 |
| resultCallback | restored | 0.018 |
| restored | acceptStart | 0.773 |
| acceptStart | acceptEnd | 0.783 |
| acceptEnd | release | 0.027 |
| release | drainAccepted | 37.570 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 47874.731 мс, scanProject вернулся к 48179.965 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17300. Последний сопоставленный запрос — read-attributes-by-reference/scalar.readMetadataMembers. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.077 |
| batchCallback | incoming | 0.011 |
| incoming | admit | 0.021 |
| admit | prepareStart | 20.345 |
| prepareStart | preparedOnHost | 0.152 |
| preparedOnHost | ready | 0.015 |
| ready | assigned | 3.928 |
| assigned | execute | 0.085 |
| execute | requestSent | 38.512 |
| requestSent | requestSettled | 0.654 |
| requestSettled | resultCallback | 1.347 |
| resultCallback | restored | 0.014 |
| restored | acceptStart | 0.395 |
| acceptStart | acceptEnd | 0.628 |
| acceptEnd | release | 0.026 |
| release | drainAccepted | 61.567 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 47874.731 мс, scanProject вернулся к 48179.965 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17301. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.008 |
| batchSend | batchCallback | 0.077 |
| batchCallback | incoming | 0.012 |
| incoming | admit | 0.022 |
| admit | prepareStart | 20.515 |
| prepareStart | preparedOnHost | 0.168 |
| preparedOnHost | ready | 0.013 |
| ready | assigned | 4.920 |
| assigned | execute | 0.091 |
| execute | requestSent | 24.424 |
| requestSent | requestSettled | 1.388 |
| requestSettled | resultCallback | 1.306 |
| resultCallback | restored | 0.011 |
| restored | acceptStart | 1.280 |
| acceptStart | acceptEnd | 3.349 |
| acceptEnd | release | 0.068 |
| release | drainAccepted | 70.133 |
| drainAccepted | producerDrained | 0.020 |

Общие границы от начала прохода · маршруты завершены к 47874.731 мс, scanProject вернулся к 48179.965 мс. Общий хвост к длительностям этого задания не отнесён.

Следующий участок для анализа — operation.readyToAssignment с p99 78.370 мс среди наблюдаемых границ доставки, приёма и назначения. Одна трасса и пересечения не устанавливают причину или ожидаемую экономию.

## Общая шкала

Отметки от начала scanProject в мс. tail — длительность от последнего результата до конца.

| Отметка | мс |
|---|---|
| assignment | 388.827 |
| batch | 387.609 |
| inventory | 47561.015 |
| lastResult | 47660.461 |
| tail | 519.504 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 1265.751 | 195.655 | 743.372 | 0.000 |
| 1 | 1517.943 | 197.399 | 1488.262 | 0.000 |
| 2 | 876.520 | 265.430 | 870.296 | 0.000 |
| 3 | 1528.881 | 765.097 | 1503.520 | 0.000 |
| 4 | 1300.262 | 401.567 | 1286.786 | 0.000 |
| 5 | 1156.446 | 470.973 | 1153.405 | 0.000 |
| 6 | 1648.506 | 969.306 | 1633.530 | 0.000 |
| 7 | 1986.734 | 571.410 | 1981.473 | 0.000 |
| 8 | 36898.923 | 5834.371 | 36869.306 | 2636.497 |

Сумма интервалов — 48179.965 мс. Есть свободный запущенный Worker с готовой работой — 309.561 мс, без неё — 10971.482 мс. У всех открыты запросы к Host — 2636.497 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 9671.207 мс, шаги перечисления — 47529.951 мс, их пересечение — 9665.290 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 416.677 | 0.184 | 6.195 | 411.936 | 70.066 | 411.672 |
| bsl.read | 8651 | 992.014 | 0.181 | 2.051 | 989.379 | 176.504 | 988.313 |
| enumerate.bsl.next | 542 | 47527.555 | 274.943 | 3250.165 | 47527.555 | 9665.290 | 47527.555 |
| enumerate.metadata | 1 | 2337.423 | 2337.423 | 2337.423 | 2337.423 | 0.000 | 2337.423 |
| external.metadata | 4746 | 11056.335 | 5.276 | 432.669 | 6306.315 | 6306.315 | 6303.960 |
| external.query | 98 | 5266.014 | 138.834 | 268.027 | 3613.860 | 3613.860 | 3610.051 |
| members.common | 16287 | 445.969 | 0.037 | 10.891 | 395.958 | 73.356 | 394.113 |
| members.fieldsAndConflicts | 17045 | 660.106 | 0.101 | 0.512 | 660.106 | 111.933 | 653.473 |
| members.projectMembers | 17045 | 7457.999 | 0.200 | 271.042 | 5362.085 | 3929.927 | 5350.979 |
| members.readGroup | 17045 | 3546.280 | 0.029 | 56.747 | 2715.210 | 1164.248 | 2714.036 |
| prepare | 12276 | 29802.667 | 9.122 | 1300.181 | 7312.207 | 4007.841 | 7310.078 |
| query.cached | 10929 | 140.984 | 0.022 | 0.672 | 128.866 | 19.244 | 128.338 |
| query.composeQueryTables | 3535 | 1241.310 | 0.486 | 68.117 | 1159.683 | 477.972 | 1157.008 |
| query.fieldType | 16703 | 6207.207 | 0.269 | 864.747 | 3078.061 | 736.099 | 3070.629 |
| query.readLayer | 11030 | 6353.265 | 0.128 | 269.729 | 4447.425 | 3672.743 | 4440.352 |
| query.resolveTypes | 651 | 56.344 | 0.199 | 0.458 | 56.344 | 10.107 | 56.344 |
| queue.ready | 12276 | 116411.152 | 40.408 | 2034.988 | 35777.766 | 5470.748 | 35753.500 |
| queue.run | 10241 | 71426.556 | 37.216 | 193.303 | 17471.376 | 5094.433 | 17468.319 |
| request.host | 55266 | 52136.600 | 1.082 | 2031.624 | 25190.116 | 7012.963 | 25132.759 |
| request.open | 55266 | 171373.692 | 9.281 | 2036.010 | 43396.521 | 9097.944 | 43291.542 |
| request.toHost | 55266 | 105967.386 | 6.671 | 867.660 | 36811.572 | 7538.651 | 36726.946 |
| request.toWorker | 55266 | 13269.706 | 0.604 | 24.514 | 11740.652 | 1611.821 | 11720.868 |
| rights.cached | 935 | 11.408 | 0.020 | 0.072 | 11.408 | 1.610 | 11.408 |
| rights.compose | 2 | 17.097 | 13.905 | 13.905 | 17.097 | 1.129 | 17.097 |
| rights.extensionObjects | 1 | 0.158 | 0.158 | 0.158 | 0.158 | 0.158 | 0.158 |
| rights.filter | 935 | 56.567 | 0.121 | 7.548 | 56.567 | 4.027 | 56.567 |
| rights.read | 935 | 130.953 | 0.192 | 14.554 | 130.953 | 13.941 | 130.953 |
| rule.alignment | 8651 | 15277.726 | 7.666 | 292.304 | 11177.455 | 2035.950 | 11163.887 |
| rule.block-blank-lines | 8651 | 1262.597 | 0.524 | 19.281 | 1231.980 | 211.397 | 1230.377 |
| rule.bsp-predefined-values | 8651 | 4323.167 | 1.848 | 43.887 | 3720.326 | 776.653 | 3716.817 |
| rule.bsp-user-messages | 8651 | 3889.513 | 1.860 | 78.590 | 3581.136 | 673.169 | 3576.662 |
| rule.common-module-type | 1627 | 4046.666 | 3.128 | 440.063 | 2077.255 | 1085.181 | 2076.997 |
| rule.db-object-anyref-type | 1227 | 190.426 | 0.416 | 2.204 | 175.226 | 105.640 | 175.139 |
| rule.db-object-ref-non-ref-type | 1227 | 131.800 | 0.353 | 2.369 | 123.405 | 72.710 | 123.362 |
| rule.method-description | 8651 | 3884.385 | 2.016 | 41.358 | 3515.647 | 562.729 | 3511.409 |
| rule.query-ambiguous-field | 8651 | 72155.260 | 25.536 | 2089.947 | 28102.684 | 4565.282 | 28014.661 |
| rule.query-composite-reference-field-coverage | 8651 | 24136.464 | 6.720 | 893.589 | 15283.978 | 2559.953 | 15243.688 |
| rule.read-attributes-by-reference | 8651 | 81638.578 | 43.506 | 2023.287 | 36764.390 | 7863.894 | 36671.883 |
| rule.right-delete | 771 | 2985.223 | 7.145 | 34.578 | 2845.397 | 441.292 | 2845.022 |
| rule.right-interactive-delete | 771 | 6853.876 | 17.617 | 279.426 | 5323.775 | 707.666 | 5323.190 |
| rule.right-predefined-data-deletion | 771 | 8221.904 | 19.434 | 269.697 | 6114.683 | 871.115 | 6113.623 |
| rule.right-related-role-consistency | 271 | 31208.650 | 218.715 | 282.193 | 7010.427 | 616.182 | 7009.053 |
| rule.right-subordinate-register-update | 771 | 22862.520 | 60.947 | 4473.202 | 9297.828 | 1689.481 | 9295.043 |
| rule.temp-table-index | 8651 | 4992.374 | 2.188 | 98.461 | 4477.262 | 679.517 | 4468.497 |
| rule.virtual-table-filters | 8651 | 12826.757 | 4.614 | 694.492 | 10277.224 | 1637.813 | 10244.740 |
| source.listMetadata | 271 | 16.915 | 0.081 | 4.143 | 16.915 | 0.856 | 16.915 |
| source.readCommonModuleFlags | 358 | 1461.701 | 12.538 | 19.736 | 1185.978 | 390.764 | 1185.126 |
| source.readConfiguration | 1627 | 14.055 | 0.006 | 4.651 | 10.605 | 8.307 | 10.605 |
| source.readKnownBatch | 7161 | 16784.193 | 0.707 | 2031.593 | 4702.119 | 757.460 | 4695.243 |
| source.readMetadataMembers | 17045 | 14098.519 | 0.764 | 271.354 | 10076.601 | 5004.065 | 10046.549 |
| source.readMetadataOwner | 2744 | 2477.827 | 0.252 | 2013.325 | 2475.633 | 94.783 | 2474.502 |
| source.readMetadataProperties | 1075 | 7020.482 | 31.402 | 220.493 | 5050.720 | 1537.247 | 5049.427 |
| source.readMetadataRelations | 116 | 59.740 | 4.669 | 5.648 | 59.740 | 11.771 | 59.740 |
| source.readQueryTable | 12120 | 25834.040 | 0.686 | 2016.430 | 5203.688 | 542.662 | 5190.492 |
| source.readQueryType | 16703 | 6502.133 | 0.294 | 864.775 | 3369.948 | 773.843 | 3361.396 |
| source.readRoleRights | 3247 | 2977.443 | 1.573 | 16.340 | 2973.425 | 487.623 | 2973.425 |
| source.resolveLocations | 69 | 1.067 | 0.026 | 0.065 | 1.067 | 0.154 | 1.067 |
| source.resolveMetadataType | 1112 | 117.607 | 0.173 | 0.628 | 117.607 | 24.787 | 116.998 |
| store.apply | 18891 | 221.350 | 0.024 | 0.530 | 221.350 | 58.320 | 221.131 |
| store.assessInputs | 18891 | 3918.825 | 0.367 | 7.754 | 3918.825 | 1112.500 | 3911.242 |
| store.commitMetadata | 10240 | 3110.298 | 0.475 | 15.204 | 3110.298 | 1248.440 | 3110.298 |
| store.commitTarget | 8651 | 4610.761 | 1.241 | 15.588 | 4610.761 | 811.542 | 4597.041 |
| store.publish | 18891 | 9.623 | 0.001 | 0.027 | 9.623 | 2.593 | 9.615 |
| store.reconcileFull | 2 | 102.984 | 54.625 | 54.625 | 102.984 | 0.000 | 48.359 |
| worker.assigned | 12276 | 337830.458 | 115.923 | 4521.852 | 46914.214 | 9475.553 | 46786.579 |
| worker.delivery | 12276 | 1384.217 | 0.191 | 9.925 | 1368.809 | 397.376 | 1367.511 |
| worker.dispatch | 12276 | 13.061 | 0.002 | 0.039 | 13.061 | 3.446 | 13.050 |
| worker.execute | 12276 | 303230.945 | 111.989 | 4515.605 | 46262.350 | 9243.497 | 46135.363 |
| worker.restore | 12276 | 242.440 | 0.047 | 0.917 | 242.440 | 54.558 | 242.208 |
| worker.result | 12276 | 32959.795 | 7.466 | 440.735 | 20148.296 | 4396.403 | 20128.633 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/host | 265 | 1101.207 | 13.147 | 19.745 | 907.607 | 295.878 | 907.105 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 1586.153 | 18.161 | 42.803 | 1261.949 | 348.355 | 1261.300 |
| bsp-predefined-values/readCommonModuleFlags/toHost | 265 | 430.927 | 6.357 | 29.815 | 376.734 | 66.609 | 376.603 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 54.020 | 0.310 | 12.083 | 53.954 | 3.729 | 53.875 |
| bsp-user-messages/readCommonModuleFlags/host | 93 | 364.608 | 9.086 | 10.151 | 351.740 | 125.334 | 351.330 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 576.269 | 14.852 | 29.899 | 554.894 | 156.921 | 554.452 |
| bsp-user-messages/readCommonModuleFlags/toHost | 93 | 176.867 | 9.713 | 24.159 | 174.518 | 32.605 | 174.487 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 34.794 | 1.900 | 8.183 | 34.794 | 2.749 | 34.794 |
| common-module-type/readConfiguration/host | 1627 | 22.702 | 0.015 | 4.660 | 19.243 | 13.601 | 19.243 |
| common-module-type/readConfiguration/open | 1627 | 3963.666 | 3.088 | 440.001 | 2049.830 | 1067.002 | 2049.612 |
| common-module-type/readConfiguration/toHost | 1627 | 3897.374 | 3.034 | 439.918 | 2023.865 | 1049.553 | 2023.647 |
| common-module-type/readConfiguration/toWorker | 1627 | 43.590 | 0.054 | 0.705 | 42.179 | 25.512 | 42.179 |
| query-ambiguous-field/readKnownBatch.readQueryTable/host | 6304 | 16157.526 | 0.714 | 2031.624 | 4098.639 | 367.331 | 4094.094 |
| query-ambiguous-field/readKnownBatch.readQueryTable/open | 6304 | 26834.543 | 6.137 | 2036.010 | 12314.075 | 1662.022 | 12294.596 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toHost | 6304 | 9950.885 | 5.449 | 75.289 | 8222.144 | 1277.150 | 8205.135 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toWorker | 6304 | 726.132 | 0.241 | 7.654 | 718.240 | 109.486 | 716.602 |
| query-ambiguous-field/readQueryTable/host | 4767 | 1257.232 | 0.547 | 8.602 | 1257.232 | 200.590 | 1248.047 |
| query-ambiguous-field/readQueryTable/open | 4767 | 7625.495 | 4.431 | 27.875 | 6284.600 | 975.321 | 6217.604 |
| query-ambiguous-field/readQueryTable/toHost | 4767 | 5782.073 | 3.955 | 27.301 | 4920.634 | 738.463 | 4867.240 |
| query-ambiguous-field/readQueryTable/toWorker | 4767 | 586.190 | 0.225 | 9.710 | 585.532 | 87.936 | 580.331 |
| query-ambiguous-field/readQueryType/host | 4579 | 1521.144 | 0.346 | 549.716 | 1510.482 | 434.310 | 1509.818 |
| query-ambiguous-field/readQueryType/open | 4579 | 8025.980 | 4.961 | 553.901 | 6525.794 | 1065.265 | 6521.836 |
| query-ambiguous-field/readQueryType/toHost | 4579 | 6152.536 | 4.429 | 26.329 | 4984.035 | 628.237 | 4980.972 |
| query-ambiguous-field/readQueryType/toWorker | 4579 | 352.300 | 0.101 | 11.603 | 341.653 | 39.428 | 341.389 |
| query-composite-reference-field-coverage/readQueryTable/host | 8 | 3.515 | 1.139 | 1.139 | 3.515 | 0.513 | 3.515 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 18.230 | 9.133 | 9.133 | 18.230 | 0.703 | 18.230 |
| query-composite-reference-field-coverage/readQueryTable/toHost | 8 | 13.629 | 8.514 | 8.514 | 13.629 | 0.074 | 13.629 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 1.086 | 0.273 | 0.273 | 1.086 | 0.115 | 1.086 |
| query-composite-reference-field-coverage/readQueryType/host | 10229 | 3856.262 | 0.255 | 864.799 | 2076.142 | 616.970 | 2072.515 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 16047.970 | 4.344 | 869.420 | 10892.200 | 1792.661 | 10871.670 |
| query-composite-reference-field-coverage/readQueryType/toHost | 10229 | 11571.277 | 4.004 | 45.235 | 8912.686 | 1204.101 | 8901.628 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10229 | 620.431 | 0.080 | 11.441 | 614.056 | 90.159 | 608.061 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/host | 857 | 705.125 | 1.049 | 108.575 | 700.336 | 418.920 | 697.830 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/open | 857 | 2869.245 | 6.564 | 867.912 | 2796.478 | 1135.732 | 2790.435 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toHost | 857 | 2090.940 | 5.125 | 867.660 | 2065.525 | 720.751 | 2062.377 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toWorker | 857 | 73.180 | 0.121 | 6.489 | 73.028 | 17.907 | 72.639 |
| read-attributes-by-reference/readMetadataMembers/host | 16008 | 13088.483 | 0.585 | 271.363 | 9788.191 | 4848.977 | 9759.783 |
| read-attributes-by-reference/readMetadataMembers/open | 16008 | 44745.750 | 7.773 | 859.178 | 25073.895 | 7198.266 | 25004.359 |
| read-attributes-by-reference/readMetadataMembers/toHost | 16008 | 30765.481 | 5.789 | 858.976 | 19687.452 | 4387.169 | 19630.711 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 16008 | 891.786 | 0.087 | 6.651 | 887.732 | 170.658 | 883.999 |
| read-attributes-by-reference/readMetadataOwner/host | 2744 | 2498.554 | 0.262 | 2013.460 | 2496.266 | 99.134 | 2495.102 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 7855.649 | 6.262 | 2023.052 | 6520.565 | 874.929 | 6506.280 |
| read-attributes-by-reference/readMetadataOwner/toHost | 2744 | 5197.655 | 5.820 | 31.196 | 4089.329 | 758.881 | 4076.491 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 159.440 | 0.073 | 12.983 | 159.264 | 42.281 | 158.983 |
| read-attributes-by-reference/resolveMetadataType/host | 1112 | 131.254 | 0.192 | 0.649 | 131.254 | 27.613 | 130.593 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 2446.234 | 6.343 | 35.008 | 2261.168 | 404.039 | 2253.993 |
| read-attributes-by-reference/resolveMetadataType/toHost | 1112 | 2207.059 | 6.057 | 34.786 | 2041.242 | 357.069 | 2034.998 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 107.921 | 0.084 | 13.230 | 107.796 | 20.896 | 107.389 |
| right-delete/readRoleRights/host | 769 | 983.093 | 1.878 | 16.363 | 981.839 | 165.678 | 981.839 |
| right-delete/readRoleRights/open | 769 | 2022.290 | 3.910 | 26.875 | 1982.444 | 315.276 | 1982.240 |
| right-delete/readRoleRights/toHost | 769 | 479.315 | 0.972 | 20.080 | 465.733 | 57.441 | 465.733 |
| right-delete/readRoleRights/toWorker | 769 | 559.882 | 1.097 | 3.490 | 559.882 | 93.164 | 559.678 |
| right-delete/resolveLocations/host | 37 | 0.977 | 0.043 | 0.079 | 0.977 | 0.194 | 0.977 |
| right-delete/resolveLocations/open | 37 | 322.113 | 28.528 | 29.371 | 307.772 | 41.123 | 307.772 |
| right-delete/resolveLocations/toHost | 37 | 319.365 | 28.475 | 29.306 | 305.175 | 40.647 | 305.175 |
| right-delete/resolveLocations/toWorker | 37 | 1.771 | 0.143 | 0.166 | 1.771 | 0.283 | 1.771 |
| right-interactive-delete/readRoleRights/host | 771 | 731.653 | 1.476 | 2.665 | 731.653 | 94.787 | 731.653 |
| right-interactive-delete/readRoleRights/open | 771 | 6193.536 | 16.735 | 278.710 | 4896.686 | 637.649 | 4896.221 |
| right-interactive-delete/readRoleRights/toHost | 771 | 4901.861 | 14.652 | 277.138 | 3943.880 | 510.039 | 3943.532 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 560.023 | 1.078 | 4.293 | 559.966 | 75.615 | 559.773 |
| right-interactive-delete/resolveLocations/host | 1 | 0.020 | 0.020 | 0.020 | 0.020 | 0.000 | 0.020 |
| right-interactive-delete/resolveLocations/open | 1 | 2.081 | 2.081 | 2.081 | 2.081 | 0.000 | 2.081 |
| right-interactive-delete/resolveLocations/toHost | 1 | 2.005 | 2.005 | 2.005 | 2.005 | 0.000 | 2.005 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.056 | 0.056 | 0.056 | 0.056 | 0.000 | 0.056 |
| right-predefined-data-deletion/readRoleRights/host | 771 | 729.899 | 1.489 | 2.134 | 729.899 | 130.754 | 729.899 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 6942.714 | 17.594 | 268.253 | 5407.274 | 754.525 | 5406.583 |
| right-predefined-data-deletion/readRoleRights/toHost | 771 | 5840.003 | 15.776 | 266.839 | 4686.873 | 617.595 | 4686.182 |
| right-predefined-data-deletion/readRoleRights/toWorker | 771 | 372.813 | 0.716 | 3.196 | 372.813 | 70.312 | 372.689 |
| right-related-role-consistency/listMetadata/host | 271 | 20.915 | 0.110 | 4.162 | 20.915 | 1.114 | 20.915 |
| right-related-role-consistency/listMetadata/open | 271 | 2100.361 | 19.852 | 38.727 | 1924.423 | 130.487 | 1924.019 |
| right-related-role-consistency/listMetadata/toHost | 271 | 1585.216 | 18.491 | 37.303 | 1485.149 | 95.239 | 1484.875 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 494.230 | 2.573 | 3.033 | 484.185 | 38.995 | 484.055 |
| right-related-role-consistency/readRoleRights/host | 334 | 53.335 | 0.411 | 0.672 | 53.335 | 3.743 | 53.335 |
| right-related-role-consistency/readRoleRights/open | 334 | 8043.433 | 38.138 | 59.951 | 5390.729 | 455.863 | 5390.171 |
| right-related-role-consistency/readRoleRights/toHost | 334 | 2355.199 | 20.494 | 36.469 | 2065.250 | 118.503 | 2065.176 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 5634.899 | 20.783 | 24.514 | 4942.828 | 421.491 | 4942.270 |
| right-related-role-consistency/resolveLocations/host | 31 | 0.961 | 0.051 | 0.052 | 0.961 | 0.064 | 0.961 |
| right-related-role-consistency/resolveLocations/open | 31 | 267.395 | 25.913 | 36.270 | 265.142 | 30.967 | 265.142 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 258.123 | 25.850 | 36.191 | 255.953 | 30.263 | 255.953 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 8.312 | 2.195 | 2.699 | 8.309 | 0.639 | 8.309 |
| right-subordinate-register-update/readMetadataProperties/host | 1075 | 7035.983 | 31.413 | 220.507 | 5061.153 | 1537.954 | 5059.860 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 11615.843 | 39.233 | 450.112 | 7226.170 | 1631.455 | 7224.215 |
| right-subordinate-register-update/readMetadataProperties/toHost | 1075 | 4508.898 | 13.522 | 263.317 | 3692.253 | 564.868 | 3691.538 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 70.963 | 0.086 | 5.704 | 70.342 | 15.639 | 70.340 |
| right-subordinate-register-update/readMetadataRelations/host | 116 | 61.115 | 4.688 | 5.665 | 61.115 | 12.047 | 61.115 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 1011.140 | 18.038 | 21.171 | 1011.140 | 165.803 | 1010.994 |
| right-subordinate-register-update/readMetadataRelations/toHost | 116 | 940.103 | 17.749 | 20.967 | 940.103 | 151.880 | 939.956 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 9.923 | 0.129 | 0.290 | 9.923 | 1.876 | 9.923 |
| right-subordinate-register-update/readRoleRights/host | 602 | 526.977 | 1.425 | 2.068 | 526.977 | 102.980 | 526.977 |
| right-subordinate-register-update/readRoleRights/open | 602 | 6338.505 | 17.062 | 171.714 | 4335.793 | 774.187 | 4335.180 |
| right-subordinate-register-update/readRoleRights/toHost | 602 | 4035.775 | 12.956 | 168.368 | 3073.454 | 542.633 | 3072.901 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 1775.754 | 3.960 | 5.836 | 1759.382 | 346.393 | 1759.027 |
| virtual-table-filters/readQueryType/host | 1895 | 1284.062 | 1.014 | 676.978 | 1252.461 | 411.381 | 1246.425 |
| virtual-table-filters/readQueryType/open | 1895 | 3919.096 | 5.817 | 680.867 | 3615.106 | 675.671 | 3600.887 |
| virtual-table-filters/readQueryType/toHost | 1895 | 2504.823 | 4.329 | 28.743 | 2325.356 | 258.490 | 2317.782 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 130.211 | 0.149 | 1.007 | 130.062 | 15.079 | 129.454 |

## Пакетные чтения

Логические позиции включают попадания в кэш и повторы. Промахи — позиции в отправленных пакетах. Ошибки и отмены считаются по позициям. Открытое ожидание суммируется по конвертам и может перекрываться с работой CPU.

| Вид | Логические | Попадания/повторы | Промахи | Worker → Host | Host → Worker | 1 | 2 | 3+ | Макс. | Ошибки | Отмены | Открыто, мс |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| readQueryTable | 63222 | 55877 | 7345 | 6304 | 6304 | 5599 | 522 | 183 | 26 | 0 | 0 | 26834.543 |
| readMetadataMembers | 2038 | 1001 | 1037 | 857 | 857 | 829 | 8 | 20 | 19 | 0 | 0 | 2869.245 |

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
| bsl.backlog | 856 |
| bsl.fast | 8651 |
| groups | 18891 |
| inventoryRetry | 0 |
| logical.readMetadataMembers | 2038 |
| logical.readQueryTable | 63222 |
| observed | 12276 |
| query.bypass | 98 |
| query.cached | 10929 |
| query.loader | 0 |
| query.reread | 0 |
| query.rereadTypes | 0 |
| query.shared | 3 |
| query.sharedTypes | 0 |
| retryPairs | 0 |
| rights.cached | 935 |
| rights.extensionIndex | 1 |
| rights.first | 1 |
| rights.loader | 0 |
| rights.reuse | 933 |
| rights.shared | 0 |

## CPU и память

Задержка цикла Host p95 / максимум — 27.984 / 457.966 мс. Наблюдаемый пик heap Host / RSS процесса — 2257.613 / 4157.445 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Dispatcher · всего 8554, Code Style 111, датчики 11

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/dispatcher:dispatch@127 | 79 |
| workers/dispatcher:<anonymous>@188 | 10 |
| core/kindQueues:take@28 | 6 |
| workers/dispatcher:reply@66 | 5 |
| workers/dispatcher:admit@98 | 5 |
| workers/dispatcher:<anonymous>@101 | 3 |
| workers/dispatcher:<anonymous>@332 | 2 |
| workers/dispatcher:drained@92 | 1 |

### Host · всего 8518, Code Style 3320, датчики 57

| Функция и строка сборки | Сэмплы |
|---|---|
| sources/freshness/inputGroups:add@15704 | 333 |
| core/metadata/roleRights:selectRoleRights@823 | 315 |
| core/store/contracts:pairKey@16576 | 121 |
| core/metadata/roleRights:<anonymous>@837 | 121 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@36421 | 91 |
| sources/metadata/metadataInventory:candidateIdentity@34955 | 73 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@35176 | 61 |
| execution/engine:checkTarget@16331 | 57 |
| sources/freshness/inputs:resolve@5050 | 56 |
| core/metadata/metadataPropertyKeys:itemPath@35900 | 55 |
| sources/metadata/metadataObjectSource:members@37308 | 53 |
| sources/metadata/metadataSource:read@38887 | 46 |
| core/store/results:sameShape@20756 | 43 |
| core/store/results:<anonymous>@20774 | 43 |
| sources/metadata/composition/metadataComposition:prepare@35429 | 40 |
| core/store/resultCoverage:unitKey@20529 | 39 |
| core/settings:effectiveRule@4425 | 39 |
| sources/bsl/bslSource:walk2@26574 | 37 |
| sources/metadata/metadataObjectSource:<anonymous>@37329 | 31 |
| cache/internal:getOrCreate@4796 | 31 |
| sources/metadata/composition/metadataComposition:readGroup@35515 | 29 |
| sources/project/projectSource:<anonymous>@3929 | 29 |
| sources/project/projectSource:excludedDirectory@3833 | 28 |
| analysis/metadata/resolveTypes:visit2@11081 | 28 |
| sources/metadata/composition/metadataComposition:lookup@35269 | 27 |

### Worker1 · всего 8613, Code Style 1836, датчики 14

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 196 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 182 |
| core/freezeSnapshot:freezeSnapshot@4113 | 154 |
| ruleApi/metadataApi:remember@10056 | 126 |
| ruleApi/roleRightsResult:rightKey@9751 | 103 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 86 |
| analysis/bsl/tokenize:emit@4161 | 64 |
| analysis/bsl/tokenize:tokenize@4155 | 57 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 49 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 48 |
| workers/workerTransport:post@11744 | 40 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 34 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 25 |
| execution/targetRunner:runTarget@10448 | 23 |
| ruleApi/roleRightsResult:candidateKey@9748 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 18 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 18 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 18 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 17 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 17 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 16 |
| analysis/sdbl/queryMetadata:remember@6558 | 12 |
| analysis/sdbl/syntax/extractQueryLiterals:decodeLiteral@5596 | 12 |
| execution/normalizeIssues:normalizeIssues@10343 | 12 |
| execution/targetRunner:assertActive@10554 | 12 |

### Worker2 · всего 8609, Code Style 1692, датчики 12

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 160 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 160 |
| core/freezeSnapshot:freezeSnapshot@4113 | 116 |
| ruleApi/roleRightsResult:rightKey@9751 | 107 |
| ruleApi/metadataApi:remember@10056 | 105 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 83 |
| analysis/bsl/tokenize:tokenize@4155 | 74 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 52 |
| analysis/bsl/tokenize:emit@4161 | 47 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 41 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 37 |
| workers/workerTransport:post@11744 | 35 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 25 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 22 |
| ruleApi/roleRightsResult:candidateKey@9748 | 21 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 20 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 19 |
| execution/targetRunner:runTarget@10448 | 17 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 17 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 14 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 13 |
| analysis/bsl/analyzeBsl:<anonymous>@4419 | 13 |
| analysis/bsl/analyzeBsl:parseBodies@4300 | 12 |
| analysis/sdbl/queryMetadata:remember@6558 | 11 |

### Worker3 · всего 8577, Code Style 1695, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 175 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 140 |
| core/freezeSnapshot:freezeSnapshot@4113 | 135 |
| ruleApi/metadataApi:remember@10056 | 133 |
| ruleApi/roleRightsResult:rightKey@9751 | 88 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 71 |
| analysis/bsl/tokenize:tokenize@4155 | 51 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 44 |
| analysis/bsl/tokenize:emit@4161 | 39 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 39 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 33 |
| workers/workerTransport:post@11744 | 27 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 25 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 25 |
| ruleApi/roleRightsResult:candidateKey@9748 | 22 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 22 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 20 |
| cache/internal:getOrCreate@4459 | 18 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 17 |
| analysis/sdbl/queryMetadata:remember@6558 | 17 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 16 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 15 |
| execution/targetRunner:runTarget@10448 | 13 |
| execution/normalizeIssues:normalizeIssues@10343 | 13 |
| analysis/sdbl/values/queryFieldPath:include@6433 | 12 |

### Worker4 · всего 8597, Code Style 1750, датчики 13

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 183 |
| workers/workerTransport:get isCancellationRequested@11712 | 180 |
| core/freezeSnapshot:freezeSnapshot@4113 | 155 |
| ruleApi/metadataApi:remember@10056 | 111 |
| ruleApi/roleRightsResult:rightKey@9751 | 97 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 81 |
| analysis/bsl/tokenize:emit@4161 | 56 |
| analysis/bsl/tokenize:tokenize@4155 | 55 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 53 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 35 |
| workers/workerTransport:post@11744 | 29 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 21 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 19 |
| execution/normalizeIssues:normalizeIssues@10343 | 18 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 18 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 18 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 18 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 17 |
| ruleApi/roleRightsResult:candidateKey@9748 | 16 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 16 |
| execution/targetRunner:runTarget@10448 | 15 |
| execution/targetRunner:checkCancellation@10559 | 15 |
| analysis/sdbl/resolution/resolveQuerySelect:source@8349 | 13 |

### Worker5 · всего 8612, Code Style 1931, датчики 10

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 207 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 179 |
| core/freezeSnapshot:freezeSnapshot@4113 | 144 |
| ruleApi/metadataApi:remember@10056 | 142 |
| ruleApi/roleRightsResult:rightKey@9751 | 132 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 88 |
| analysis/bsl/tokenize:emit@4161 | 58 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 58 |
| analysis/bsl/tokenize:tokenize@4155 | 55 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 48 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 36 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 33 |
| workers/workerTransport:post@11744 | 30 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 30 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 25 |
| ruleApi/roleRightsResult:candidateKey@9748 | 21 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 19 |
| execution/normalizeIssues:normalizeIssues@10343 | 18 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 18 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 15 |
| execution/targetRunner:runTarget@10448 | 15 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 14 |
| ruleApi/metadataApiMembers:readOwner@9481 | 14 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 13 |

### Worker6 · всего 8612, Code Style 1759, датчики 14

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 175 |
| workers/workerTransport:get isCancellationRequested@11712 | 173 |
| ruleApi/metadataApi:remember@10056 | 135 |
| core/freezeSnapshot:freezeSnapshot@4113 | 122 |
| ruleApi/roleRightsResult:rightKey@9751 | 105 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 77 |
| analysis/bsl/tokenize:tokenize@4155 | 59 |
| analysis/bsl/tokenize:emit@4161 | 52 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 38 |
| workers/workerTransport:post@11744 | 37 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 37 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 31 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 28 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 22 |
| execution/normalizeIssues:normalizeIssues@10343 | 22 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 21 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 19 |
| cache/internal:getOrCreate@4459 | 16 |
| execution/targetRunner:assertActive@10554 | 15 |
| ruleApi/roleRightsResult:candidateKey@9748 | 15 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 15 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8280 | 14 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 13 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 13 |

### Worker7 · всего 8603, Code Style 1900, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 192 |
| workers/workerTransport:get isCancellationRequested@11712 | 185 |
| ruleApi/metadataApi:remember@10056 | 159 |
| core/freezeSnapshot:freezeSnapshot@4113 | 143 |
| ruleApi/roleRightsResult:rightKey@9751 | 95 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 77 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 65 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 55 |
| analysis/bsl/tokenize:tokenize@4155 | 55 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 50 |
| analysis/bsl/tokenize:emit@4161 | 46 |
| workers/workerTransport:post@11744 | 36 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 33 |
| ruleApi/roleRightsResult:candidateKey@9748 | 24 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 22 |
| execution/normalizeIssues:normalizeIssues@10343 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 20 |
| execution/targetRunner:assertActive@10554 | 20 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 20 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 19 |
| execution/targetRunner:runTarget@10448 | 16 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 15 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:rebaseDirectField@7876 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:canProvide@8144 | 14 |

### Worker8 · всего 8579, Code Style 1743, датчики 13

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 190 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 185 |
| core/freezeSnapshot:freezeSnapshot@4113 | 113 |
| ruleApi/roleRightsResult:rightKey@9751 | 108 |
| ruleApi/metadataApi:remember@10056 | 103 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 93 |
| analysis/bsl/tokenize:tokenize@4155 | 86 |
| analysis/bsl/tokenize:emit@4161 | 53 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 47 |
| workers/workerTransport:post@11744 | 40 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 29 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 29 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 28 |
| execution/normalizeIssues:normalizeIssues@10343 | 27 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 22 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 22 |
| ruleApi/roleRightsResult:candidateKey@9748 | 19 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 19 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 17 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 15 |
| cache/internal:getOrCreate@4459 | 15 |
| analysis/sdbl/queryMetadata:remember@6558 | 15 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 13 |
| execution/targetRunner:runTarget@10448 | 13 |
| analysis/bsl/analyzeBsl:parseBodies@4300 | 12 |
