# Горячий профиль УТ · detailed

Полный анализ — **44.208 с**. События commit с непустыми issueBuckets не было.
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

Состав ошибок и непроверенных пар сохранён в `exceptions.json`.

Пары — только счётчики, идентичность не доказана. SHA-256 · `051ace23c74497cdd22bb1afe90fd1b4a72856e615c396ac0ef67ad94150eb52`

Замечания — только счётчики, идентичность не доказана. SHA-256 · `05df49a20190c295316d67c2051d9c7b231d25d342dd1861ea6e6f69f3c77741`

## Условия

2026-12-21T13:37:22.976Z · ut74 · SHA `78dc2067e2d34dc77370d6b8857b9ea80ef582d4`

Стенд `210e9328fa31d48d625e8063d36c41b959c31b786169c6db1ec62f485fdd3cd1`

Правила `0f403c292660bb43228abff040e8eafd282fd1c96e96c67f953c64296fef0b59`

Настройки `085e2b12e3aaf3ccfb7060774c611cb62eb7d66434d09a2b94f61941c23d1643`

| Параметр | Значение |
|---|---|
| workers | 4 |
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

Отпечаток диагностической сборки `05780036898e7952cad63810eb40409513386935a97c9ccfb6754ca91b067983`.

Отпечаток продуктовых изменений рабочей копии `071362d7f96ebae425141a6a7ff9ed3773eff7864870206160d8c1b0ba125fb1`.

## Доставка, окно и завершение

Маршрут #80 подтверждён. Прямой обмен данными: Worker↔Host, Worker↔Data, результат: Worker→Host. Назначения через диспетчер: 12276, прямые назначения: 0, порции BSL: 541, ответы на промежуточном порту: 0.

Сопоставлено физических пересылок · запросы 55266, ответы 55266, результаты 12276. Полных пар запрос–ответ — 55266.

Наблюдавшиеся лимиты допуска — 12, зарегистрированных перед стартом горячего прохода — 4, пик зарегистрированных доступных диспетчеру Worker — 4, пик занятых мест — 12.

Запросов метаданных через Host — 0, напрямую в Data — 55197, из BSL — 48861. Метазаданий подготовлено на Host — 0, Data → диспетчер — 3625.

Data → диспетчер · отправлено 3625, получено 3625, принято 3625, выдано 3625. Повторных отправок 0, повторных получений 0.

| Событие от начала прохода | мс |
|---|---|
| inventoryDone | 7256.841 |
| producerEnd | 7256.849 |
| resultSent | 43842.416 |
| resultCallback | 43842.498 |
| acceptEnd | 43854.293 |
| release | 43854.416 |
| workerFree | 43842.481 |
| drainAccepted | 39995.501 |
| producerDrained | 39995.531 |
| routesSettled | 43895.180 |
| scanReturned | 44207.927 |
| releaseObserved | 43854.416 |

release учитывает выпуски до возврата scanProject. releaseObserved включает наблюдённые поздние выпуски. После возврата зафиксировано 0 выпусков, без отметки выпуска осталось 0 допущенных операций.

### Совместные состояния

Строки разбивают шкалу на непересекающиеся участки. Активность отмечает границы исполнения в Worker. Свободный Worker доступен диспетчеру для нового назначения. Между окончанием вычисления и освобождением Worker может оставаться назначенным. Полное окно допуска не мешает назначать уже готовые задания. Входящие описания входят в занятые места только после допуска.

| Активных | Свободных | Мест занято | Полное окно | Готовая работа | Входящий запас | мс |
|---|---|---|---|---|---|---|
| 0 | 0 | 12 | true | false | true | 0.197 |
| 0 | 0 | 12 | true | true | true | 0.044 |
| 0 | 1 | 12 | true | false | true | 0.498 |
| 0 | 1 | 12 | true | true | true | 0.017 |
| 0 | 2 | 11 | false | false | true | 0.008 |
| 0 | 2 | 12 | true | false | false | 0.022 |
| 0 | 2 | 12 | true | false | true | 4.905 |
| 0 | 2 | 12 | true | true | true | 0.036 |
| 0 | 3 | 1 | false | false | false | 0.084 |
| 0 | 3 | 11 | false | false | true | 0.077 |
| 0 | 3 | 12 | true | false | false | 0.666 |
| 0 | 3 | 12 | true | false | true | 63.575 |
| 0 | 3 | 12 | true | true | false | 0.003 |
| 0 | 3 | 12 | true | true | true | 0.269 |
| 0 | 3 | 5 | false | false | false | 0.093 |
| 0 | 4 | 0 | false | false | false | 355.791 |
| 0 | 4 | 0 | false | false | true | 0.012 |
| 0 | 4 | 1 | false | false | false | 17.085 |
| 0 | 4 | 1 | false | false | true | 0.035 |
| 0 | 4 | 10 | false | false | false | 0.353 |
| 0 | 4 | 10 | false | false | true | 0.002 |
| 0 | 4 | 11 | false | false | false | 0.380 |
| 0 | 4 | 11 | false | false | true | 2.716 |
| 0 | 4 | 12 | true | false | false | 505.116 |
| 0 | 4 | 12 | true | false | true | 851.425 |
| 0 | 4 | 12 | true | true | false | 0.023 |
| 0 | 4 | 12 | true | true | true | 2.305 |
| 0 | 4 | 2 | false | false | true | 0.020 |
| 0 | 4 | 3 | false | false | true | 0.004 |
| 0 | 4 | 4 | false | false | true | 0.003 |
| 0 | 4 | 5 | false | false | false | 0.091 |
| 0 | 4 | 5 | false | false | true | 0.004 |
| 0 | 4 | 5 | false | true | false | 0.013 |
| 0 | 4 | 6 | false | false | false | 0.321 |
| 0 | 4 | 6 | false | false | true | 0.002 |
| 0 | 4 | 7 | false | false | false | 0.343 |
| 0 | 4 | 7 | false | false | true | 0.002 |
| 0 | 4 | 8 | false | false | false | 0.361 |
| 0 | 4 | 8 | false | false | true | 0.002 |
| 0 | 4 | 9 | false | false | false | 0.347 |
| 0 | 4 | 9 | false | false | true | 0.002 |
| 1 | 0 | 11 | false | false | true | 0.001 |
| 1 | 0 | 11 | false | true | true | 0.002 |
| 1 | 0 | 12 | true | false | false | 0.050 |
| 1 | 0 | 12 | true | false | true | 1.882 |
| 1 | 0 | 12 | true | true | false | 0.067 |
| 1 | 0 | 12 | true | true | true | 1.476 |
| 1 | 1 | 11 | false | false | true | 0.010 |
| 1 | 1 | 12 | true | false | false | 0.048 |
| 1 | 1 | 12 | true | false | true | 12.840 |
| 1 | 1 | 12 | true | true | false | 0.002 |
| 1 | 1 | 12 | true | true | true | 0.245 |
| 1 | 2 | 11 | false | false | true | 0.121 |
| 1 | 2 | 12 | true | false | false | 0.351 |
| 1 | 2 | 12 | true | false | true | 124.458 |
| 1 | 2 | 12 | true | true | false | 0.002 |
| 1 | 2 | 12 | true | true | true | 0.596 |
| 1 | 2 | 5 | false | false | false | 0.179 |
| 1 | 3 | 1 | false | false | false | 4.569 |
| 1 | 3 | 11 | false | false | true | 2.302 |
| 1 | 3 | 12 | true | false | false | 8.163 |
| 1 | 3 | 12 | true | false | true | 967.980 |
| 1 | 3 | 12 | true | true | false | 0.008 |
| 1 | 3 | 12 | true | true | true | 4.262 |
| 1 | 3 | 2 | false | false | false | 0.779 |
| 1 | 3 | 3 | false | false | false | 0.334 |
| 1 | 3 | 4 | false | false | false | 0.454 |
| 1 | 3 | 5 | false | false | false | 0.633 |
| 1 | 3 | 5 | false | true | false | 0.005 |
| 2 | 0 | 11 | false | false | true | 0.024 |
| 2 | 0 | 11 | false | true | true | 0.145 |
| 2 | 0 | 12 | true | false | false | 0.031 |
| 2 | 0 | 12 | true | false | true | 24.237 |
| 2 | 0 | 12 | true | true | false | 7.637 |
| 2 | 0 | 12 | true | true | true | 78.259 |
| 2 | 1 | 11 | false | false | true | 0.197 |
| 2 | 1 | 12 | true | false | false | 0.153 |
| 2 | 1 | 12 | true | false | true | 165.803 |
| 2 | 1 | 12 | true | true | false | 0.310 |
| 2 | 1 | 12 | true | true | true | 4.220 |
| 2 | 2 | 11 | false | false | true | 2.547 |
| 2 | 2 | 12 | true | false | false | 4.250 |
| 2 | 2 | 12 | true | false | true | 1126.986 |
| 2 | 2 | 12 | true | true | true | 5.573 |
| 2 | 2 | 5 | false | false | false | 0.134 |
| 3 | 0 | 11 | false | false | true | 0.407 |
| 3 | 0 | 11 | false | true | true | 2.652 |
| 3 | 0 | 12 | true | false | false | 0.437 |
| 3 | 0 | 12 | true | false | true | 243.493 |
| 3 | 0 | 12 | true | true | false | 167.324 |
| 3 | 0 | 12 | true | true | true | 2039.622 |
| 3 | 1 | 11 | false | false | true | 2.852 |
| 3 | 1 | 12 | true | false | false | 11.665 |
| 3 | 1 | 12 | true | false | true | 1140.955 |
| 3 | 1 | 12 | true | true | false | 3.901 |
| 3 | 1 | 12 | true | true | true | 63.360 |
| 4 | 0 | 11 | false | false | true | 1.942 |
| 4 | 0 | 11 | false | true | true | 24.434 |
| 4 | 0 | 12 | true | false | false | 64.530 |
| 4 | 0 | 12 | true | false | true | 786.236 |
| 4 | 0 | 12 | true | true | false | 3054.834 |
| 4 | 0 | 12 | true | true | true | 32239.704 |

Открытый шаг обнаружения при свободном месте окна — 13.762 мс, из них без входящего запаса и готовой работы — 5.112 мс. Шаг включает ожидание и возобновление. Чтение и декодирование содержимого приведены в bsl.read, bsl.decode и bsl.decodeHost.

### Границы стадий, мс

post — наблюдаемая длительность вызова postMessage. Датчик охватывает всю синхронную работу вызова. delivery — от его возврата до callback. Она включает нативную доставку, десериализацию и планирование. Если callback опередил возврат, delivery равна нулю, а callbackBeforeReturn хранит перекрытие. Длительности отправки и перекрытия складывать нельзя.

sourceCall заканчивается возвратом Promise или значения либо выбросом. awaitOutcome заканчивается в существующем продолжении и охватывает ожидание и возобновление. callbackToSettle заканчивается передачей ответа ожидающему Promise. По этой метке нельзя установить момент возобновления логики правила. Пакетные строки считают сообщения целиком.

tailOverlap охватывает пересечение интервалов от p95 включительно с индикатором задержки Host и GC. Каждый момент учитывается один раз в пределах столбца. Совпадение во времени не устанавливает причину.

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| discovery.batchDelivery | 541 | 0 | 0.141 | 0.210 | 0.280 | 3.320 | 86.046 | 86.046 | 0.000 | 0.059 |
| discovery.nextCall | 542 | 0 | 0.003 | 0.028 | 0.041 | 20.563 | 23.802 | 23.802 | 16.851 | 0.000 |
| discovery.nextWait | 542 | 0 | 4.383 | 35.488 | 139.639 | 1022.109 | 7165.202 | 7165.202 | 186.017 | 192.883 |
| dispatcher.assignment.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.050 | 0.050 | 0.050 | 0.000 | 0.000 |
| dispatcher.assignment.delivery | 12276 | 0 | 0.051 | 0.100 | 0.332 | 15.091 | 958.551 | 943.717 | 8.149 | 14.952 |
| dispatcher.assignment.post | 12276 | 0 | 0.030 | 0.060 | 0.121 | 0.826 | 435.008 | 435.008 | 2.128 | 2.377 |
| dispatcher.assignment.sendToCallback | 12276 | 0 | 0.084 | 0.157 | 0.511 | 15.134 | 1393.509 | 1362.719 | 10.521 | 17.028 |
| host.gc | 327 | 0 | 3.332 | 6.749 | 9.177 | 27.166 | 1216.995 | 1216.995 | 42.636 | 155.318 |
| host.timerDelay | 1083 | 0 | 1.208 | 11.921 | 19.471 | 243.410 | 3664.295 | 3664.295 | 1360.039 | 68.186 |
| operation.accept | 18891 | missingBoundary 1 | 0.317 | 0.772 | 2.118 | 34.419 | 8055.418 | 8055.418 | 429.570 | 97.539 |
| operation.acceptToRelease | 18891 | missingBoundary 1 | 0.045 | 0.086 | 0.115 | 12.892 | 950.690 | 916.059 | 5.988 | 0.035 |
| operation.admission | 18892 | 0 | 98.290 | 29039.348 | 29981.357 | 32608.459 | 143837141.000 | 39995.981 | 3187.589 | 1083.929 |
| operation.admitToPreparation | 18891 | missingBoundary 1 | 1.203 | 4.480 | 7.308 | 247.456 | 31494.171 | 10359.224 | 742.187 | 546.868 |
| operation.assignmentToExecution | 12276 | missingBoundary 6616 | 0.085 | 0.158 | 0.514 | 15.136 | 1403.168 | 1372.068 | 10.653 | 17.203 |
| operation.computeEndToWorkerFree | 12276 | missingBoundary 6616 | 0.071 | 0.410 | 1.256 | 13.958 | 1681.767 | 1639.777 | 45.520 | 11.962 |
| operation.execution | 12276 | missingBoundary 6616 | 1.203 | 53.519 | 163.854 | 2506.509 | 159689.558 | 42400.674 | 3054.405 | 908.695 |
| operation.executionToAccept | 12276 | missingBoundary 6616 | 1.907 | 8.007 | 16.536 | 237.987 | 36840.113 | 15672.506 | 1109.632 | 337.783 |
| operation.preparation | 8651 | missingBoundary 10241 | 0.182 | 0.309 | 0.357 | 10.376 | 1729.874 | 1729.874 | 34.221 | 0.000 |
| operation.preparedToReady | 8651 | missingBoundary 10241 | 0.027 | 0.057 | 0.083 | 4.582 | 306.179 | 301.736 | 1.697 | 0.000 |
| operation.readyToAssignment | 12276 | missingBoundary 6616 | 4.686 | 89.243 | 157.470 | 2507.811 | 253532.979 | 37701.351 | 1946.295 | 306.711 |
| operation.reservation | 18892 | 0 | 8.905 | 105.078 | 260.981 | 2599.250 | 525915.541 | 43852.124 | 3362.038 | 858.122 |
| operation.reservationUnmeasured | 10241 | 0 | 1.774 | 7.639 | 27.443 | 2497.204 | 31913.391 | 14876.663 | 569.471 | 251.069 |
| result.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.566 | 0.566 | 0.566 | 0.000 | 0.000 |
| result.delivery | 12276 | 0 | 1.112 | 6.707 | 14.642 | 235.508 | 27451.340 | 11060.306 | 981.897 | 388.229 |
| result.post | 12276 | 0 | 0.024 | 0.338 | 1.163 | 13.748 | 1106.191 | 1091.444 | 41.340 | 10.304 |
| result.restore | 12276 | 0 | 0.011 | 0.045 | 0.123 | 5.117 | 215.462 | 215.462 | 10.379 | 0.000 |
| result.sendToCallback | 12276 | 0 | 1.197 | 6.841 | 14.769 | 236.802 | 28556.964 | 11840.198 | 993.776 | 384.632 |
| source.awaitOutcome | 69 | missingBoundary 55197 | 0.150 | 1.832 | 14.677 | 14.677 | 39.132 | 27.344 | 0.000 | 3.047 |
| source.callbackToHandler | 55266 | 0 | 0.002 | 0.153 | 0.389 | 12.020 | 1229.683 | 1169.836 | 37.342 | 27.274 |
| source.callbackToSettle | 55266 | 0 | 0.002 | 0.004 | 0.006 | 0.113 | 117.014 | 116.926 | 1.091 | 0.776 |
| source.handlerToCall | 69 | missingBoundary 55197 | 0.008 | 0.015 | 0.024 | 0.024 | 0.643 | 0.643 | 0.000 | 0.000 |
| source.metadata.request.delivery | 55197 | 0 | 0.041 | 1.135 | 2.755 | 34.378 | 14134.030 | 9852.571 | 311.036 | 97.595 |
| source.outcomeToSend | 69 | missingBoundary 55197 | 0.004 | 0.007 | 0.012 | 0.012 | 0.293 | 0.293 | 0.000 | 0.000 |
| source.request.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 0.479 | 0.957 | 0.957 | 0.479 | 0.000 |
| source.request.delivery | 55266 | 0 | 0.042 | 1.137 | 2.765 | 202.719 | 14662.389 | 10066.333 | 500.554 | 117.277 |
| source.request.post | 55266 | 0 | 0.008 | 0.012 | 0.019 | 1.727 | 463.737 | 461.373 | 4.005 | 3.160 |
| source.request.sendToCallback | 55266 | 0 | 0.050 | 1.144 | 2.772 | 202.727 | 15125.169 | 10449.544 | 502.281 | 117.505 |
| source.response.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 1.188 | 5.297 | 5.297 | 0.000 | 0.000 |
| source.response.delivery | 55266 | 0 | 0.029 | 0.300 | 0.674 | 18.307 | 4708.595 | 4534.707 | 242.732 | 62.451 |
| source.response.post | 55266 | 0 | 0.013 | 0.197 | 0.466 | 12.730 | 3378.182 | 3377.978 | 315.133 | 50.087 |
| source.response.sendToCallback | 55266 | 0 | 0.046 | 0.548 | 1.358 | 19.411 | 8081.480 | 7675.682 | 527.475 | 108.384 |
| source.sourceCall | 69 | missingBoundary 55197 | 0.122 | 0.195 | 0.248 | 0.248 | 8.753 | 8.753 | 0.000 | 0.000 |

#### Запросы по правилам и видам

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| source.bsp-predefined-values/scalar.readCommonModuleFlags.awaitOutcome | 0 | missingBoundary 265 | — | — | — | — | — | — | — | — |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToHandler | 265 | 0 | 0.174 | 0.339 | 0.772 | 2.794 | 53.801 | 53.801 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToSettle | 265 | 0 | 0.004 | 0.007 | 0.023 | 0.027 | 1.230 | 1.230 | 0.050 | 0.023 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.handlerToCall | 0 | missingBoundary 265 | — | — | — | — | — | — | — | — |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.outcomeToSend | 0 | missingBoundary 265 | — | — | — | — | — | — | — | — |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.delivery | 265 | 0 | 0.039 | 0.541 | 2.103 | 3.894 | 36.924 | 36.924 | 0.382 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.post | 265 | 0 | 0.010 | 0.016 | 0.029 | 0.212 | 3.029 | 3.029 | 0.084 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.sendToCallback | 265 | 0 | 0.048 | 0.551 | 2.111 | 3.906 | 39.953 | 39.953 | 0.391 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.delivery | 265 | 0 | 0.026 | 0.081 | 0.630 | 0.842 | 13.625 | 13.625 | 0.800 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.post | 265 | 0 | 0.010 | 0.019 | 0.024 | 0.061 | 3.035 | 3.035 | 0.065 | 0.022 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.sendToCallback | 265 | 0 | 0.040 | 0.098 | 0.646 | 0.857 | 16.660 | 16.660 | 0.816 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.sourceCall | 0 | missingBoundary 265 | — | — | — | — | — | — | — | — |
| source.bsp-user-messages/scalar.readCommonModuleFlags.awaitOutcome | 0 | missingBoundary 93 | — | — | — | — | — | — | — | — |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToHandler | 93 | 0 | 0.170 | 0.429 | 0.826 | 0.826 | 18.530 | 18.530 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToSettle | 93 | 0 | 0.004 | 0.007 | 0.024 | 0.024 | 0.456 | 0.456 | 0.007 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.handlerToCall | 0 | missingBoundary 93 | — | — | — | — | — | — | — | — |
| source.bsp-user-messages/scalar.readCommonModuleFlags.outcomeToSend | 0 | missingBoundary 93 | — | — | — | — | — | — | — | — |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.delivery | 93 | 0 | 0.035 | 0.347 | 0.955 | 0.955 | 8.302 | 8.302 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.post | 93 | 0 | 0.010 | 0.018 | 0.039 | 0.039 | 1.040 | 1.040 | 0.000 | 0.024 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.sendToCallback | 93 | 0 | 0.045 | 0.356 | 0.965 | 0.965 | 9.341 | 9.341 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.delivery | 93 | 0 | 0.026 | 0.242 | 10.857 | 10.857 | 17.982 | 17.982 | 0.351 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.post | 93 | 0 | 0.011 | 0.016 | 0.020 | 0.020 | 1.033 | 1.033 | 0.016 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.sendToCallback | 93 | 0 | 0.040 | 0.249 | 10.867 | 10.867 | 19.015 | 19.015 | 0.367 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.sourceCall | 0 | missingBoundary 93 | — | — | — | — | — | — | — | — |
| source.common-module-type/scalar.readConfiguration.awaitOutcome | 0 | missingBoundary 1627 | — | — | — | — | — | — | — | — |
| source.common-module-type/scalar.readConfiguration.callbackToHandler | 1627 | 0 | 0.005 | 0.009 | 0.013 | 0.103 | 9.084 | 9.084 | 0.010 | 0.035 |
| source.common-module-type/scalar.readConfiguration.callbackToSettle | 1627 | 0 | 0.002 | 0.003 | 0.004 | 0.020 | 3.444 | 3.441 | 0.004 | 0.019 |
| source.common-module-type/scalar.readConfiguration.handlerToCall | 0 | missingBoundary 1627 | — | — | — | — | — | — | — | — |
| source.common-module-type/scalar.readConfiguration.outcomeToSend | 0 | missingBoundary 1627 | — | — | — | — | — | — | — | — |
| source.common-module-type/scalar.readConfiguration.request.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.delivery | 1627 | 0 | 0.038 | 0.646 | 1.898 | 11.988 | 288.531 | 265.859 | 6.226 | 8.594 |
| source.common-module-type/scalar.readConfiguration.request.post | 1627 | 0 | 0.005 | 0.009 | 0.012 | 0.257 | 9.718 | 9.697 | 0.000 | 0.009 |
| source.common-module-type/scalar.readConfiguration.request.sendToCallback | 1627 | 0 | 0.044 | 0.653 | 1.902 | 11.994 | 298.248 | 275.044 | 6.247 | 8.610 |
| source.common-module-type/scalar.readConfiguration.response.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.delivery | 1627 | 0 | 0.012 | 0.043 | 0.053 | 0.503 | 29.983 | 29.629 | 0.142 | 0.093 |
| source.common-module-type/scalar.readConfiguration.response.post | 1627 | 0 | 0.007 | 0.010 | 0.012 | 0.030 | 11.211 | 11.211 | 0.022 | 0.044 |
| source.common-module-type/scalar.readConfiguration.response.sendToCallback | 1627 | 0 | 0.019 | 0.051 | 0.065 | 0.513 | 41.194 | 40.674 | 0.107 | 0.111 |
| source.common-module-type/scalar.readConfiguration.sourceCall | 0 | missingBoundary 1627 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/batch.readQueryTable.awaitOutcome | 0 | missingBoundary 6304 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/batch.readQueryTable.callbackToHandler | 6304 | 0 | 0.003 | 0.324 | 0.703 | 6.982 | 480.009 | 472.270 | 13.091 | 7.275 |
| source.query-ambiguous-field/batch.readQueryTable.callbackToSettle | 6304 | 0 | 0.002 | 0.004 | 0.006 | 0.065 | 14.686 | 14.686 | 0.123 | 0.131 |
| source.query-ambiguous-field/batch.readQueryTable.handlerToCall | 0 | missingBoundary 6304 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/batch.readQueryTable.outcomeToSend | 0 | missingBoundary 6304 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/batch.readQueryTable.request.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.request.delivery | 6304 | 0 | 0.040 | 0.683 | 2.513 | 17.958 | 1247.845 | 1183.104 | 61.392 | 20.466 |
| source.query-ambiguous-field/batch.readQueryTable.request.post | 6304 | 0 | 0.010 | 0.015 | 0.024 | 1.727 | 66.605 | 66.599 | 0.589 | 0.727 |
| source.query-ambiguous-field/batch.readQueryTable.request.sendToCallback | 6304 | 0 | 0.050 | 0.695 | 2.521 | 17.970 | 1314.450 | 1248.564 | 61.746 | 20.570 |
| source.query-ambiguous-field/batch.readQueryTable.response.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.092 | 0.092 | 0.092 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.response.delivery | 6304 | 0 | 0.048 | 0.126 | 0.372 | 12.449 | 446.735 | 444.392 | 14.946 | 4.265 |
| source.query-ambiguous-field/batch.readQueryTable.response.post | 6304 | 0 | 0.020 | 0.074 | 0.132 | 1.593 | 186.931 | 186.931 | 2.784 | 1.022 |
| source.query-ambiguous-field/batch.readQueryTable.response.sendToCallback | 6304 | 0 | 0.067 | 0.202 | 0.550 | 12.498 | 633.575 | 630.192 | 17.015 | 4.960 |
| source.query-ambiguous-field/batch.readQueryTable.sourceCall | 0 | missingBoundary 6304 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryTable.awaitOutcome | 0 | missingBoundary 4767 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToHandler | 4767 | 0 | 0.002 | 0.004 | 0.006 | 0.656 | 14.278 | 14.275 | 0.483 | 0.268 |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToSettle | 4767 | 0 | 0.002 | 0.003 | 0.005 | 0.053 | 8.664 | 8.664 | 0.102 | 0.035 |
| source.query-ambiguous-field/scalar.readQueryTable.handlerToCall | 0 | missingBoundary 4767 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryTable.outcomeToSend | 0 | missingBoundary 4767 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryTable.request.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.request.delivery | 4767 | 0 | 0.042 | 0.608 | 2.012 | 18.063 | 886.809 | 839.949 | 19.520 | 2.325 |
| source.query-ambiguous-field/scalar.readQueryTable.request.post | 4767 | 0 | 0.007 | 0.010 | 0.013 | 0.179 | 34.385 | 34.373 | 0.272 | 0.240 |
| source.query-ambiguous-field/scalar.readQueryTable.request.sendToCallback | 4767 | 0 | 0.049 | 0.616 | 2.020 | 18.071 | 921.194 | 872.667 | 19.688 | 2.365 |
| source.query-ambiguous-field/scalar.readQueryTable.response.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.490 | 0.626 | 0.626 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.response.delivery | 4767 | 0 | 0.059 | 0.124 | 0.170 | 12.012 | 330.074 | 329.804 | 6.057 | 0.889 |
| source.query-ambiguous-field/scalar.readQueryTable.response.post | 4767 | 0 | 0.032 | 0.079 | 0.114 | 0.721 | 179.026 | 179.026 | 3.130 | 0.638 |
| source.query-ambiguous-field/scalar.readQueryTable.response.sendToCallback | 4767 | 0 | 0.089 | 0.199 | 0.268 | 12.042 | 508.474 | 508.043 | 10.022 | 1.763 |
| source.query-ambiguous-field/scalar.readQueryTable.sourceCall | 0 | missingBoundary 4767 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryType.awaitOutcome | 0 | missingBoundary 4579 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryType.callbackToHandler | 4579 | 0 | 0.002 | 0.004 | 0.006 | 0.354 | 11.441 | 11.441 | 0.139 | 0.111 |
| source.query-ambiguous-field/scalar.readQueryType.callbackToSettle | 4579 | 0 | 0.002 | 0.003 | 0.005 | 0.024 | 8.952 | 8.952 | 0.113 | 0.030 |
| source.query-ambiguous-field/scalar.readQueryType.handlerToCall | 0 | missingBoundary 4579 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryType.outcomeToSend | 0 | missingBoundary 4579 | — | — | — | — | — | — | — | — |
| source.query-ambiguous-field/scalar.readQueryType.request.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.request.delivery | 4579 | 0 | 0.041 | 0.639 | 2.037 | 9.381 | 802.516 | 723.184 | 29.031 | 0.806 |
| source.query-ambiguous-field/scalar.readQueryType.request.post | 4579 | 0 | 0.007 | 0.011 | 0.017 | 0.666 | 36.266 | 36.238 | 0.281 | 0.152 |
| source.query-ambiguous-field/scalar.readQueryType.request.sendToCallback | 4579 | 0 | 0.049 | 0.648 | 2.045 | 9.389 | 838.781 | 758.389 | 29.208 | 0.817 |
| source.query-ambiguous-field/scalar.readQueryType.response.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 1.188 | 4.433 | 4.433 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.delivery | 4579 | 0 | 0.025 | 0.058 | 0.140 | 10.826 | 214.165 | 211.555 | 11.610 | 3.108 |
| source.query-ambiguous-field/scalar.readQueryType.response.post | 4579 | 0 | 0.014 | 0.024 | 0.068 | 1.250 | 76.414 | 76.414 | 1.545 | 0.199 |
| source.query-ambiguous-field/scalar.readQueryType.response.sendToCallback | 4579 | 0 | 0.042 | 0.081 | 0.183 | 10.838 | 286.146 | 283.446 | 13.089 | 3.290 |
| source.query-ambiguous-field/scalar.readQueryType.sourceCall | 0 | missingBoundary 4579 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.awaitOutcome | 0 | missingBoundary 8 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToHandler | 8 | 0 | 0.003 | 0.219 | 0.219 | 0.219 | 0.426 | 0.426 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToSettle | 8 | 0 | 0.002 | 0.004 | 0.004 | 0.004 | 0.020 | 0.020 | 0.004 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.handlerToCall | 0 | missingBoundary 8 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.outcomeToSend | 0 | missingBoundary 8 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.delivery | 8 | 0 | 0.079 | 17.029 | 17.029 | 17.029 | 18.342 | 18.342 | 9.837 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.post | 8 | 0 | 0.008 | 0.012 | 0.012 | 0.012 | 0.072 | 0.072 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.sendToCallback | 8 | 0 | 0.087 | 17.036 | 17.036 | 17.036 | 18.413 | 18.413 | 9.837 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.delivery | 8 | 0 | 0.056 | 0.194 | 0.194 | 0.194 | 0.729 | 0.729 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.post | 8 | 0 | 0.041 | 0.097 | 0.097 | 0.097 | 0.420 | 0.420 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.sendToCallback | 8 | 0 | 0.097 | 0.275 | 0.275 | 0.275 | 1.149 | 1.149 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.sourceCall | 0 | missingBoundary 8 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryType.awaitOutcome | 0 | missingBoundary 10229 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToHandler | 10229 | 0 | 0.002 | 0.004 | 0.006 | 0.261 | 23.577 | 23.577 | 0.309 | 0.192 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToSettle | 10229 | 0 | 0.002 | 0.003 | 0.005 | 0.107 | 18.420 | 18.416 | 0.210 | 0.084 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.handlerToCall | 0 | missingBoundary 10229 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryType.outcomeToSend | 0 | missingBoundary 10229 | — | — | — | — | — | — | — | — |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 0.479 | 0.808 | 0.808 | 0.479 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.delivery | 10229 | 0 | 0.038 | 0.477 | 1.635 | 34.378 | 1487.876 | 1355.438 | 59.542 | 6.307 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.post | 10229 | 0 | 0.007 | 0.011 | 0.016 | 0.514 | 76.415 | 76.219 | 1.135 | 0.459 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.sendToCallback | 10229 | 0 | 0.044 | 0.485 | 1.642 | 34.389 | 1563.483 | 1428.376 | 59.890 | 6.359 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.delivery | 10229 | 0 | 0.019 | 0.051 | 0.072 | 7.126 | 353.484 | 351.727 | 9.205 | 0.951 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.post | 10229 | 0 | 0.011 | 0.019 | 0.028 | 2.416 | 125.723 | 125.723 | 3.121 | 0.479 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.sendToCallback | 10229 | 0 | 0.032 | 0.066 | 0.095 | 7.139 | 479.207 | 476.296 | 11.961 | 1.330 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.sourceCall | 0 | missingBoundary 10229 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/batch.readMetadataMembers.awaitOutcome | 0 | missingBoundary 857 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToHandler | 857 | 0 | 0.002 | 0.005 | 0.007 | 0.032 | 2.141 | 2.141 | 0.038 | 0.020 |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToSettle | 857 | 0 | 0.002 | 0.003 | 0.005 | 0.009 | 1.615 | 1.615 | 0.004 | 0.008 |
| source.read-attributes-by-reference/batch.readMetadataMembers.handlerToCall | 0 | missingBoundary 857 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/batch.readMetadataMembers.outcomeToSend | 0 | missingBoundary 857 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.delivery | 857 | 0 | 0.041 | 0.631 | 1.832 | 4.935 | 143.166 | 141.497 | 4.080 | 0.422 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.post | 857 | 0 | 0.009 | 0.014 | 0.030 | 0.052 | 8.281 | 8.281 | 0.123 | 0.030 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.sendToCallback | 857 | 0 | 0.050 | 0.639 | 1.843 | 4.944 | 151.447 | 149.731 | 4.121 | 0.435 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.delivery | 857 | 0 | 0.029 | 0.070 | 0.210 | 5.205 | 47.480 | 47.480 | 0.538 | 0.185 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.post | 857 | 0 | 0.015 | 0.028 | 0.067 | 1.378 | 16.573 | 16.573 | 0.286 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.sendToCallback | 857 | 0 | 0.048 | 0.096 | 0.224 | 5.230 | 64.053 | 64.053 | 0.728 | 0.185 |
| source.read-attributes-by-reference/batch.readMetadataMembers.sourceCall | 0 | missingBoundary 857 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataMembers.awaitOutcome | 0 | missingBoundary 16008 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToHandler | 16008 | 0 | 0.002 | 0.005 | 0.006 | 0.317 | 41.921 | 41.921 | 0.131 | 0.613 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToSettle | 16008 | 0 | 0.002 | 0.003 | 0.005 | 0.022 | 30.601 | 30.600 | 0.187 | 0.279 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.handlerToCall | 0 | missingBoundary 16008 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataMembers.outcomeToSend | 0 | missingBoundary 16008 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.delivery | 16008 | 0 | 0.041 | 0.677 | 2.083 | 18.237 | 2993.799 | 2703.262 | 94.286 | 32.112 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.post | 16008 | 0 | 0.008 | 0.011 | 0.015 | 0.095 | 135.413 | 135.275 | 0.553 | 0.879 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.sendToCallback | 16008 | 0 | 0.049 | 0.687 | 2.090 | 18.244 | 3129.212 | 2830.927 | 94.671 | 32.941 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.079 | 0.121 | 0.121 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.delivery | 16008 | 0 | 0.021 | 0.054 | 0.090 | 8.721 | 590.434 | 588.993 | 21.861 | 4.820 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.post | 16008 | 0 | 0.008 | 0.020 | 0.029 | 1.960 | 187.039 | 187.039 | 2.252 | 1.215 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.sendToCallback | 16008 | 0 | 0.035 | 0.071 | 0.116 | 8.728 | 777.353 | 775.361 | 23.104 | 5.972 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.sourceCall | 0 | missingBoundary 16008 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataOwner.awaitOutcome | 0 | missingBoundary 2744 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToHandler | 2744 | 0 | 0.140 | 0.618 | 1.508 | 12.020 | 544.770 | 511.935 | 0.875 | 1.087 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToSettle | 2744 | 0 | 0.002 | 0.004 | 0.006 | 0.112 | 7.087 | 7.087 | 0.036 | 0.030 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.handlerToCall | 0 | missingBoundary 2744 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataOwner.outcomeToSend | 0 | missingBoundary 2744 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.149 | 0.149 | 0.149 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.delivery | 2744 | 0 | 0.073 | 1.372 | 5.302 | 24.447 | 964.649 | 845.516 | 37.923 | 18.932 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.post | 2744 | 0 | 0.008 | 0.012 | 0.019 | 0.731 | 24.074 | 24.037 | 0.099 | 0.228 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.sendToCallback | 2744 | 0 | 0.082 | 1.385 | 5.308 | 24.457 | 988.574 | 868.250 | 37.974 | 18.996 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.delivery | 2744 | 0 | 0.018 | 0.049 | 0.091 | 7.695 | 107.667 | 107.547 | 7.239 | 0.219 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.post | 2744 | 0 | 0.008 | 0.012 | 0.017 | 0.052 | 23.957 | 23.957 | 0.109 | 0.095 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.sendToCallback | 2744 | 0 | 0.028 | 0.059 | 0.101 | 7.706 | 131.624 | 131.457 | 7.303 | 0.249 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.sourceCall | 0 | missingBoundary 2744 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.resolveMetadataType.awaitOutcome | 0 | missingBoundary 1112 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToHandler | 1112 | 0 | 0.003 | 0.006 | 0.189 | 4.373 | 12.778 | 12.778 | 0.229 | 0.019 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToSettle | 1112 | 0 | 0.002 | 0.004 | 0.006 | 0.025 | 2.407 | 2.407 | 0.031 | 0.017 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.handlerToCall | 0 | missingBoundary 1112 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.resolveMetadataType.outcomeToSend | 0 | missingBoundary 1112 | — | — | — | — | — | — | — | — |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.delivery | 1112 | 0 | 0.044 | 0.638 | 2.636 | 8.937 | 232.037 | 230.137 | 9.360 | 3.865 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.post | 1112 | 0 | 0.008 | 0.014 | 0.019 | 0.061 | 10.168 | 10.167 | 0.118 | 0.041 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.sendToCallback | 1112 | 0 | 0.054 | 0.645 | 2.644 | 8.944 | 242.205 | 240.238 | 9.360 | 3.882 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.delivery | 1112 | 0 | 0.021 | 0.057 | 3.169 | 9.270 | 127.691 | 127.668 | 20.275 | 2.504 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.post | 1112 | 0 | 0.011 | 0.017 | 0.030 | 0.086 | 13.212 | 13.212 | 0.074 | 0.031 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.sendToCallback | 1112 | 0 | 0.034 | 0.072 | 3.182 | 9.282 | 140.902 | 140.868 | 20.357 | 2.614 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.sourceCall | 0 | missingBoundary 1112 | — | — | — | — | — | — | — | — |
| source.right-delete/scalar.readRoleRights.awaitOutcome | 0 | missingBoundary 769 | — | — | — | — | — | — | — | — |
| source.right-delete/scalar.readRoleRights.callbackToHandler | 769 | 0 | 0.003 | 0.006 | 0.009 | 0.023 | 2.368 | 2.368 | 0.027 | 0.023 |
| source.right-delete/scalar.readRoleRights.callbackToSettle | 769 | 0 | 0.003 | 0.005 | 0.008 | 0.024 | 2.492 | 2.492 | 0.000 | 0.060 |
| source.right-delete/scalar.readRoleRights.handlerToCall | 0 | missingBoundary 769 | — | — | — | — | — | — | — | — |
| source.right-delete/scalar.readRoleRights.outcomeToSend | 0 | missingBoundary 769 | — | — | — | — | — | — | — | — |
| source.right-delete/scalar.readRoleRights.request.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.delivery | 769 | 0 | 0.759 | 2.804 | 11.196 | 15.444 | 820.033 | 741.409 | 25.239 | 11.109 |
| source.right-delete/scalar.readRoleRights.request.post | 769 | 0 | 0.005 | 0.008 | 0.020 | 0.051 | 4.450 | 4.450 | 0.009 | 0.048 |
| source.right-delete/scalar.readRoleRights.request.sendToCallback | 769 | 0 | 0.765 | 2.813 | 11.201 | 15.449 | 824.483 | 745.383 | 25.245 | 11.109 |
| source.right-delete/scalar.readRoleRights.response.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.delivery | 769 | 0 | 0.332 | 0.529 | 0.690 | 6.161 | 276.292 | 276.292 | 0.000 | 1.701 |
| source.right-delete/scalar.readRoleRights.response.post | 769 | 0 | 0.272 | 0.472 | 0.562 | 0.645 | 226.846 | 226.846 | 0.489 | 2.163 |
| source.right-delete/scalar.readRoleRights.response.sendToCallback | 769 | 0 | 0.604 | 0.892 | 1.071 | 6.633 | 503.138 | 503.134 | 0.000 | 5.574 |
| source.right-delete/scalar.readRoleRights.sourceCall | 0 | missingBoundary 769 | — | — | — | — | — | — | — | — |
| source.right-delete/scalar.resolveLocations.awaitOutcome | 37 | 0 | 0.155 | 7.447 | 14.677 | 14.677 | 33.821 | 22.034 | 0.000 | 3.047 |
| source.right-delete/scalar.resolveLocations.callbackToHandler | 37 | 0 | 0.004 | 0.010 | 0.055 | 0.055 | 0.197 | 0.197 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.callbackToSettle | 37 | 0 | 0.003 | 0.005 | 0.006 | 0.006 | 0.119 | 0.114 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.handlerToCall | 37 | 0 | 0.008 | 0.016 | 0.024 | 0.024 | 0.312 | 0.312 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.outcomeToSend | 37 | 0 | 0.004 | 0.005 | 0.012 | 0.012 | 0.142 | 0.142 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.delivery | 37 | 0 | 0.063 | 150.977 | 202.719 | 202.719 | 520.071 | 217.649 | 195.216 | 18.517 |
| source.right-delete/scalar.resolveLocations.request.post | 37 | 0 | 0.009 | 0.054 | 0.109 | 0.109 | 0.560 | 0.560 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.sendToCallback | 37 | 0 | 0.090 | 150.986 | 202.727 | 202.727 | 520.631 | 218.186 | 195.224 | 18.517 |
| source.right-delete/scalar.resolveLocations.response.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.delivery | 37 | 0 | 0.038 | 0.054 | 0.059 | 0.059 | 1.141 | 1.094 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.post | 37 | 0 | 0.009 | 0.012 | 0.017 | 0.017 | 0.329 | 0.329 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.sendToCallback | 37 | 0 | 0.046 | 0.063 | 0.070 | 0.070 | 1.470 | 1.408 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.sourceCall | 37 | 0 | 0.101 | 0.195 | 0.223 | 0.223 | 4.112 | 4.112 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.awaitOutcome | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-interactive-delete/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.004 | 0.007 | 0.031 | 1.747 | 1.747 | 0.000 | 0.058 |
| source.right-interactive-delete/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.003 | 0.006 | 0.008 | 0.025 | 2.548 | 2.548 | 0.007 | 0.037 |
| source.right-interactive-delete/scalar.readRoleRights.handlerToCall | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-interactive-delete/scalar.readRoleRights.outcomeToSend | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-interactive-delete/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.delivery | 771 | 0 | 1.031 | 2.929 | 8.266 | 18.775 | 937.159 | 818.186 | 18.932 | 7.359 |
| source.right-interactive-delete/scalar.readRoleRights.request.post | 771 | 0 | 0.008 | 0.012 | 0.017 | 0.032 | 6.881 | 6.876 | 0.012 | 0.146 |
| source.right-interactive-delete/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 1.040 | 2.938 | 8.273 | 18.783 | 944.040 | 823.709 | 18.932 | 7.379 |
| source.right-interactive-delete/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.delivery | 771 | 0 | 0.329 | 0.536 | 1.162 | 2.013 | 276.522 | 276.441 | 0.669 | 2.511 |
| source.right-interactive-delete/scalar.readRoleRights.response.post | 771 | 0 | 0.259 | 0.444 | 0.544 | 0.933 | 214.860 | 214.860 | 0.183 | 1.649 |
| source.right-interactive-delete/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.586 | 0.887 | 1.561 | 2.295 | 491.383 | 490.833 | 0.669 | 5.854 |
| source.right-interactive-delete/scalar.readRoleRights.sourceCall | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-interactive-delete/scalar.resolveLocations.awaitOutcome | 1 | 0 | 0.297 | 0.297 | 0.297 | 0.297 | 0.297 | 0.297 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToHandler | 1 | 0 | 0.003 | 0.003 | 0.003 | 0.003 | 0.003 | 0.003 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToSettle | 1 | 0 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.handlerToCall | 1 | 0 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.outcomeToSend | 1 | 0 | 0.004 | 0.004 | 0.004 | 0.004 | 0.004 | 0.004 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.delivery | 1 | 0 | 0.196 | 0.196 | 0.196 | 0.196 | 0.196 | 0.196 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.post | 1 | 0 | 0.008 | 0.008 | 0.008 | 0.008 | 0.008 | 0.008 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.sendToCallback | 1 | 0 | 0.203 | 0.203 | 0.203 | 0.203 | 0.203 | 0.203 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.delivery | 1 | 0 | 0.042 | 0.042 | 0.042 | 0.042 | 0.042 | 0.042 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.post | 1 | 0 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.sendToCallback | 1 | 0 | 0.049 | 0.049 | 0.049 | 0.049 | 0.049 | 0.049 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.sourceCall | 1 | 0 | 0.091 | 0.091 | 0.091 | 0.091 | 0.091 | 0.091 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.awaitOutcome | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.004 | 0.007 | 0.021 | 1.719 | 1.719 | 0.020 | 0.028 |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.003 | 0.006 | 0.007 | 0.092 | 2.441 | 2.441 | 0.014 | 0.007 |
| source.right-predefined-data-deletion/scalar.readRoleRights.handlerToCall | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-predefined-data-deletion/scalar.readRoleRights.outcomeToSend | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.delivery | 771 | 0 | 0.724 | 2.449 | 7.843 | 18.822 | 735.704 | 679.272 | 12.561 | 5.225 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.post | 771 | 0 | 0.009 | 0.013 | 0.020 | 0.053 | 7.203 | 7.203 | 0.023 | 0.151 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 0.732 | 2.458 | 7.852 | 18.834 | 742.907 | 685.513 | 12.561 | 5.262 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.026 | 0.026 | 0.026 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.delivery | 771 | 0 | 0.223 | 0.393 | 1.699 | 2.738 | 203.665 | 201.840 | 0.610 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.post | 771 | 0 | 0.166 | 0.286 | 0.356 | 0.704 | 138.991 | 138.991 | 0.911 | 0.667 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.386 | 0.663 | 2.003 | 2.901 | 342.630 | 339.242 | 0.945 | 0.899 |
| source.right-predefined-data-deletion/scalar.readRoleRights.sourceCall | 0 | missingBoundary 771 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.listMetadata.awaitOutcome | 0 | missingBoundary 271 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.listMetadata.callbackToHandler | 271 | 0 | 0.003 | 0.005 | 0.008 | 0.018 | 0.807 | 0.807 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.callbackToSettle | 271 | 0 | 0.003 | 0.007 | 0.017 | 0.024 | 1.041 | 1.041 | 0.007 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.handlerToCall | 0 | missingBoundary 271 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.listMetadata.outcomeToSend | 0 | missingBoundary 271 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.listMetadata.request.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.delivery | 271 | 0 | 0.039 | 2.240 | 7.607 | 9.802 | 130.263 | 129.888 | 12.828 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.post | 271 | 0 | 0.009 | 0.015 | 0.026 | 0.112 | 2.615 | 2.615 | 0.031 | 0.016 |
| source.right-related-role-consistency/scalar.listMetadata.request.sendToCallback | 271 | 0 | 0.048 | 2.247 | 7.615 | 9.809 | 132.878 | 132.474 | 12.837 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.delivery | 271 | 0 | 0.580 | 1.174 | 2.318 | 5.108 | 188.667 | 187.888 | 1.210 | 2.632 |
| source.right-related-role-consistency/scalar.listMetadata.response.post | 271 | 0 | 0.763 | 1.244 | 1.414 | 1.469 | 225.544 | 225.544 | 3.120 | 2.702 |
| source.right-related-role-consistency/scalar.listMetadata.response.sendToCallback | 271 | 0 | 1.343 | 2.330 | 3.479 | 6.222 | 414.211 | 405.921 | 3.392 | 3.989 |
| source.right-related-role-consistency/scalar.listMetadata.sourceCall | 0 | missingBoundary 271 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.readRoleRights.awaitOutcome | 0 | missingBoundary 334 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToHandler | 334 | 0 | 0.003 | 0.007 | 0.009 | 0.029 | 1.119 | 1.119 | 0.000 | 0.029 |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToSettle | 334 | 0 | 0.005 | 0.008 | 0.012 | 0.113 | 1.660 | 1.660 | 0.000 | 0.019 |
| source.right-related-role-consistency/scalar.readRoleRights.handlerToCall | 0 | missingBoundary 334 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.readRoleRights.outcomeToSend | 0 | missingBoundary 334 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.readRoleRights.request.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.delivery | 334 | 0 | 0.049 | 7.552 | 12.487 | 24.139 | 338.376 | 275.512 | 29.099 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.post | 334 | 0 | 0.010 | 0.019 | 0.025 | 0.062 | 3.840 | 3.840 | 0.000 | 0.046 |
| source.right-related-role-consistency/scalar.readRoleRights.request.sendToCallback | 334 | 0 | 0.064 | 7.560 | 12.499 | 24.146 | 342.216 | 279.258 | 29.110 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.delivery | 334 | 0 | 4.934 | 6.872 | 8.618 | 9.589 | 1069.872 | 1061.000 | 13.188 | 16.225 |
| source.right-related-role-consistency/scalar.readRoleRights.response.post | 334 | 0 | 0.097 | 10.468 | 12.589 | 12.730 | 1522.992 | 1522.992 | 29.282 | 28.342 |
| source.right-related-role-consistency/scalar.readRoleRights.response.sendToCallback | 334 | 0 | 6.613 | 16.752 | 18.716 | 19.411 | 2592.864 | 2502.669 | 57.495 | 26.776 |
| source.right-related-role-consistency/scalar.readRoleRights.sourceCall | 0 | missingBoundary 334 | — | — | — | — | — | — | — | — |
| source.right-related-role-consistency/scalar.resolveLocations.awaitOutcome | 31 | 0 | 0.135 | 0.417 | 0.429 | 0.429 | 5.014 | 5.014 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToHandler | 31 | 0 | 0.006 | 0.009 | 0.010 | 0.010 | 0.189 | 0.189 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToSettle | 31 | 0 | 0.004 | 0.006 | 0.006 | 0.006 | 0.122 | 0.122 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.handlerToCall | 31 | 0 | 0.010 | 0.015 | 0.019 | 0.019 | 0.324 | 0.324 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.outcomeToSend | 31 | 0 | 0.005 | 0.007 | 0.007 | 0.007 | 0.147 | 0.147 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.delivery | 31 | 0 | 0.077 | 1.620 | 3.484 | 3.484 | 8.092 | 8.092 | 0.000 | 2.331 |
| source.right-related-role-consistency/scalar.resolveLocations.request.post | 31 | 0 | 0.013 | 0.034 | 0.060 | 0.060 | 0.509 | 0.509 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.sendToCallback | 31 | 0 | 0.095 | 1.631 | 3.510 | 3.510 | 8.601 | 8.601 | 0.000 | 2.356 |
| source.right-related-role-consistency/scalar.resolveLocations.response.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.delivery | 31 | 0 | 0.032 | 1.584 | 1.782 | 1.782 | 7.434 | 7.434 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.post | 31 | 0 | 0.011 | 0.016 | 0.017 | 0.017 | 0.347 | 0.347 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.sendToCallback | 31 | 0 | 0.041 | 1.600 | 1.796 | 1.796 | 7.782 | 7.782 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.sourceCall | 31 | 0 | 0.140 | 0.202 | 0.248 | 0.248 | 4.550 | 4.550 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.awaitOutcome | 0 | missingBoundary 1075 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToHandler | 1075 | 0 | 0.002 | 0.004 | 0.006 | 0.023 | 2.174 | 2.174 | 0.022 | 0.004 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToSettle | 1075 | 0 | 0.002 | 0.004 | 0.006 | 0.026 | 2.466 | 2.466 | 0.035 | 0.014 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.handlerToCall | 0 | missingBoundary 1075 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readMetadataProperties.outcomeToSend | 0 | missingBoundary 1075 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.delivery | 1075 | 0 | 0.914 | 2.639 | 5.153 | 10.908 | 1168.233 | 1050.397 | 7.910 | 4.053 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.post | 1075 | 0 | 0.008 | 0.011 | 0.017 | 0.073 | 8.844 | 8.836 | 0.067 | 0.025 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.sendToCallback | 1075 | 0 | 0.922 | 2.647 | 5.160 | 10.917 | 1177.078 | 1058.304 | 7.927 | 4.078 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.delivery | 1075 | 0 | 0.042 | 0.057 | 0.209 | 2.641 | 53.167 | 53.167 | 2.103 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.post | 1075 | 0 | 0.009 | 0.013 | 0.016 | 0.068 | 10.514 | 10.514 | 0.099 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.sendToCallback | 1075 | 0 | 0.051 | 0.070 | 0.222 | 2.653 | 63.681 | 63.681 | 2.140 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.sourceCall | 0 | missingBoundary 1075 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readMetadataRelations.awaitOutcome | 0 | missingBoundary 116 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToHandler | 116 | 0 | 0.002 | 0.003 | 0.006 | 0.006 | 0.218 | 0.218 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToSettle | 116 | 0 | 0.002 | 0.005 | 0.008 | 0.008 | 0.278 | 0.278 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.handlerToCall | 0 | missingBoundary 116 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readMetadataRelations.outcomeToSend | 0 | missingBoundary 116 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.delivery | 116 | 0 | 0.902 | 2.881 | 3.239 | 3.765 | 126.607 | 126.607 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.post | 116 | 0 | 0.007 | 0.011 | 0.013 | 0.015 | 0.918 | 0.918 | 0.011 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.sendToCallback | 116 | 0 | 0.909 | 2.888 | 3.248 | 3.772 | 127.525 | 127.525 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.delivery | 116 | 0 | 0.046 | 0.077 | 2.356 | 18.307 | 25.708 | 25.708 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.post | 116 | 0 | 0.016 | 0.051 | 0.079 | 0.089 | 2.506 | 2.506 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.sendToCallback | 116 | 0 | 0.061 | 0.126 | 2.375 | 18.339 | 28.214 | 28.214 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.sourceCall | 0 | missingBoundary 116 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readRoleRights.awaitOutcome | 0 | missingBoundary 602 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToHandler | 602 | 0 | 0.002 | 0.004 | 0.005 | 0.018 | 1.245 | 1.245 | 0.009 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToSettle | 602 | 0 | 0.003 | 0.006 | 0.010 | 0.090 | 2.105 | 2.105 | 0.020 | 0.027 |
| source.right-subordinate-register-update/scalar.readRoleRights.handlerToCall | 0 | missingBoundary 602 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readRoleRights.outcomeToSend | 0 | missingBoundary 602 | — | — | — | — | — | — | — | — |
| source.right-subordinate-register-update/scalar.readRoleRights.request.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.delivery | 602 | 0 | 0.577 | 2.239 | 3.439 | 9.554 | 460.623 | 440.806 | 5.826 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.post | 602 | 0 | 0.010 | 0.013 | 0.019 | 0.032 | 6.009 | 6.009 | 0.032 | 0.028 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.sendToCallback | 602 | 0 | 0.585 | 2.251 | 3.449 | 9.562 | 466.633 | 446.323 | 5.835 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.delivery | 602 | 0 | 0.324 | 0.584 | 2.684 | 3.576 | 247.130 | 243.928 | 7.253 | 0.632 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.post | 602 | 0 | 0.272 | 0.451 | 0.534 | 1.412 | 176.821 | 176.821 | 1.826 | 0.534 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.sendToCallback | 602 | 0 | 0.594 | 0.959 | 3.160 | 4.092 | 423.951 | 415.600 | 7.991 | 1.165 |
| source.right-subordinate-register-update/scalar.readRoleRights.sourceCall | 0 | missingBoundary 602 | — | — | — | — | — | — | — | — |
| source.virtual-table-filters/scalar.readQueryType.awaitOutcome | 0 | missingBoundary 1895 | — | — | — | — | — | — | — | — |
| source.virtual-table-filters/scalar.readQueryType.callbackToHandler | 1895 | 0 | 0.002 | 0.005 | 0.008 | 0.058 | 5.143 | 5.143 | 0.066 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.callbackToSettle | 1895 | 0 | 0.002 | 0.004 | 0.006 | 0.027 | 4.157 | 4.157 | 0.052 | 0.008 |
| source.virtual-table-filters/scalar.readQueryType.handlerToCall | 0 | missingBoundary 1895 | — | — | — | — | — | — | — | — |
| source.virtual-table-filters/scalar.readQueryType.outcomeToSend | 0 | missingBoundary 1895 | — | — | — | — | — | — | — | — |
| source.virtual-table-filters/scalar.readQueryType.request.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.request.delivery | 1895 | 0 | 0.038 | 0.587 | 2.157 | 8.824 | 306.235 | 305.194 | 14.718 | 0.603 |
| source.virtual-table-filters/scalar.readQueryType.request.post | 1895 | 0 | 0.008 | 0.013 | 0.022 | 0.154 | 16.436 | 16.427 | 0.259 | 0.048 |
| source.virtual-table-filters/scalar.readQueryType.request.sendToCallback | 1895 | 0 | 0.045 | 0.598 | 2.163 | 8.837 | 322.671 | 321.589 | 14.796 | 0.612 |
| source.virtual-table-filters/scalar.readQueryType.response.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.delivery | 1895 | 0 | 0.026 | 0.071 | 0.115 | 8.929 | 78.905 | 78.880 | 0.675 | 0.071 |
| source.virtual-table-filters/scalar.readQueryType.response.post | 1895 | 0 | 0.014 | 0.048 | 0.079 | 0.289 | 33.850 | 33.850 | 0.386 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.sendToCallback | 1895 | 0 | 0.042 | 0.122 | 0.184 | 8.957 | 112.754 | 112.712 | 1.171 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.sourceCall | 0 | missingBoundary 1895 | — | — | — | — | — | — | — | — |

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

Период таймера — 40 мс. Отмечено callback — 1083, пропущено сроков — 13, конец шкалы без callback — 327.944 мс. Окна дают ориентир по шкале; очередь конкретного сообщения по ним не измеряется.

Событий GC Host, пересекающих проход — 327, начавшихся в проходе — 327. Полуширина интервала привязки часов — 0.013 мс. Типы GC приведены как коды Node.js.

| Тип GC | События |
|---|---|
| 1 | 325 |
| 4 | 1 |
| 8 | 1 |

### Поздние цепочки

Задания выбраны по самым поздним наблюдаемым выпускам. Этапы внутри каждой цепочки идут по одной шкале. Последний запрос сопоставлен по заданию; его вклад в ожидание правила не доказан. Зависимость следующего допуска отмечена только при наблюдаемой разблокировке головы очереди. От барьера ветки BSL до возврата scanProject остаются другие ветки и финальная обработка.

Операция 20483. Последний сопоставленный запрос — right-subordinate-register-update/scalar.readMetadataProperties. Следующий разблокированный допуск — не доказано. Связь с барьером — не доказано.

| От наблюдаемой границы | До | мс |
|---|---|---|
| incoming | admit | 0.005 |
| admit | prepareStart | 3.613 |
| ready | assigned | 0.005 |
| assigned | execute | 0.111 |
| execute | requestSent | 6.005 |
| requestSent | requestSettled | 0.256 |
| requestSettled | resultCallback | 0.184 |
| resultCallback | restored | 0.011 |
| restored | acceptStart | 8.503 |
| acceptStart | acceptEnd | 3.281 |
| acceptEnd | release | 0.123 |

| Пропущенный участок | Причина |
|---|---|
| prepareStart → preparedOnHost | missingBoundary |
| preparedOnHost → ready | missingBoundary |

Общие границы от начала прохода · маршруты завершены к 43895.180 мс, scanProject вернулся к 44207.927 мс. Общий хвост к длительностям этого задания не отнесён.

Операция 20482. Последний сопоставленный запрос — right-subordinate-register-update/scalar.readRoleRights. Следующий разблокированный допуск — не доказано. Связь с барьером — не доказано.

| От наблюдаемой границы | До | мс |
|---|---|---|
| incoming | admit | 0.003 |
| admit | prepareStart | 1.955 |
| ready | assigned | 0.013 |
| assigned | execute | 0.093 |
| execute | requestSent | 0.797 |
| requestSent | requestSettled | 0.059 |
| requestSettled | resultCallback | 0.919 |
| resultCallback | restored | 0.009 |
| restored | acceptStart | 0.308 |
| acceptStart | acceptEnd | 0.368 |
| acceptEnd | release | 0.057 |

| Пропущенный участок | Причина |
|---|---|
| prepareStart → preparedOnHost | missingBoundary |
| preparedOnHost → ready | missingBoundary |

Общие границы от начала прохода · маршруты завершены к 43895.180 мс, scanProject вернулся к 44207.927 мс. Общий хвост к длительностям этого задания не отнесён.

Операция 20388. Последний сопоставленный запрос — right-subordinate-register-update/scalar.readRoleRights. Следующий разблокированный допуск — 20411. Связь с барьером — не доказано.

| От наблюдаемой границы | До | мс |
|---|---|---|
| incoming | admit | 0.004 |
| admit | prepareStart | 1.941 |
| ready | assigned | 0.008 |
| assigned | execute | 0.095 |
| execute | requestSent | 1.143 |
| requestSent | requestSettled | 0.127 |
| requestSettled | resultCallback | 6.442 |
| resultCallback | restored | 0.007 |
| restored | acceptStart | 0.100 |
| acceptStart | acceptEnd | 0.312 |
| acceptEnd | release | 0.070 |

| Пропущенный участок | Причина |
|---|---|
| prepareStart → preparedOnHost | missingBoundary |
| preparedOnHost → ready | missingBoundary |

Общие границы от начала прохода · маршруты завершены к 43895.180 мс, scanProject вернулся к 44207.927 мс. Общий хвост к длительностям этого задания не отнесён.

Операция 20389. Последний сопоставленный запрос — right-subordinate-register-update/scalar.readRoleRights. Следующий разблокированный допуск — 20410. Связь с барьером — не доказано.

| От наблюдаемой границы | До | мс |
|---|---|---|
| incoming | admit | 0.003 |
| admit | prepareStart | 1.815 |
| ready | assigned | 0.003 |
| assigned | execute | 0.069 |
| execute | requestSent | 1.274 |
| requestSent | requestSettled | 0.109 |
| requestSettled | resultCallback | 3.887 |
| resultCallback | restored | 0.009 |
| restored | acceptStart | 0.125 |
| acceptStart | acceptEnd | 0.416 |
| acceptEnd | release | 0.068 |

| Пропущенный участок | Причина |
|---|---|
| prepareStart → preparedOnHost | missingBoundary |
| preparedOnHost → ready | missingBoundary |

Общие границы от начала прохода · маршруты завершены к 43895.180 мс, scanProject вернулся к 44207.927 мс. Общий хвост к длительностям этого задания не отнесён.

Операция 19988. Последний сопоставленный запрос — нет данных. Следующий разблокированный допуск — 20006. Связь с барьером — не доказано.

| От наблюдаемой границы | До | мс |
|---|---|---|
| incoming | admit | 0.002 |
| admit | prepareStart | 2.584 |
| ready | assigned | 0.007 |
| assigned | execute | 0.228 |
| execute | resultCallback | 2.609 |
| resultCallback | restored | 0.009 |
| restored | acceptStart | 0.035 |
| acceptStart | acceptEnd | 0.294 |
| acceptEnd | release | 0.038 |

| Пропущенный участок | Причина |
|---|---|
| prepareStart → preparedOnHost | missingBoundary |
| preparedOnHost → ready | missingBoundary |

Общие границы от начала прохода · маршруты завершены к 43895.180 мс, scanProject вернулся к 44207.927 мс. Общий хвост к длительностям этого задания не отнесён.

Следующий участок для анализа — operation.readyToAssignment с p99 157.470 мс среди наблюдаемых границ доставки, приёма и назначения. Одна трасса и пересечения не устанавливают причину или ожидаемую экономию.

## Общая шкала

Отметки от начала scanProject в мс. tail — длительность от последнего результата до конца.

| Отметка | мс |
|---|---|
| assignment | 8.484 |
| batch | 7.154 |
| inventory | 7256.842 |
| lastResult | 43842.499 |
| tail | 365.428 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 1736.584 | 230.750 | 407.831 | 0.000 |
| 1 | 1054.112 | 269.325 | 467.282 | 0.000 |
| 2 | 1270.059 | 343.065 | 584.302 | 0.000 |
| 3 | 1402.789 | 451.392 | 569.112 | 0.000 |
| 4 | 38744.383 | 6304.592 | 5213.343 | 3511.716 |

Сумма интервалов — 44207.927 мс. Есть свободный запущенный Worker с готовой работой — 78.883 мс, без неё — 5384.661 мс. У всех открыты запросы к Host — 3511.716 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 7599.123 мс, шаги перечисления — 7241.870 мс, их пересечение — 2183.818 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 367.974 | 0.168 | 4.601 | 366.291 | 84.467 | 41.484 |
| bsl.read | 8651 | 969.426 | 0.173 | 2.381 | 962.355 | 219.478 | 224.533 |
| enumerate.bsl.next | 542 | 7187.928 | 35.528 | 1022.139 | 7187.928 | 2183.818 | 7187.928 |
| enumerate.metadata | 1 | 2490.187 | 2490.187 | 2490.187 | 2490.187 | 0.000 | 2490.187 |
| external.metadata | 714 | 10227.789 | 34.887 | 68.754 | 5115.164 | 5115.164 | 1889.349 |
| external.query | 98 | 3243.138 | 69.744 | 209.064 | 2767.718 | 2767.718 | 491.374 |
| members.common | 16287 | 507.268 | 0.044 | 1.370 | 451.987 | 67.704 | 98.771 |
| members.fieldsAndConflicts | 17045 | 547.283 | 0.081 | 0.364 | 547.283 | 82.151 | 113.180 |
| members.projectMembers | 17045 | 4236.429 | 0.151 | 211.592 | 3629.077 | 2854.487 | 700.869 |
| members.readGroup | 17045 | 321.008 | 0.014 | 2.033 | 201.625 | 30.763 | 50.486 |
| metadata.java.request | 812 | 12263.904 | 39.944 | 208.120 | 7061.106 | 7061.106 | 2079.308 |
| prepare | 12276 | 15051.884 | 4.356 | 69.184 | 6214.281 | 2895.989 | 2922.242 |
| query.cached | 10932 | 90.049 | 0.015 | 0.288 | 84.202 | 14.729 | 11.426 |
| query.composeQueryTables | 3535 | 1027.644 | 0.414 | 64.882 | 993.400 | 377.356 | 185.638 |
| query.fieldType | 16703 | 1924.987 | 0.231 | 30.453 | 1924.987 | 246.169 | 134.185 |
| query.readLayer | 11030 | 3844.248 | 0.087 | 210.818 | 3269.186 | 2828.855 | 552.448 |
| query.resolveTypes | 651 | 65.741 | 0.182 | 0.496 | 65.741 | 10.503 | 2.292 |
| queue.ready | 12276 | 253528.284 | 89.242 | 2507.810 | 37699.715 | 6013.605 | 4781.758 |
| queue.run | 10241 | 332631.838 | 121.838 | 422.483 | 37506.279 | 7599.123 | 4744.515 |
| request.data | 55197 | 32493.999 | 0.912 | 2459.412 | 22919.130 | 6073.842 | 4571.948 |
| request.host | 69 | 48.932 | 1.920 | 14.795 | 36.845 | 0.264 | 0.000 |
| request.open | 55266 | 53704.247 | 2.418 | 2465.887 | 28661.926 | 6450.265 | 5391.647 |
| request.toData | 55197 | 15898.579 | 1.191 | 34.398 | 11109.348 | 1133.025 | 1605.734 |
| request.toHost | 69 | 530.016 | 57.694 | 202.730 | 227.557 | 0.077 | 0.000 |
| request.toWorker | 55240 | 4738.571 | 0.301 | 18.308 | 4561.646 | 360.871 | 255.562 |
| rights.cached | 935 | 9.201 | 0.014 | 0.042 | 9.201 | 0.038 | 0.000 |
| rights.compose | 2 | 14.341 | 14.009 | 14.009 | 14.341 | 0.000 | 0.000 |
| rights.extensionObjects | 1 | 0.282 | 0.282 | 0.282 | 0.282 | 0.000 | 0.000 |
| rights.filter | 935 | 56.282 | 0.111 | 7.791 | 56.282 | 0.087 | 0.000 |
| rights.read | 935 | 152.311 | 0.213 | 14.913 | 152.311 | 0.377 | 0.000 |
| rule.alignment | 8651 | 12914.674 | 6.554 | 190.135 | 10758.348 | 2601.440 | 1242.893 |
| rule.block-blank-lines | 8651 | 1092.553 | 0.426 | 41.238 | 1073.317 | 270.600 | 166.059 |
| rule.bsp-predefined-values | 8651 | 4906.701 | 1.675 | 38.951 | 4347.753 | 2540.999 | 328.347 |
| rule.bsp-user-messages | 8651 | 3670.613 | 1.533 | 38.374 | 3416.220 | 1414.858 | 312.757 |
| rule.common-module-type | 1627 | 444.357 | 0.755 | 12.095 | 400.996 | 259.961 | 272.901 |
| rule.db-object-anyref-type | 1227 | 172.391 | 0.394 | 2.461 | 166.205 | 13.120 | 62.160 |
| rule.db-object-ref-non-ref-type | 1227 | 127.714 | 0.348 | 2.383 | 125.496 | 9.961 | 47.062 |
| rule.method-description | 8651 | 3160.078 | 1.564 | 39.298 | 2981.682 | 767.193 | 277.480 |
| rule.query-ambiguous-field | 8651 | 40446.914 | 13.273 | 2494.309 | 23709.265 | 3862.353 | 4562.349 |
| rule.query-composite-reference-field-coverage | 8651 | 9309.710 | 3.148 | 200.707 | 7899.518 | 1248.566 | 603.020 |
| rule.read-attributes-by-reference | 8651 | 35735.692 | 17.879 | 2466.078 | 24653.538 | 5220.305 | 5661.308 |
| rule.right-delete | 771 | 3270.930 | 6.108 | 214.076 | 2377.658 | 7.107 | 0.000 |
| rule.right-interactive-delete | 771 | 2544.775 | 5.188 | 21.780 | 1973.384 | 5.390 | 0.000 |
| rule.right-predefined-data-deletion | 771 | 2702.241 | 5.357 | 21.375 | 2072.612 | 5.935 | 0.000 |
| rule.right-related-role-consistency | 271 | 20993.653 | 138.787 | 173.477 | 7161.563 | 54.686 | 0.000 |
| rule.right-subordinate-register-update | 771 | 4298.268 | 7.159 | 1185.417 | 2809.786 | 9.544 | 0.000 |
| rule.temp-table-index | 8651 | 3942.946 | 1.938 | 62.674 | 3733.692 | 633.398 | 337.079 |
| rule.virtual-table-filters | 8651 | 7939.617 | 3.185 | 164.094 | 7103.870 | 1118.146 | 567.361 |
| source.listMetadata | 271 | 29.667 | 0.144 | 3.677 | 29.667 | 0.292 | 0.000 |
| source.readCommonModuleFlags | 358 | 3376.872 | 19.906 | 30.507 | 2846.143 | 2788.516 | 0.000 |
| source.readConfiguration | 1627 | 10.545 | 0.010 | 0.200 | 10.545 | 7.410 | 7.474 |
| source.readKnownBatch | 7161 | 9450.889 | 0.593 | 2459.326 | 4550.112 | 504.400 | 2766.794 |
| source.readMetadataMembers | 17045 | 7674.558 | 0.432 | 212.210 | 6521.457 | 3136.266 | 1353.120 |
| source.readMetadataOwner | 2744 | 2857.100 | 0.210 | 2459.105 | 2857.100 | 66.165 | 2581.481 |
| source.readMetadataProperties | 1075 | 215.742 | 0.348 | 1.517 | 215.742 | 0.554 | 0.000 |
| source.readMetadataRelations | 116 | 42.705 | 2.672 | 4.129 | 42.705 | 0.000 | 0.000 |
| source.readQueryTable | 12120 | 20395.049 | 0.591 | 2459.254 | 5274.098 | 456.896 | 2806.484 |
| source.readQueryType | 16703 | 2196.817 | 0.255 | 30.474 | 2196.817 | 282.789 | 145.817 |
| source.readRoleRights | 3247 | 2407.117 | 1.410 | 16.481 | 2406.800 | 9.476 | 0.000 |
| source.resolveLocations | 69 | 47.538 | 1.912 | 14.781 | 35.486 | 0.247 | 0.000 |
| source.resolveMetadataType | 1112 | 127.997 | 0.171 | 0.331 | 127.997 | 25.700 | 30.592 |
| store.apply | 18891 | 235.894 | 0.023 | 5.055 | 235.894 | 51.309 | 58.550 |
| store.assessInputs | 18891 | 4193.155 | 0.356 | 28.754 | 4193.155 | 884.814 | 918.116 |
| store.commitMetadata | 10240 | 3538.053 | 0.516 | 28.936 | 3538.053 | 725.476 | 755.214 |
| store.commitTarget | 8651 | 4407.716 | 1.166 | 34.401 | 4407.716 | 981.862 | 914.687 |
| store.publish | 18891 | 9.850 | 0.001 | 0.022 | 9.850 | 2.068 | 2.083 |
| store.reconcileFull | 2 | 99.262 | 58.519 | 58.519 | 99.262 | 0.000 | 0.000 |
| worker.assigned | 12276 | 162780.128 | 54.036 | 2506.852 | 42471.343 | 7368.374 | 6834.039 |
| worker.delivery | 12276 | 1381.266 | 0.155 | 15.130 | 1351.137 | 288.425 | 373.871 |
| worker.dispatch | 12276 | 12.613 | 0.002 | 0.022 | 12.613 | 3.077 | 3.446 |
| worker.execute | 12276 | 159846.917 | 53.548 | 2506.584 | 42405.433 | 7335.898 | 6788.722 |
| worker.restore | 12276 | 244.598 | 0.049 | 5.124 | 244.598 | 57.542 | 49.116 |
| worker.result | 12276 | 28619.736 | 6.845 | 236.809 | 11871.687 | 2689.980 | 3193.420 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/data | 265 | 2481.374 | 18.033 | 30.534 | 2169.691 | 2124.208 | 0.000 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 2589.906 | 18.266 | 31.381 | 2252.191 | 2138.245 | 0.000 |
| bsp-predefined-values/readCommonModuleFlags/toData | 265 | 94.341 | 0.823 | 4.161 | 94.242 | 33.833 | 0.000 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 14.191 | 0.082 | 0.845 | 14.191 | 5.747 | 0.000 |
| bsp-user-messages/readCommonModuleFlags/data | 93 | 902.150 | 22.514 | 26.977 | 844.974 | 828.330 | 0.000 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 948.464 | 23.470 | 27.223 | 889.233 | 835.771 | 0.000 |
| bsp-user-messages/readCommonModuleFlags/toData | 93 | 28.129 | 0.871 | 1.200 | 28.129 | 8.451 | 0.000 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 18.185 | 0.242 | 10.859 | 18.185 | 1.044 | 0.000 |
| common-module-type/readConfiguration/data | 1627 | 31.240 | 0.031 | 0.214 | 31.240 | 21.889 | 22.410 |
| common-module-type/readConfiguration/open | 1627 | 370.825 | 0.703 | 12.036 | 339.958 | 216.349 | 229.447 |
| common-module-type/readConfiguration/toData | 1627 | 308.928 | 0.658 | 11.997 | 285.024 | 178.028 | 190.757 |
| common-module-type/readConfiguration/toWorker | 1626 | 30.668 | 0.044 | 0.504 | 30.289 | 20.815 | 22.695 |
| query-ambiguous-field/readKnownBatch.readQueryTable/data | 6304 | 9284.068 | 0.665 | 2459.412 | 4392.072 | 377.741 | 2759.762 |
| query-ambiguous-field/readKnownBatch.readQueryTable/open | 6304 | 11537.661 | 1.574 | 2463.657 | 6342.200 | 680.874 | 3149.003 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toData | 6304 | 1805.225 | 0.923 | 17.973 | 1706.468 | 245.798 | 408.490 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toWorker | 6303 | 448.460 | 0.126 | 12.453 | 446.035 | 79.967 | 51.170 |
| query-ambiguous-field/readQueryTable/data | 4767 | 1360.855 | 0.571 | 16.876 | 1360.855 | 154.499 | 95.934 |
| query-ambiguous-field/readQueryTable/open | 4767 | 2632.534 | 1.085 | 18.253 | 2432.133 | 250.304 | 175.166 |
| query-ambiguous-field/readQueryTable/toData | 4767 | 940.178 | 0.624 | 18.075 | 890.628 | 69.290 | 66.160 |
| query-ambiguous-field/readQueryTable/toWorker | 4765 | 332.127 | 0.125 | 12.018 | 331.851 | 31.430 | 14.769 |
| query-ambiguous-field/readQueryType/data | 4579 | 867.812 | 0.330 | 4.931 | 867.812 | 120.144 | 47.885 |
| query-ambiguous-field/readQueryType/open | 4579 | 1936.057 | 1.127 | 11.395 | 1777.837 | 227.960 | 111.405 |
| query-ambiguous-field/readQueryType/toData | 4579 | 856.295 | 0.654 | 9.392 | 775.201 | 81.916 | 53.581 |
| query-ambiguous-field/readQueryType/toWorker | 4565 | 216.378 | 0.059 | 10.832 | 213.764 | 36.054 | 13.113 |
| query-composite-reference-field-coverage/readQueryTable/data | 8 | 3.328 | 0.728 | 0.728 | 3.328 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 22.916 | 17.439 | 17.439 | 22.916 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryTable/toData | 8 | 18.853 | 17.039 | 17.039 | 18.853 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 0.735 | 0.195 | 0.195 | 0.735 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryType/data | 10229 | 1162.113 | 0.228 | 30.543 | 1162.113 | 151.683 | 83.920 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 3118.930 | 0.688 | 37.584 | 2800.513 | 301.416 | 173.059 |
| query-composite-reference-field-coverage/readQueryType/toData | 10229 | 1598.501 | 0.489 | 34.398 | 1462.031 | 117.183 | 113.036 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10227 | 358.553 | 0.052 | 7.129 | 356.698 | 45.708 | 14.254 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/data | 857 | 425.216 | 0.656 | 35.648 | 422.065 | 179.899 | 45.250 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/open | 857 | 627.417 | 1.692 | 35.949 | 617.718 | 192.478 | 81.226 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toData | 857 | 154.658 | 0.641 | 4.948 | 152.926 | 11.924 | 29.644 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toWorker | 857 | 47.542 | 0.069 | 5.207 | 47.542 | 3.130 | 6.333 |
| read-attributes-by-reference/readMetadataMembers/data | 16008 | 7185.970 | 0.429 | 212.243 | 6440.508 | 3035.924 | 1380.755 |
| read-attributes-by-reference/readMetadataMembers/open | 16008 | 10973.227 | 1.153 | 212.333 | 9174.346 | 3280.287 | 1925.040 |
| read-attributes-by-reference/readMetadataMembers/toData | 16008 | 3189.791 | 0.691 | 18.248 | 2887.909 | 384.127 | 716.495 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 16003 | 597.897 | 0.054 | 8.726 | 596.400 | 78.067 | 97.951 |
| read-attributes-by-reference/readMetadataOwner/data | 2744 | 2894.724 | 0.230 | 2459.333 | 2894.724 | 72.863 | 2594.581 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 4542.713 | 2.202 | 2465.887 | 4279.534 | 224.319 | 2976.337 |
| read-attributes-by-reference/readMetadataOwner/toData | 2744 | 1538.155 | 1.907 | 24.631 | 1343.527 | 138.750 | 379.053 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 109.834 | 0.050 | 7.698 | 109.711 | 22.096 | 25.118 |
| read-attributes-by-reference/resolveMetadataType/data | 1112 | 151.108 | 0.202 | 0.357 | 151.108 | 30.427 | 36.014 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 536.372 | 1.461 | 9.468 | 531.207 | 71.491 | 96.562 |
| read-attributes-by-reference/resolveMetadataType/toData | 1112 | 256.896 | 0.672 | 8.951 | 254.793 | 26.881 | 54.838 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 128.367 | 0.058 | 9.276 | 128.345 | 14.625 | 6.487 |
| right-delete/readRoleRights/data | 769 | 1043.456 | 2.118 | 16.959 | 1043.126 | 3.062 | 0.000 |
| right-delete/readRoleRights/open | 769 | 2148.542 | 5.180 | 18.224 | 1799.167 | 5.040 | 0.000 |
| right-delete/readRoleRights/toData | 769 | 827.993 | 2.818 | 15.455 | 748.495 | 1.137 | 0.000 |
| right-delete/readRoleRights/toWorker | 769 | 277.093 | 0.530 | 6.164 | 277.093 | 0.841 | 0.000 |
| right-delete/resolveLocations/host | 37 | 38.436 | 7.551 | 14.795 | 26.349 | 0.264 | 0.000 |
| right-delete/resolveLocations/open | 37 | 560.922 | 152.944 | 210.341 | 233.337 | 0.395 | 0.000 |
| right-delete/resolveLocations/toHost | 37 | 520.912 | 150.990 | 202.730 | 218.453 | 0.077 | 0.000 |
| right-delete/resolveLocations/toWorker | 37 | 1.575 | 0.066 | 0.072 | 1.502 | 0.054 | 0.000 |
| right-interactive-delete/readRoleRights/data | 771 | 749.912 | 1.581 | 2.912 | 749.912 | 2.530 | 0.000 |
| right-interactive-delete/readRoleRights/open | 771 | 1974.648 | 4.264 | 20.318 | 1612.399 | 4.011 | 0.000 |
| right-interactive-delete/readRoleRights/toData | 771 | 947.272 | 2.941 | 18.787 | 826.329 | 0.802 | 0.000 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 277.465 | 0.538 | 2.017 | 277.383 | 0.679 | 0.000 |
| right-interactive-delete/resolveLocations/host | 1 | 0.398 | 0.398 | 0.398 | 0.398 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/open | 1 | 0.658 | 0.658 | 0.658 | 0.658 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/toHost | 1 | 0.209 | 0.209 | 0.209 | 0.209 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.051 | 0.051 | 0.051 | 0.051 | 0.000 | 0.000 |
| right-predefined-data-deletion/readRoleRights/data | 771 | 651.014 | 1.437 | 1.981 | 651.014 | 2.327 | 0.000 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 1601.603 | 3.875 | 19.964 | 1371.135 | 2.868 | 0.000 |
| right-predefined-data-deletion/readRoleRights/toData | 771 | 746.097 | 2.463 | 18.838 | 688.274 | 0.090 | 0.000 |
| right-predefined-data-deletion/readRoleRights/toWorker | 770 | 204.518 | 0.394 | 2.741 | 202.675 | 0.451 | 0.000 |
| right-related-role-consistency/listMetadata/data | 271 | 257.235 | 1.393 | 4.407 | 257.235 | 2.995 | 0.000 |
| right-related-role-consistency/listMetadata/open | 271 | 580.460 | 5.040 | 11.307 | 561.957 | 5.840 | 0.000 |
| right-related-role-consistency/listMetadata/toData | 271 | 134.268 | 2.251 | 9.814 | 133.845 | 1.117 | 0.000 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 188.958 | 1.176 | 5.112 | 188.170 | 1.728 | 0.000 |
| right-related-role-consistency/readRoleRights/data | 334 | 1577.144 | 10.485 | 12.744 | 1577.144 | 11.672 | 0.000 |
| right-related-role-consistency/readRoleRights/open | 334 | 2991.733 | 18.987 | 38.660 | 2645.495 | 19.657 | 0.000 |
| right-related-role-consistency/readRoleRights/toData | 334 | 344.244 | 7.566 | 24.155 | 281.219 | 0.769 | 0.000 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 1070.346 | 6.873 | 9.587 | 1061.321 | 7.217 | 0.000 |
| right-related-role-consistency/resolveLocations/host | 31 | 10.098 | 0.540 | 0.545 | 10.098 | 0.000 | 0.000 |
| right-related-role-consistency/resolveLocations/open | 31 | 26.878 | 2.361 | 3.811 | 26.365 | 0.000 | 0.000 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 8.895 | 1.637 | 3.523 | 8.895 | 0.000 | 0.000 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 7.885 | 1.606 | 1.801 | 7.885 | 0.000 | 0.000 |
| right-subordinate-register-update/readMetadataProperties/data | 1075 | 233.697 | 0.372 | 1.544 | 233.697 | 0.591 | 0.000 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 1468.682 | 2.997 | 11.358 | 1296.588 | 0.774 | 0.000 |
| right-subordinate-register-update/readMetadataProperties/toData | 1075 | 1180.920 | 2.653 | 10.921 | 1061.734 | 0.149 | 0.000 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 54.066 | 0.059 | 2.645 | 54.066 | 0.033 | 0.000 |
| right-subordinate-register-update/readMetadataRelations/data | 116 | 45.760 | 2.692 | 4.174 | 45.760 | 0.000 | 0.000 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 199.494 | 3.526 | 22.529 | 199.494 | 0.000 | 0.000 |
| right-subordinate-register-update/readMetadataRelations/toData | 116 | 127.940 | 2.890 | 3.777 | 127.940 | 0.000 | 0.000 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 25.794 | 0.078 | 18.308 | 25.794 | 0.000 | 0.000 |
| right-subordinate-register-update/readRoleRights/data | 602 | 691.383 | 1.869 | 3.449 | 691.383 | 3.327 | 0.000 |
| right-subordinate-register-update/readRoleRights/open | 602 | 1408.397 | 4.167 | 11.396 | 1147.797 | 4.214 | 0.000 |
| right-subordinate-register-update/readRoleRights/toData | 602 | 469.121 | 2.257 | 9.567 | 448.600 | 0.246 | 0.000 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 247.893 | 0.586 | 3.581 | 244.670 | 0.641 | 0.000 |
| virtual-table-filters/readQueryType/data | 1895 | 494.441 | 1.038 | 6.880 | 494.441 | 55.965 | 29.561 |
| virtual-table-filters/readQueryType/open | 1895 | 905.206 | 1.627 | 9.220 | 889.760 | 95.394 | 54.047 |
| virtual-table-filters/readQueryType/toData | 1895 | 330.776 | 0.602 | 8.844 | 329.675 | 23.960 | 18.569 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 79.990 | 0.072 | 8.934 | 79.963 | 15.468 | 5.917 |

## Пакетные чтения

Логические позиции включают попадания в кэш и повторы. Промахи — позиции в отправленных пакетах. Ошибки и отмены считаются по позициям. Открытое ожидание суммируется по конвертам и может перекрываться с работой CPU.

| Вид | Логические | Попадания/повторы | Промахи | Запросы | Ответы | 1 | 2 | 3+ | Макс. | Ошибки | Отмены | Открыто, мс |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| readQueryTable | 63222 | 55877 | 7345 | 6304 | 6304 | 5599 | 522 | 183 | 26 | 0 | 0 | 11537.661 |
| readMetadataMembers | 2038 | 1001 | 1037 | 857 | 857 | 829 | 8 | 20 | 19 | 0 | 0 | 627.417 |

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
| bsl.backlog | 7558 |
| bsl.fast | 8651 |
| composition.build | 1 |
| composition.lookup | 44237 |
| data.compute.receipt | 6436 |
| data.control.warmInitialize | 1 |
| data.dispatcher.authorize | 4038 |
| data.java.warmOneShotLaunch | 0 |
| data.java.warmResidentLaunch | 1 |
| groups | 18891 |
| inventory.build | 5 |
| inventory.lookup | 445 |
| inventoryRetry | 0 |
| logical.readMetadataMembers | 2038 |
| logical.readQueryTable | 63222 |
| metadata.cache.hit | 29052 |
| metadata.cache.load | 714 |
| metadata.cache.lookup | 29766 |
| observed | 12276 |
| query.bypass | 98 |
| query.cached | 10932 |
| query.loader | 0 |
| query.reread | 0 |
| query.rereadTypes | 0 |
| query.shared | 0 |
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

Задержка цикла Host p95 / максимум — 31.883 / 265.945 мс. Наблюдаемый пик heap Host / RSS процесса — 1932.174 / 3724.066 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Dispatcher · всего 7863, Code Style 153, датчики 19

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/dispatcher:dispatch@182 | 88 |
| workers/dispatcher:<anonymous>@271 | 21 |
| core/kindQueues:take@28 | 9 |
| workers/dispatcher:reply@72 | 7 |
| workers/dispatcher:<anonymous>@154 | 6 |
| core/kindQueues:canAdmit@51 | 4 |
| workers/dispatcher:<anonymous>@209 | 3 |
| workers/dispatcher:<anonymous>@436 | 3 |
| workers/dispatcher:<anonymous>@466 | 3 |
| workers/dispatcher:<anonymous>@439 | 2 |
| workers/dispatcher:admit@106 | 2 |
| core/kindQueues:remove@17 | 2 |
| core/kindQueues:add@14 | 1 |
| workers/dataProtocol:allowed@67 | 1 |
| workers/dispatcher:drained@100 | 1 |

### Host · всего 7657, Code Style 1204, датчики 23

| Функция и строка сборки | Сэмплы |
|---|---|
| core/store/contracts:pairKey@24889 | 106 |
| execution/engine:checkTarget@24557 | 58 |
| core/store/resultCoverage:unitKey@27600 | 41 |
| core/store/results:sameShape@27827 | 32 |
| core/settings:effectiveRule@12684 | 31 |
| core/store/freshness:sequence@26410 | 29 |
| core/store/results:ownIssues@27866 | 29 |
| core/store/bslBatch:<anonymous>@24829 | 29 |
| core/store/results:<anonymous>@27845 | 22 |
| core/store/inputIndex:mismatches@25905 | 22 |
| sources/bsl/bslSource:walk2@33949 | 21 |
| core/settings:defaultOptions@12513 | 20 |
| sources/project/sourcePaths:<anonymous>@9840 | 19 |
| core/scanPlanner:checkTarget@30503 | 19 |
| core/store/results:prepare@27989 | 18 |
| sources/project/sourcePaths:excludedDirectory@9735 | 18 |
| sources/freshness/inputs:confirm@10202 | 17 |
| core/store/freshness:configKey@26048 | 17 |
| core/store/resultCoverage:pairSequence@27714 | 15 |
| core/scanPlanner:recordTargetResults@30568 | 14 |
| core/store/freshness:ordered@26413 | 12 |
| core/store/freshness:get@26386 | 12 |
| core/store/freshness:isTicketCurrent@26166 | 11 |
| workers/dataOperation:localPair@13268 | 11 |
| core/stableIdentity:stableHashParts@143 | 11 |

### Worker1 · всего 7916, Code Style 2752, датчики 21

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@11106 | 314 |
| core/flagToken:get isCancellationRequested@13308 | 311 |
| core/freezeSnapshot:freezeSnapshot@5456 | 194 |
| ruleApi/metadataApi:remember@11588 | 189 |
| ruleApi/roleRightsResult:rightKey@11176 | 158 |
| analysis/bsl/analyzeBsl:analyzeBsl@5747 | 143 |
| analysis/bsl/tokenize:tokenize@5498 | 111 |
| analysis/bsl/tokenize:emit@5504 | 89 |
| ruleApi/roleRightsResult:effectiveRights@11131 | 73 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@10039 | 52 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@10405 | 49 |
| workers/workerTransport:post@13416 | 47 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@9320 | 41 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@9238 | 35 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@8056 | 29 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@7052 | 28 |
| execution/normalizeIssues:normalizeIssues@11882 | 28 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@9563 | 26 |
| ruleApi/roleRightsResult:effectiveRight@11141 | 26 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@6945 | 23 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@9698 | 22 |
| execution/targetRunner:runTarget@11987 | 21 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@9855 | 20 |
| cache/internal:getOrCreate@5807 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@9255 | 20 |

### Worker2 · всего 7916, Code Style 2862, датчики 19

| Функция и строка сборки | Сэмплы |
|---|---|
| core/flagToken:get isCancellationRequested@13308 | 309 |
| ruleApi/roleRightsResult:effectiveRow@11106 | 294 |
| ruleApi/metadataApi:remember@11588 | 222 |
| core/freezeSnapshot:freezeSnapshot@5456 | 174 |
| analysis/bsl/analyzeBsl:analyzeBsl@5747 | 130 |
| ruleApi/roleRightsResult:rightKey@11176 | 130 |
| analysis/bsl/tokenize:tokenize@5498 | 108 |
| analysis/bsl/tokenize:emit@5504 | 84 |
| ruleApi/roleRightsResult:effectiveRights@11131 | 71 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@10039 | 59 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@9320 | 54 |
| workers/workerTransport:post@13416 | 53 |
| ruleApi/roleRightsResult:candidateKey@11173 | 41 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@7052 | 39 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@8056 | 37 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@10405 | 37 |
| execution/targetRunner:runTarget@11987 | 33 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@9238 | 32 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@9255 | 31 |
| execution/normalizeIssues:normalizeIssues@11882 | 27 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@9563 | 25 |
| ruleApi/roleRightsResult:effectiveRight@11141 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@9855 | 21 |
| analysis/bsl/analyzeBsl:parseBodies@5643 | 21 |
| cache/internal:getOrCreate@5807 | 18 |

### Worker3 · всего 7917, Code Style 3026, датчики 21

| Функция и строка сборки | Сэмплы |
|---|---|
| core/flagToken:get isCancellationRequested@13308 | 328 |
| ruleApi/roleRightsResult:effectiveRow@11106 | 326 |
| ruleApi/metadataApi:remember@11588 | 224 |
| core/freezeSnapshot:freezeSnapshot@5456 | 199 |
| ruleApi/roleRightsResult:rightKey@11176 | 161 |
| analysis/bsl/analyzeBsl:analyzeBsl@5747 | 130 |
| analysis/bsl/tokenize:tokenize@5498 | 119 |
| analysis/bsl/tokenize:emit@5504 | 117 |
| ruleApi/roleRightsResult:effectiveRights@11131 | 78 |
| workers/workerTransport:post@13416 | 67 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@9320 | 54 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@10405 | 50 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@7052 | 48 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@10039 | 46 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@9238 | 41 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@8056 | 40 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@9563 | 31 |
| ruleApi/roleRightsResult:candidateKey@11173 | 30 |
| ruleApi/roleRightsResult:effectiveRight@11141 | 29 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@9255 | 27 |
| analysis/sdbl/syntax/extractQueryLiterals:sourcePosition@6988 | 23 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@9855 | 21 |
| execution/targetRunner:assertActive@12093 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:canProvide@9562 | 19 |
| execution/normalizeIssues:normalizeIssues@11882 | 19 |

### Worker4 · всего 7956, Code Style 2857, датчики 16

| Функция и строка сборки | Сэмплы |
|---|---|
| core/flagToken:get isCancellationRequested@13308 | 311 |
| ruleApi/roleRightsResult:effectiveRow@11106 | 281 |
| core/freezeSnapshot:freezeSnapshot@5456 | 219 |
| ruleApi/metadataApi:remember@11588 | 217 |
| ruleApi/roleRightsResult:rightKey@11176 | 161 |
| analysis/bsl/analyzeBsl:analyzeBsl@5747 | 146 |
| analysis/bsl/tokenize:emit@5504 | 99 |
| analysis/bsl/tokenize:tokenize@5498 | 98 |
| ruleApi/roleRightsResult:effectiveRights@11131 | 63 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@9320 | 58 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@10039 | 49 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@10405 | 45 |
| workers/workerTransport:post@13416 | 45 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@9238 | 39 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@7052 | 34 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@8056 | 31 |
| ruleApi/roleRightsResult:candidateKey@11173 | 31 |
| execution/normalizeIssues:normalizeIssues@11882 | 30 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@9855 | 26 |
| execution/targetRunner:runTarget@11987 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@9563 | 23 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@9698 | 22 |
| ruleApi/roleRightsResult:effectiveRight@11141 | 21 |
| cache/internal:getOrCreate@5807 | 20 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@6945 | 20 |

### Data · всего 7900, Code Style 3198, датчики 50

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/dataWorker:<anonymous>@20882 | 579 |
| sources/freshness/inputGroups:add@14813 | 263 |
| core/sourcePlatform:fileUri@13767 | 251 |
| core/metadata/roleRights:selectByName@11198 | 226 |
| core/sourcePlatform:<anonymous>@13769 | 225 |
| workers/dataWorker:post@20803 | 117 |
| core/metadata/roleRights:<anonymous>@11212 | 98 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@18168 | 71 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@17021 | 63 |
| sources/metadata/composition/metadataComposition:prepare@17241 | 62 |
| sources/metadata/metadataInventory:candidateIdentity@16808 | 55 |
| core/metadata/metadataPropertyKeys:itemPath@12893 | 45 |
| sources/freshness/inputs:resolve@14375 | 42 |
| sources/project/sourcePaths:excludedDirectory@13961 | 41 |
| sources/metadata/metadataObjectSource:members@18960 | 37 |
| sources/metadata/composition/metadataComposition:lookup@17108 | 37 |
| sources/metadata/metadataInventory:resolve5@16801 | 32 |
| cache/internal:getOrCreate@5807 | 27 |
| sources/metadata/metadataReadCache:cached@16212 | 26 |
| execution/targetSources:<anonymous>@15080 | 23 |
| sources/metadata/treeDisk:<anonymous>@16381 | 20 |
| sources/metadata/queries/queryMetadataSource:readLayer@19527 | 18 |
| workers/dataWorker:<anonymous>@21028 | 18 |
| sources/metadata/composition/metadataComposition:readGroup@17331 | 18 |
| analysis/metadata/resolveTypes:declareType@7472 | 16 |
