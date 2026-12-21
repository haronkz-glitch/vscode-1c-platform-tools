# Горячий профиль УТ · detailed

Полный анализ — **49.519 с**. События commit с непустыми issueBuckets не было.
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

2026-12-21T12:29:47.555Z · ut74 · SHA `78dc2067e2d34dc77370d6b8857b9ea80ef582d4`

Стенд `dce8bf52b75bff6b17c71aaca2e88a8a7deab6d266fd5f328c855572f9ef6214`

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

Отпечаток диагностической сборки `832def48d5d96f8aea79a746216ef25c6a89de16e77a3fc637436644e11068ac`.

## Доставка, окно и завершение

Маршрут #80 подтверждён. Прямой обмен данными: Worker↔Host, результат: Worker→Host. Назначения через диспетчер: 12276, прямые назначения: 0, порции BSL: 541, ответы на промежуточном порту: 0.

Сопоставлено физических пересылок · запросы 55266, ответы с порта Host 55266, результаты 12276. Полных пар запрос–ответ — 55266.

Наблюдавшиеся лимиты допуска — 12, зарегистрированных перед стартом горячего прохода — 4, пик зарегистрированных доступных диспетчеру Worker — 4, пик занятых мест — 12.

Запросов метаданных через Host — 55197, из BSL — 48861. Метазаданий подготовлено на Host — 3625, Data → диспетчер — маршрут не существовал.

| Событие от начала прохода | мс |
|---|---|
| inventoryDone | 18379.349 |
| producerEnd | 18379.355 |
| resultSent | 48939.466 |
| resultCallback | 48939.701 |
| acceptEnd | 48949.671 |
| release | 48949.765 |
| workerFree | 48939.628 |
| drainAccepted | 48951.829 |
| producerDrained | 48951.872 |
| routesSettled | 49173.823 |
| scanReturned | 49518.773 |
| releaseObserved | 48949.765 |

release учитывает выпуски до возврата scanProject. releaseObserved включает наблюдённые поздние выпуски. После возврата зафиксировано 0 выпусков, без отметки выпуска осталось 0 допущенных операций.

### Совместные состояния

Строки разбивают шкалу на непересекающиеся участки. Активность отмечает границы исполнения в Worker. Свободный Worker доступен диспетчеру для нового назначения. Между окончанием вычисления и освобождением Worker может оставаться назначенным. Полное окно допуска не мешает назначать уже готовые задания. Входящие описания входят в занятые места только после допуска.

| Активных | Свободных | Мест занято | Полное окно | Готовая работа | Входящий запас | мс |
|---|---|---|---|---|---|---|
| 0 | 0 | 12 | true | false | true | 0.091 |
| 0 | 1 | 12 | true | false | false | 0.488 |
| 0 | 1 | 12 | true | false | true | 0.246 |
| 0 | 1 | 12 | true | true | true | 0.002 |
| 0 | 2 | 12 | true | false | false | 11.069 |
| 0 | 2 | 12 | true | false | true | 1.209 |
| 0 | 2 | 12 | true | true | false | 0.005 |
| 0 | 2 | 12 | true | true | true | 0.003 |
| 0 | 3 | 1 | false | false | false | 0.167 |
| 0 | 3 | 11 | false | false | true | 0.025 |
| 0 | 3 | 12 | true | false | false | 66.185 |
| 0 | 3 | 12 | true | false | true | 33.669 |
| 0 | 3 | 12 | true | true | false | 0.470 |
| 0 | 3 | 12 | true | true | true | 0.045 |
| 0 | 4 | 0 | false | false | false | 571.654 |
| 0 | 4 | 0 | false | false | true | 0.026 |
| 0 | 4 | 1 | false | false | false | 441.486 |
| 0 | 4 | 1 | false | false | true | 0.049 |
| 0 | 4 | 10 | false | false | true | 0.003 |
| 0 | 4 | 11 | false | false | true | 4.690 |
| 0 | 4 | 12 | true | false | false | 1894.003 |
| 0 | 4 | 12 | true | false | true | 653.154 |
| 0 | 4 | 12 | true | true | false | 0.796 |
| 0 | 4 | 12 | true | true | true | 1.116 |
| 0 | 4 | 2 | false | false | true | 0.020 |
| 0 | 4 | 3 | false | false | true | 0.003 |
| 0 | 4 | 4 | false | false | true | 0.002 |
| 0 | 4 | 5 | false | false | true | 0.002 |
| 0 | 4 | 6 | false | false | true | 0.002 |
| 0 | 4 | 7 | false | false | true | 0.004 |
| 0 | 4 | 8 | false | false | true | 0.002 |
| 0 | 4 | 9 | false | false | true | 0.002 |
| 1 | 0 | 11 | false | false | true | 0.007 |
| 1 | 0 | 11 | false | true | true | 0.002 |
| 1 | 0 | 12 | true | false | false | 0.363 |
| 1 | 0 | 12 | true | false | true | 6.538 |
| 1 | 0 | 12 | true | true | false | 0.047 |
| 1 | 0 | 12 | true | true | true | 4.044 |
| 1 | 1 | 12 | true | false | false | 1.143 |
| 1 | 1 | 12 | true | false | true | 5.654 |
| 1 | 1 | 12 | true | true | false | 0.004 |
| 1 | 1 | 12 | true | true | true | 0.122 |
| 1 | 2 | 11 | false | false | true | 0.015 |
| 1 | 2 | 12 | true | false | false | 13.135 |
| 1 | 2 | 12 | true | false | true | 47.980 |
| 1 | 2 | 12 | true | true | false | 0.035 |
| 1 | 2 | 12 | true | true | true | 0.086 |
| 1 | 2 | 2 | false | false | false | 0.134 |
| 1 | 3 | 1 | false | false | false | 22.459 |
| 1 | 3 | 11 | false | false | true | 0.587 |
| 1 | 3 | 12 | true | false | false | 96.488 |
| 1 | 3 | 12 | true | false | true | 379.450 |
| 1 | 3 | 12 | true | true | false | 0.312 |
| 1 | 3 | 12 | true | true | true | 1.192 |
| 1 | 3 | 2 | false | false | false | 1.852 |
| 2 | 0 | 10 | false | true | false | 0.085 |
| 2 | 0 | 11 | false | false | true | 0.006 |
| 2 | 0 | 11 | false | true | true | 0.107 |
| 2 | 0 | 12 | true | false | false | 0.264 |
| 2 | 0 | 12 | true | false | true | 11.114 |
| 2 | 0 | 12 | true | true | false | 0.015 |
| 2 | 0 | 12 | true | true | true | 64.264 |
| 2 | 1 | 11 | false | false | true | 0.049 |
| 2 | 1 | 12 | true | false | false | 2.913 |
| 2 | 1 | 12 | true | false | true | 56.369 |
| 2 | 1 | 12 | true | true | false | 0.008 |
| 2 | 1 | 12 | true | true | true | 2.435 |
| 2 | 1 | 3 | false | false | false | 0.089 |
| 2 | 2 | 11 | false | false | true | 0.593 |
| 2 | 2 | 12 | true | false | false | 15.269 |
| 2 | 2 | 12 | true | false | true | 350.519 |
| 2 | 2 | 12 | true | true | false | 0.053 |
| 2 | 2 | 12 | true | true | true | 1.400 |
| 2 | 2 | 2 | false | false | false | 8.558 |
| 2 | 2 | 3 | false | false | false | 6.638 |
| 3 | 0 | 10 | false | true | false | 0.468 |
| 3 | 0 | 11 | false | false | true | 0.118 |
| 3 | 0 | 11 | false | true | false | 0.183 |
| 3 | 0 | 11 | false | true | true | 2.591 |
| 3 | 0 | 12 | true | false | false | 0.940 |
| 3 | 0 | 12 | true | false | true | 98.906 |
| 3 | 0 | 12 | true | true | false | 1.955 |
| 3 | 0 | 12 | true | true | true | 2325.439 |
| 3 | 0 | 4 | false | false | false | 0.069 |
| 3 | 0 | 6 | false | false | false | 0.078 |
| 3 | 0 | 6 | false | true | false | 0.270 |
| 3 | 0 | 8 | false | true | false | 0.168 |
| 3 | 0 | 9 | false | true | false | 0.003 |
| 3 | 1 | 10 | false | true | false | 0.038 |
| 3 | 1 | 11 | false | false | true | 0.694 |
| 3 | 1 | 11 | false | true | false | 0.006 |
| 3 | 1 | 12 | true | false | false | 4.018 |
| 3 | 1 | 12 | true | false | true | 402.274 |
| 3 | 1 | 12 | true | true | false | 0.088 |
| 3 | 1 | 12 | true | true | true | 55.547 |
| 3 | 1 | 3 | false | false | false | 9.802 |
| 3 | 1 | 4 | false | false | false | 0.926 |
| 3 | 1 | 6 | false | true | false | 0.018 |
| 3 | 1 | 8 | false | true | false | 0.010 |
| 4 | 0 | 10 | false | true | false | 9.309 |
| 4 | 0 | 11 | false | false | true | 0.627 |
| 4 | 0 | 11 | false | true | false | 4.820 |
| 4 | 0 | 11 | false | true | true | 31.318 |
| 4 | 0 | 12 | true | false | false | 25.695 |
| 4 | 0 | 12 | true | false | true | 363.288 |
| 4 | 0 | 12 | true | true | false | 101.804 |
| 4 | 0 | 12 | true | true | true | 41243.929 |
| 4 | 0 | 4 | false | false | false | 5.277 |
| 4 | 0 | 5 | false | false | false | 2.055 |
| 4 | 0 | 6 | false | false | false | 1.070 |
| 4 | 0 | 6 | false | true | false | 37.302 |
| 4 | 0 | 7 | false | true | false | 0.382 |
| 4 | 0 | 8 | false | true | false | 3.696 |
| 4 | 0 | 9 | false | true | false | 0.508 |

Открытый шаг обнаружения при свободном месте окна — 443.359 мс, из них без входящего запаса и готовой работы — 431.261 мс. Шаг включает ожидание и возобновление. Чтение и декодирование содержимого приведены в bsl.read, bsl.decode и bsl.decodeHost.

### Границы стадий, мс

post — наблюдаемая длительность вызова postMessage. Датчик охватывает всю синхронную работу вызова. delivery — от его возврата до callback. Она включает нативную доставку, десериализацию и планирование. Если callback опередил возврат, delivery равна нулю, а callbackBeforeReturn хранит перекрытие. Длительности отправки и перекрытия складывать нельзя.

sourceCall заканчивается возвратом Promise или значения либо выбросом. awaitOutcome заканчивается в существующем продолжении и охватывает ожидание и возобновление. callbackToSettle заканчивается передачей ответа ожидающему Promise. По этой метке нельзя установить момент возобновления логики правила. Пакетные строки считают сообщения целиком.

tailOverlap охватывает пересечение интервалов от p95 включительно с индикатором задержки Host и GC. Каждый момент учитывается один раз в пределах столбца. Совпадение во времени не устанавливает причину.

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| discovery.batchDelivery | 541 | 0 | 0.163 | 0.249 | 0.280 | 0.456 | 92.242 | 92.242 | 0.000 | 0.000 |
| discovery.nextCall | 542 | 0 | 0.003 | 0.034 | 0.043 | 20.235 | 24.235 | 24.235 | 19.376 | 0.000 |
| discovery.nextWait | 542 | 0 | 10.711 | 101.953 | 297.530 | 1562.415 | 18277.255 | 18277.255 | 2750.699 | 229.507 |
| dispatcher.assignment.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.001 | 0.001 | 0.001 | 0.000 | 0.000 |
| dispatcher.assignment.delivery | 12276 | 0 | 0.065 | 0.101 | 0.241 | 4.329 | 914.618 | 904.129 | 11.203 | 1.681 |
| dispatcher.assignment.post | 12276 | 0 | 0.029 | 0.053 | 0.109 | 0.783 | 397.737 | 397.737 | 1.945 | 1.062 |
| dispatcher.assignment.sendToCallback | 12276 | 0 | 0.092 | 0.153 | 0.388 | 4.376 | 1312.354 | 1292.392 | 12.424 | 2.340 |
| host.gc | 523 | 0 | 2.379 | 3.748 | 5.873 | 8.019 | 1271.927 | 1271.927 | 8.646 | 127.801 |
| host.timerDelay | 1164 | 0 | 0.000 | 5.886 | 32.171 | 417.040 | 3633.333 | 3633.333 | 3068.666 | 91.493 |
| operation.accept | 18891 | missingBoundary 1 | 0.292 | 0.728 | 1.957 | 12.775 | 7185.063 | 7185.063 | 176.793 | 38.029 |
| operation.acceptToRelease | 18891 | missingBoundary 1 | 0.045 | 0.080 | 0.109 | 5.602 | 934.664 | 892.152 | 17.051 | 4.672 |
| operation.admission | 18892 | 0 | 43.669 | 29351.432 | 30262.684 | 30525.262 | 138753649.210 | 46151.626 | 750.774 | 844.068 |
| operation.admitToPreparation | 18891 | missingBoundary 1 | 1.403 | 4.618 | 6.286 | 49.760 | 35455.281 | 11564.741 | 661.963 | 186.879 |
| operation.assignmentToExecution | 12276 | missingBoundary 6616 | 0.093 | 0.153 | 0.388 | 4.378 | 1322.191 | 1302.078 | 12.442 | 2.350 |
| operation.computeEndToWorkerFree | 12276 | missingBoundary 6616 | 0.068 | 0.379 | 1.149 | 17.679 | 1558.507 | 1515.642 | 24.063 | 8.643 |
| operation.execution | 12276 | missingBoundary 6616 | 1.735 | 61.319 | 175.293 | 2018.485 | 177661.300 | 45838.088 | 1324.740 | 996.405 |
| operation.executionToAccept | 12276 | missingBoundary 6616 | 1.132 | 5.334 | 9.633 | 430.795 | 27373.655 | 13214.711 | 1411.559 | 156.768 |
| operation.preparation | 12276 | missingBoundary 6616 | 0.184 | 0.320 | 49.987 | 132.422 | 17439.379 | 4955.531 | 21.106 | 97.994 |
| operation.preparedToReady | 12276 | missingBoundary 6616 | 0.049 | 0.128 | 0.364 | 6.280 | 799.337 | 713.713 | 5.120 | 0.765 |
| operation.readyToAssignment | 12276 | missingBoundary 6616 | 10.273 | 98.534 | 191.725 | 2019.968 | 310267.061 | 43896.500 | 840.961 | 362.448 |
| operation.reservation | 18892 | 0 | 9.005 | 114.954 | 307.942 | 2401.027 | 581622.665 | 48947.092 | 2673.757 | 982.892 |
| operation.reservationUnmeasured | 6616 | 0 | 0.111 | 0.162 | 0.226 | 2401.027 | 3184.734 | 3184.734 | 653.081 | 80.989 |
| result.callbackBeforeReturn | 12276 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| result.delivery | 12276 | 0 | 0.917 | 4.871 | 8.925 | 430.599 | 24594.925 | 11366.348 | 1368.848 | 160.666 |
| result.post | 12276 | 0 | 0.025 | 0.323 | 1.056 | 17.622 | 1054.078 | 1038.725 | 22.994 | 7.028 |
| result.restore | 12276 | 0 | 0.009 | 0.037 | 0.108 | 1.280 | 180.930 | 180.930 | 5.496 | 0.000 |
| result.sendToCallback | 12276 | 0 | 1.003 | 5.090 | 9.134 | 430.685 | 25649.003 | 12187.225 | 1385.736 | 159.957 |
| source.awaitOutcome | 55266 | 0 | 0.128 | 0.858 | 2.425 | 1981.122 | 27351.765 | 18593.600 | 567.289 | 208.755 |
| source.callbackToHandler | 55266 | 0 | 0.002 | 0.003 | 0.005 | 0.642 | 96.450 | 96.450 | 0.482 | 0.000 |
| source.callbackToSettle | 55266 | 0 | 0.002 | 0.004 | 0.006 | 0.392 | 121.334 | 121.277 | 0.317 | 0.162 |
| source.handlerToCall | 55266 | 0 | 0.004 | 0.007 | 0.011 | 0.413 | 246.044 | 246.044 | 0.442 | 0.000 |
| source.metadata.request.delivery | 55197 | 0 | 0.210 | 2.850 | 6.421 | 56.554 | 37580.565 | 22112.288 | 584.075 | 771.216 |
| source.outcomeToSend | 55266 | 0 | 0.001 | 0.003 | 0.004 | 0.262 | 84.535 | 84.535 | 0.268 | 0.000 |
| source.request.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.request.delivery | 55266 | 0 | 0.210 | 2.852 | 6.444 | 56.554 | 37672.936 | 22162.973 | 588.384 | 768.802 |
| source.request.post | 55266 | 0 | 0.007 | 0.011 | 0.016 | 1.548 | 418.322 | 416.651 | 0.869 | 1.272 |
| source.request.sendToCallback | 55266 | 0 | 0.218 | 2.861 | 6.452 | 56.560 | 38091.257 | 22423.118 | 588.582 | 769.516 |
| source.response.callbackBeforeReturn | 55266 | 0 | 0.000 | 0.000 | 0.000 | 0.375 | 0.934 | 0.934 | 0.000 | 0.000 |
| source.response.delivery | 55266 | 0 | 0.045 | 0.307 | 0.770 | 10.783 | 5270.166 | 5087.904 | 34.291 | 27.479 |
| source.response.post | 55266 | 0 | 0.013 | 0.200 | 0.495 | 12.551 | 3333.136 | 3333.136 | 203.864 | 0.000 |
| source.response.sendToCallback | 55266 | 0 | 0.056 | 0.559 | 1.390 | 21.451 | 8602.368 | 8214.794 | 227.943 | 26.772 |
| source.sourceCall | 55266 | 0 | 0.027 | 0.069 | 0.122 | 7.703 | 1808.142 | 1808.142 | 7.825 | 0.000 |

#### Запросы по правилам и видам

| Стадия | Склеено | Неполные | p50 | p95 | p99 | Макс. | Сумма | Объединение | Хвост ∩ таймер | Хвост ∩ GC |
|---|---|---|---|---|---|---|---|---|---|---|
| source.bsp-predefined-values/scalar.readCommonModuleFlags.awaitOutcome | 265 | 0 | 10.150 | 21.542 | 30.248 | 44.981 | 3083.801 | 2797.143 | 13.611 | 12.372 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToHandler | 265 | 0 | 0.002 | 0.005 | 0.007 | 0.012 | 0.698 | 0.698 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.callbackToSettle | 265 | 0 | 0.004 | 0.007 | 0.009 | 0.025 | 1.123 | 1.123 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.handlerToCall | 265 | 0 | 0.003 | 0.006 | 0.009 | 0.022 | 0.892 | 0.892 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.outcomeToSend | 265 | 0 | 0.003 | 0.005 | 0.009 | 0.048 | 0.865 | 0.865 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.delivery | 265 | 0 | 0.324 | 4.868 | 9.597 | 15.387 | 295.693 | 290.820 | 11.287 | 4.527 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.post | 265 | 0 | 0.008 | 0.016 | 0.025 | 0.034 | 2.359 | 2.359 | 0.040 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.request.sendToCallback | 265 | 0 | 0.331 | 4.874 | 9.608 | 15.402 | 298.051 | 293.156 | 11.303 | 4.542 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 265 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.delivery | 265 | 0 | 0.048 | 0.073 | 0.539 | 0.631 | 12.982 | 12.982 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.post | 265 | 0 | 0.010 | 0.018 | 0.023 | 0.070 | 3.034 | 3.034 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.response.sendToCallback | 265 | 0 | 0.056 | 0.088 | 0.554 | 0.647 | 16.016 | 16.016 | 0.000 | 0.000 |
| source.bsp-predefined-values/scalar.readCommonModuleFlags.sourceCall | 265 | 0 | 0.089 | 0.141 | 0.170 | 0.184 | 25.325 | 25.325 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.awaitOutcome | 93 | 0 | 10.094 | 25.117 | 34.073 | 34.073 | 1198.582 | 1137.897 | 0.343 | 2.841 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToHandler | 93 | 0 | 0.002 | 0.005 | 0.008 | 0.008 | 0.245 | 0.245 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.callbackToSettle | 93 | 0 | 0.004 | 0.006 | 0.010 | 0.010 | 0.381 | 0.381 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.handlerToCall | 93 | 0 | 0.003 | 0.005 | 0.009 | 0.009 | 0.299 | 0.299 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.outcomeToSend | 93 | 0 | 0.003 | 0.006 | 0.007 | 0.007 | 0.280 | 0.280 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.delivery | 93 | 0 | 0.368 | 6.723 | 27.284 | 27.284 | 152.061 | 151.693 | 39.006 | 7.328 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.post | 93 | 0 | 0.008 | 0.016 | 0.021 | 0.021 | 0.825 | 0.825 | 0.019 | 0.019 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.request.sendToCallback | 93 | 0 | 0.375 | 6.729 | 27.303 | 27.303 | 152.886 | 152.511 | 39.039 | 7.347 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.callbackBeforeReturn | 93 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.delivery | 93 | 0 | 0.046 | 0.069 | 0.784 | 0.784 | 5.041 | 5.041 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.post | 93 | 0 | 0.009 | 0.016 | 0.080 | 0.080 | 1.041 | 1.041 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.response.sendToCallback | 93 | 0 | 0.054 | 0.094 | 0.792 | 0.792 | 6.082 | 6.082 | 0.000 | 0.000 |
| source.bsp-user-messages/scalar.readCommonModuleFlags.sourceCall | 93 | 0 | 0.090 | 0.135 | 0.186 | 0.186 | 8.905 | 8.905 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.awaitOutcome | 1627 | 0 | 0.001 | 0.002 | 0.004 | 0.062 | 2.071 | 2.071 | 0.004 | 0.000 |
| source.common-module-type/scalar.readConfiguration.callbackToHandler | 1627 | 0 | 0.001 | 0.003 | 0.004 | 0.033 | 2.698 | 2.698 | 0.004 | 0.000 |
| source.common-module-type/scalar.readConfiguration.callbackToSettle | 1627 | 0 | 0.002 | 0.004 | 0.005 | 0.026 | 3.921 | 3.921 | 0.000 | 0.005 |
| source.common-module-type/scalar.readConfiguration.handlerToCall | 1627 | 0 | 0.002 | 0.003 | 0.005 | 0.007 | 3.506 | 3.506 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.outcomeToSend | 1627 | 0 | 0.001 | 0.002 | 0.004 | 0.021 | 1.948 | 1.948 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.delivery | 1627 | 0 | 1.132 | 3.397 | 5.146 | 7.566 | 2199.159 | 1674.831 | 8.722 | 43.733 |
| source.common-module-type/scalar.readConfiguration.request.post | 1627 | 0 | 0.003 | 0.005 | 0.008 | 0.014 | 5.503 | 5.503 | 0.005 | 0.000 |
| source.common-module-type/scalar.readConfiguration.request.sendToCallback | 1627 | 0 | 1.136 | 3.401 | 5.148 | 7.570 | 2204.662 | 1678.488 | 8.722 | 43.739 |
| source.common-module-type/scalar.readConfiguration.response.callbackBeforeReturn | 1627 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.delivery | 1627 | 0 | 0.039 | 0.049 | 0.063 | 3.738 | 51.264 | 50.996 | 0.009 | 0.282 |
| source.common-module-type/scalar.readConfiguration.response.post | 1627 | 0 | 0.006 | 0.008 | 0.010 | 0.027 | 9.415 | 9.415 | 0.000 | 0.000 |
| source.common-module-type/scalar.readConfiguration.response.sendToCallback | 1627 | 0 | 0.043 | 0.056 | 0.072 | 3.743 | 60.678 | 60.356 | 0.000 | 0.282 |
| source.common-module-type/scalar.readConfiguration.sourceCall | 1627 | 0 | 0.003 | 0.005 | 0.007 | 0.102 | 6.098 | 6.098 | 0.005 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.awaitOutcome | 6304 | 0 | 0.270 | 0.668 | 1.020 | 1978.800 | 7955.409 | 4001.713 | 338.528 | 49.216 |
| source.query-ambiguous-field/batch.readQueryTable.callbackToHandler | 6304 | 0 | 0.002 | 0.004 | 0.006 | 0.024 | 12.342 | 12.342 | 0.046 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.callbackToSettle | 6304 | 0 | 0.002 | 0.004 | 0.006 | 0.096 | 15.097 | 15.097 | 0.159 | 0.028 |
| source.query-ambiguous-field/batch.readQueryTable.handlerToCall | 6304 | 0 | 0.004 | 0.008 | 0.013 | 0.035 | 31.344 | 31.344 | 0.069 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.outcomeToSend | 6304 | 0 | 0.002 | 0.003 | 0.005 | 0.025 | 12.129 | 12.129 | 0.055 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.request.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.request.delivery | 6304 | 0 | 0.226 | 3.427 | 7.425 | 46.773 | 4981.764 | 4465.769 | 203.901 | 154.678 |
| source.query-ambiguous-field/batch.readQueryTable.request.post | 6304 | 0 | 0.008 | 0.013 | 0.020 | 1.548 | 60.791 | 60.740 | 0.239 | 0.314 |
| source.query-ambiguous-field/batch.readQueryTable.request.sendToCallback | 6304 | 0 | 0.236 | 3.440 | 7.433 | 46.781 | 5042.555 | 4522.335 | 203.984 | 154.891 |
| source.query-ambiguous-field/batch.readQueryTable.response.callbackBeforeReturn | 6304 | 0 | 0.000 | 0.000 | 0.000 | 0.148 | 0.167 | 0.167 | 0.000 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.response.delivery | 6304 | 0 | 0.057 | 0.130 | 0.370 | 10.669 | 556.302 | 554.485 | 4.253 | 1.427 |
| source.query-ambiguous-field/batch.readQueryTable.response.post | 6304 | 0 | 0.020 | 0.070 | 0.117 | 1.309 | 180.883 | 180.883 | 0.886 | 0.000 |
| source.query-ambiguous-field/batch.readQueryTable.response.sendToCallback | 6304 | 0 | 0.076 | 0.204 | 0.541 | 10.768 | 737.018 | 734.554 | 5.236 | 1.275 |
| source.query-ambiguous-field/batch.readQueryTable.sourceCall | 6304 | 0 | 0.033 | 0.066 | 0.095 | 2.313 | 239.146 | 239.146 | 0.442 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.awaitOutcome | 4767 | 0 | 0.235 | 0.510 | 0.680 | 3.063 | 1307.183 | 1307.183 | 1.202 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToHandler | 4767 | 0 | 0.001 | 0.003 | 0.005 | 0.194 | 7.703 | 7.703 | 0.016 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.callbackToSettle | 4767 | 0 | 0.002 | 0.004 | 0.005 | 0.030 | 9.308 | 9.308 | 0.008 | 0.009 |
| source.query-ambiguous-field/scalar.readQueryTable.handlerToCall | 4767 | 0 | 0.003 | 0.006 | 0.011 | 0.026 | 18.520 | 18.520 | 0.044 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.outcomeToSend | 4767 | 0 | 0.001 | 0.002 | 0.004 | 0.031 | 7.251 | 7.251 | 0.012 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.request.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.request.delivery | 4767 | 0 | 0.236 | 2.319 | 5.177 | 17.648 | 2733.970 | 2534.124 | 26.202 | 144.611 |
| source.query-ambiguous-field/scalar.readQueryTable.request.post | 4767 | 0 | 0.007 | 0.009 | 0.013 | 0.316 | 33.052 | 33.052 | 0.000 | 0.025 |
| source.query-ambiguous-field/scalar.readQueryTable.request.sendToCallback | 4767 | 0 | 0.243 | 2.327 | 5.185 | 17.656 | 2767.021 | 2564.020 | 26.209 | 144.757 |
| source.query-ambiguous-field/scalar.readQueryTable.response.callbackBeforeReturn | 4767 | 0 | 0.000 | 0.000 | 0.000 | 0.079 | 0.079 | 0.079 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.response.delivery | 4767 | 0 | 0.066 | 0.128 | 0.176 | 8.942 | 383.264 | 382.370 | 0.289 | 0.053 |
| source.query-ambiguous-field/scalar.readQueryTable.response.post | 4767 | 0 | 0.032 | 0.073 | 0.099 | 0.213 | 174.786 | 174.786 | 0.359 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryTable.response.sendToCallback | 4767 | 0 | 0.097 | 0.201 | 0.272 | 8.998 | 557.971 | 556.519 | 0.565 | 0.053 |
| source.query-ambiguous-field/scalar.readQueryTable.sourceCall | 4767 | 0 | 0.026 | 0.044 | 0.065 | 2.273 | 139.523 | 139.523 | 0.453 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.awaitOutcome | 4579 | 0 | 0.072 | 0.252 | 0.940 | 7.850 | 558.977 | 558.977 | 1.100 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.callbackToHandler | 4579 | 0 | 0.001 | 0.003 | 0.005 | 0.021 | 7.592 | 7.592 | 0.006 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.callbackToSettle | 4579 | 0 | 0.002 | 0.004 | 0.006 | 0.135 | 9.279 | 9.278 | 0.009 | 0.004 |
| source.query-ambiguous-field/scalar.readQueryType.handlerToCall | 4579 | 0 | 0.004 | 0.007 | 0.011 | 0.279 | 22.382 | 22.382 | 0.023 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.outcomeToSend | 4579 | 0 | 0.001 | 0.002 | 0.004 | 0.018 | 6.514 | 6.514 | 0.006 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.request.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.request.delivery | 4579 | 0 | 0.162 | 2.468 | 5.708 | 18.030 | 2531.740 | 2302.077 | 57.029 | 126.529 |
| source.query-ambiguous-field/scalar.readQueryType.request.post | 4579 | 0 | 0.007 | 0.010 | 0.014 | 0.059 | 32.298 | 32.292 | 0.035 | 0.038 |
| source.query-ambiguous-field/scalar.readQueryType.request.sendToCallback | 4579 | 0 | 0.169 | 2.478 | 5.715 | 18.037 | 2564.038 | 2332.810 | 57.047 | 126.713 |
| source.query-ambiguous-field/scalar.readQueryType.response.callbackBeforeReturn | 4579 | 0 | 0.000 | 0.000 | 0.000 | 0.047 | 0.047 | 0.047 | 0.000 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.delivery | 4579 | 0 | 0.047 | 0.064 | 0.151 | 6.877 | 258.595 | 246.093 | 0.147 | 0.346 |
| source.query-ambiguous-field/scalar.readQueryType.response.post | 4579 | 0 | 0.014 | 0.025 | 0.058 | 0.347 | 71.768 | 71.768 | 0.167 | 0.000 |
| source.query-ambiguous-field/scalar.readQueryType.response.sendToCallback | 4579 | 0 | 0.060 | 0.089 | 0.212 | 6.891 | 330.317 | 317.633 | 0.276 | 0.288 |
| source.query-ambiguous-field/scalar.readQueryType.sourceCall | 4579 | 0 | 0.034 | 0.074 | 0.153 | 0.979 | 184.071 | 184.071 | 0.227 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.awaitOutcome | 8 | 0 | 0.283 | 0.822 | 0.822 | 0.822 | 3.237 | 3.237 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToHandler | 8 | 0 | 0.001 | 0.002 | 0.002 | 0.002 | 0.011 | 0.011 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.callbackToSettle | 8 | 0 | 0.002 | 0.005 | 0.005 | 0.005 | 0.021 | 0.021 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.handlerToCall | 8 | 0 | 0.003 | 0.004 | 0.004 | 0.004 | 0.028 | 0.028 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.outcomeToSend | 8 | 0 | 0.001 | 0.002 | 0.002 | 0.002 | 0.013 | 0.013 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.delivery | 8 | 0 | 0.407 | 5.991 | 5.991 | 5.991 | 12.476 | 12.476 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.post | 8 | 0 | 0.007 | 0.010 | 0.010 | 0.010 | 0.064 | 0.064 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.request.sendToCallback | 8 | 0 | 0.414 | 6.000 | 6.000 | 6.000 | 12.540 | 12.540 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.callbackBeforeReturn | 8 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.delivery | 8 | 0 | 0.084 | 0.229 | 0.229 | 0.229 | 0.860 | 0.860 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.post | 8 | 0 | 0.037 | 0.099 | 0.099 | 0.099 | 0.415 | 0.415 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.response.sendToCallback | 8 | 0 | 0.121 | 0.328 | 0.328 | 0.328 | 1.275 | 1.275 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryTable.sourceCall | 8 | 0 | 0.026 | 0.045 | 0.045 | 0.045 | 0.232 | 0.232 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.awaitOutcome | 10229 | 0 | 0.043 | 0.141 | 0.342 | 31.034 | 580.295 | 580.295 | 27.750 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToHandler | 10229 | 0 | 0.001 | 0.003 | 0.005 | 0.077 | 16.557 | 16.557 | 0.021 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.callbackToSettle | 10229 | 0 | 0.002 | 0.003 | 0.005 | 0.079 | 19.144 | 19.144 | 0.029 | 0.017 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.handlerToCall | 10229 | 0 | 0.004 | 0.007 | 0.010 | 0.083 | 45.763 | 45.763 | 0.074 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.outcomeToSend | 10229 | 0 | 0.001 | 0.002 | 0.004 | 0.063 | 12.632 | 12.632 | 0.023 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.delivery | 10229 | 0 | 0.105 | 1.849 | 4.804 | 55.456 | 4329.137 | 4032.111 | 50.217 | 218.490 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.post | 10229 | 0 | 0.007 | 0.010 | 0.014 | 0.128 | 68.953 | 68.845 | 0.046 | 0.228 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.request.sendToCallback | 10229 | 0 | 0.112 | 1.856 | 4.811 | 55.465 | 4398.090 | 4096.565 | 50.234 | 218.796 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.callbackBeforeReturn | 10229 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.delivery | 10229 | 0 | 0.042 | 0.057 | 0.088 | 10.783 | 454.337 | 451.912 | 0.979 | 2.541 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.post | 10229 | 0 | 0.011 | 0.019 | 0.030 | 1.743 | 126.159 | 126.159 | 3.604 | 0.000 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.response.sendToCallback | 10229 | 0 | 0.051 | 0.073 | 0.117 | 10.793 | 580.496 | 576.788 | 4.656 | 2.541 |
| source.query-composite-reference-field-coverage/scalar.readQueryType.sourceCall | 10229 | 0 | 0.029 | 0.063 | 0.141 | 2.988 | 349.302 | 349.302 | 0.449 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.awaitOutcome | 857 | 0 | 0.157 | 0.556 | 2.609 | 35.994 | 360.078 | 358.251 | 0.855 | 2.667 |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToHandler | 857 | 0 | 0.001 | 0.003 | 0.004 | 0.019 | 1.312 | 1.312 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.callbackToSettle | 857 | 0 | 0.002 | 0.004 | 0.005 | 0.018 | 1.742 | 1.742 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.handlerToCall | 857 | 0 | 0.004 | 0.007 | 0.009 | 0.028 | 4.054 | 4.054 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.outcomeToSend | 857 | 0 | 0.002 | 0.003 | 0.005 | 0.023 | 1.602 | 1.602 | 0.003 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.delivery | 857 | 0 | 0.183 | 2.170 | 5.669 | 16.935 | 455.464 | 443.005 | 3.040 | 24.782 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.post | 857 | 0 | 0.008 | 0.012 | 0.030 | 0.107 | 7.960 | 7.960 | 0.000 | 0.030 |
| source.read-attributes-by-reference/batch.readMetadataMembers.request.sendToCallback | 857 | 0 | 0.192 | 2.177 | 5.679 | 16.943 | 463.425 | 450.728 | 3.040 | 24.854 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.callbackBeforeReturn | 857 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.delivery | 857 | 0 | 0.050 | 0.078 | 0.214 | 2.473 | 46.277 | 46.277 | 0.135 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.post | 857 | 0 | 0.016 | 0.028 | 0.082 | 1.708 | 17.470 | 17.470 | 0.082 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.response.sendToCallback | 857 | 0 | 0.065 | 0.125 | 0.233 | 2.595 | 63.747 | 63.747 | 0.217 | 0.000 |
| source.read-attributes-by-reference/batch.readMetadataMembers.sourceCall | 857 | 0 | 0.027 | 0.046 | 0.150 | 0.265 | 26.578 | 26.578 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.awaitOutcome | 16008 | 0 | 0.153 | 0.328 | 0.609 | 213.131 | 6543.730 | 5731.894 | 76.899 | 87.893 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToHandler | 16008 | 0 | 0.001 | 0.003 | 0.005 | 0.134 | 25.009 | 25.009 | 0.034 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.callbackToSettle | 16008 | 0 | 0.002 | 0.004 | 0.005 | 0.392 | 32.806 | 32.801 | 0.047 | 0.022 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.handlerToCall | 16008 | 0 | 0.004 | 0.007 | 0.009 | 0.149 | 66.557 | 66.557 | 0.077 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.outcomeToSend | 16008 | 0 | 0.001 | 0.002 | 0.004 | 0.059 | 23.057 | 23.057 | 0.041 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.delivery | 16008 | 0 | 0.190 | 2.421 | 5.072 | 54.743 | 9073.787 | 7553.964 | 96.059 | 348.643 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.post | 16008 | 0 | 0.008 | 0.010 | 0.013 | 0.292 | 126.403 | 126.251 | 0.035 | 0.083 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.request.sendToCallback | 16008 | 0 | 0.198 | 2.430 | 5.086 | 54.751 | 9200.190 | 7657.226 | 96.059 | 349.029 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.callbackBeforeReturn | 16008 | 0 | 0.000 | 0.000 | 0.000 | 0.375 | 0.380 | 0.380 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.delivery | 16008 | 0 | 0.040 | 0.060 | 0.089 | 7.112 | 748.171 | 743.979 | 4.676 | 4.289 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.post | 16008 | 0 | 0.008 | 0.020 | 0.029 | 1.703 | 186.436 | 186.436 | 1.773 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.response.sendToCallback | 16008 | 0 | 0.048 | 0.077 | 0.119 | 7.118 | 934.227 | 928.837 | 6.279 | 4.268 |
| source.read-attributes-by-reference/scalar.readMetadataMembers.sourceCall | 16008 | 0 | 0.024 | 0.035 | 0.053 | 3.706 | 412.644 | 412.644 | 3.497 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.awaitOutcome | 2744 | 0 | 0.096 | 0.133 | 0.183 | 1981.122 | 2227.908 | 2227.908 | 331.246 | 49.216 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToHandler | 2744 | 0 | 0.002 | 0.003 | 0.005 | 0.024 | 4.849 | 4.849 | 0.005 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.callbackToSettle | 2744 | 0 | 0.002 | 0.004 | 0.006 | 0.033 | 6.843 | 6.843 | 0.037 | 0.005 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.handlerToCall | 2744 | 0 | 0.002 | 0.004 | 0.005 | 0.366 | 7.002 | 7.002 | 0.005 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.outcomeToSend | 2744 | 0 | 0.002 | 0.003 | 0.004 | 0.076 | 4.700 | 4.700 | 0.019 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.delivery | 2744 | 0 | 0.801 | 4.342 | 8.343 | 56.554 | 3794.580 | 3025.881 | 115.408 | 49.816 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.post | 2744 | 0 | 0.006 | 0.009 | 0.013 | 0.070 | 17.200 | 17.189 | 0.026 | 0.159 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.request.sendToCallback | 2744 | 0 | 0.806 | 4.348 | 8.351 | 56.560 | 3811.780 | 3039.553 | 115.418 | 49.875 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.callbackBeforeReturn | 2744 | 0 | 0.000 | 0.000 | 0.000 | 0.157 | 0.157 | 0.157 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.delivery | 2744 | 0 | 0.042 | 0.054 | 0.173 | 8.684 | 152.712 | 152.170 | 0.438 | 0.044 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.post | 2744 | 0 | 0.008 | 0.012 | 0.017 | 0.218 | 24.043 | 24.043 | 0.059 | 0.000 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.response.sendToCallback | 2744 | 0 | 0.050 | 0.065 | 0.182 | 8.701 | 176.597 | 175.966 | 0.561 | 0.044 |
| source.read-attributes-by-reference/scalar.readMetadataOwner.sourceCall | 2744 | 0 | 0.056 | 0.081 | 0.104 | 7.703 | 174.644 | 174.644 | 0.370 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.awaitOutcome | 1112 | 0 | 0.061 | 0.118 | 0.165 | 0.453 | 76.026 | 76.026 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToHandler | 1112 | 0 | 0.002 | 0.004 | 0.006 | 0.642 | 2.659 | 2.659 | 0.299 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.callbackToSettle | 1112 | 0 | 0.002 | 0.005 | 0.007 | 0.028 | 2.628 | 2.628 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.handlerToCall | 1112 | 0 | 0.006 | 0.011 | 0.014 | 0.029 | 7.221 | 7.221 | 0.062 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.outcomeToSend | 1112 | 0 | 0.001 | 0.002 | 0.004 | 0.262 | 1.775 | 1.775 | 0.005 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.delivery | 1112 | 0 | 0.351 | 3.587 | 8.039 | 33.550 | 1024.966 | 995.763 | 33.035 | 37.361 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.post | 1112 | 0 | 0.007 | 0.013 | 0.018 | 0.267 | 9.386 | 9.386 | 0.094 | 0.042 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.request.sendToCallback | 1112 | 0 | 0.357 | 3.597 | 8.046 | 33.559 | 1034.352 | 1004.872 | 33.051 | 37.395 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.callbackBeforeReturn | 1112 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.delivery | 1112 | 0 | 0.044 | 0.062 | 2.569 | 8.795 | 116.036 | 116.009 | 0.010 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.post | 1112 | 0 | 0.011 | 0.017 | 0.024 | 0.080 | 13.253 | 13.253 | 0.018 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.response.sendToCallback | 1112 | 0 | 0.055 | 0.076 | 2.602 | 8.806 | 129.289 | 129.251 | 0.026 | 0.000 |
| source.read-attributes-by-reference/scalar.resolveMetadataType.sourceCall | 1112 | 0 | 0.023 | 0.038 | 0.055 | 0.575 | 27.751 | 27.751 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.awaitOutcome | 769 | 0 | 1.078 | 1.522 | 2.207 | 14.851 | 874.024 | 874.024 | 25.344 | 3.030 |
| source.right-delete/scalar.readRoleRights.callbackToHandler | 769 | 0 | 0.002 | 0.003 | 0.004 | 0.010 | 1.385 | 1.385 | 0.015 | 0.000 |
| source.right-delete/scalar.readRoleRights.callbackToSettle | 769 | 0 | 0.003 | 0.005 | 0.007 | 0.012 | 2.547 | 2.547 | 0.006 | 0.006 |
| source.right-delete/scalar.readRoleRights.handlerToCall | 769 | 0 | 0.006 | 0.009 | 0.013 | 0.294 | 4.971 | 4.971 | 0.011 | 0.000 |
| source.right-delete/scalar.readRoleRights.outcomeToSend | 769 | 0 | 0.002 | 0.005 | 0.007 | 0.038 | 1.961 | 1.961 | 0.037 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.request.delivery | 769 | 0 | 0.942 | 6.521 | 10.242 | 23.240 | 1338.206 | 1246.944 | 77.313 | 3.073 |
| source.right-delete/scalar.readRoleRights.request.post | 769 | 0 | 0.004 | 0.007 | 0.010 | 0.060 | 3.298 | 3.298 | 0.014 | 0.007 |
| source.right-delete/scalar.readRoleRights.request.sendToCallback | 769 | 0 | 0.946 | 6.525 | 10.246 | 23.245 | 1341.504 | 1250.055 | 77.327 | 3.078 |
| source.right-delete/scalar.readRoleRights.response.callbackBeforeReturn | 769 | 0 | 0.000 | 0.000 | 0.000 | 0.104 | 0.104 | 0.104 | 0.000 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.delivery | 769 | 0 | 0.336 | 0.562 | 0.885 | 4.335 | 290.216 | 289.882 | 1.011 | 1.472 |
| source.right-delete/scalar.readRoleRights.response.post | 769 | 0 | 0.278 | 0.506 | 0.668 | 0.927 | 238.276 | 238.276 | 1.577 | 0.000 |
| source.right-delete/scalar.readRoleRights.response.sendToCallback | 769 | 0 | 0.616 | 1.042 | 1.246 | 5.056 | 528.389 | 527.726 | 4.211 | 1.170 |
| source.right-delete/scalar.readRoleRights.sourceCall | 769 | 0 | 0.099 | 0.156 | 0.188 | 0.986 | 83.791 | 83.791 | 0.433 | 0.000 |
| source.right-delete/scalar.resolveLocations.awaitOutcome | 37 | 0 | 0.006 | 0.012 | 0.021 | 0.021 | 0.242 | 0.242 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.callbackToHandler | 37 | 0 | 0.002 | 0.006 | 0.006 | 0.006 | 0.111 | 0.111 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.callbackToSettle | 37 | 0 | 0.002 | 0.007 | 0.012 | 0.012 | 0.109 | 0.109 | 0.000 | 0.012 |
| source.right-delete/scalar.resolveLocations.handlerToCall | 37 | 0 | 0.004 | 0.007 | 0.020 | 0.020 | 0.169 | 0.169 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.outcomeToSend | 37 | 0 | 0.001 | 0.003 | 0.004 | 0.004 | 0.058 | 0.058 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.delivery | 37 | 0 | 0.209 | 7.926 | 12.045 | 12.045 | 55.270 | 55.011 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.post | 37 | 0 | 0.008 | 0.015 | 0.016 | 0.016 | 0.321 | 0.321 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.request.sendToCallback | 37 | 0 | 0.215 | 7.932 | 12.053 | 12.053 | 55.591 | 55.325 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.callbackBeforeReturn | 37 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.delivery | 37 | 0 | 0.017 | 0.343 | 1.007 | 1.007 | 2.368 | 2.368 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.post | 37 | 0 | 0.008 | 0.012 | 0.013 | 0.013 | 0.280 | 0.280 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.response.sendToCallback | 37 | 0 | 0.028 | 0.352 | 1.017 | 1.017 | 2.648 | 2.648 | 0.000 | 0.000 |
| source.right-delete/scalar.resolveLocations.sourceCall | 37 | 0 | 0.006 | 0.013 | 0.014 | 0.014 | 0.281 | 0.281 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.awaitOutcome | 771 | 0 | 0.895 | 1.285 | 1.543 | 2.650 | 653.674 | 653.674 | 2.148 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.004 | 0.007 | 0.041 | 1.902 | 1.902 | 0.005 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.003 | 0.006 | 0.009 | 0.023 | 2.623 | 2.623 | 0.008 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.handlerToCall | 771 | 0 | 0.005 | 0.009 | 0.020 | 0.413 | 4.863 | 4.863 | 0.015 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.outcomeToSend | 771 | 0 | 0.002 | 0.004 | 0.006 | 0.019 | 1.473 | 1.473 | 0.009 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.request.delivery | 771 | 0 | 0.515 | 4.662 | 10.071 | 18.756 | 976.775 | 903.237 | 42.370 | 12.114 |
| source.right-interactive-delete/scalar.readRoleRights.request.post | 771 | 0 | 0.008 | 0.013 | 0.022 | 0.049 | 6.535 | 6.535 | 0.012 | 0.089 |
| source.right-interactive-delete/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 0.521 | 4.670 | 10.078 | 18.760 | 983.310 | 909.287 | 42.375 | 12.132 |
| source.right-interactive-delete/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.delivery | 771 | 0 | 0.335 | 0.599 | 1.285 | 4.787 | 296.403 | 296.403 | 0.365 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.post | 771 | 0 | 0.266 | 0.486 | 0.616 | 0.749 | 226.388 | 226.388 | 1.003 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.599 | 1.073 | 1.686 | 5.419 | 522.790 | 522.649 | 0.874 | 0.000 |
| source.right-interactive-delete/scalar.readRoleRights.sourceCall | 771 | 0 | 0.003 | 0.006 | 0.010 | 0.093 | 2.809 | 2.809 | 0.009 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.awaitOutcome | 1 | 0 | 0.012 | 0.012 | 0.012 | 0.012 | 0.012 | 0.012 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToHandler | 1 | 0 | 0.006 | 0.006 | 0.006 | 0.006 | 0.006 | 0.006 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.callbackToSettle | 1 | 0 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.002 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.handlerToCall | 1 | 0 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.007 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.outcomeToSend | 1 | 0 | 0.003 | 0.003 | 0.003 | 0.003 | 0.003 | 0.003 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.delivery | 1 | 0 | 0.060 | 0.060 | 0.060 | 0.060 | 0.060 | 0.060 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.post | 1 | 0 | 0.013 | 0.013 | 0.013 | 0.013 | 0.013 | 0.013 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.request.sendToCallback | 1 | 0 | 0.074 | 0.074 | 0.074 | 0.074 | 0.074 | 0.074 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.callbackBeforeReturn | 1 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.delivery | 1 | 0 | 0.044 | 0.044 | 0.044 | 0.044 | 0.044 | 0.044 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.post | 1 | 0 | 0.010 | 0.010 | 0.010 | 0.010 | 0.010 | 0.010 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.response.sendToCallback | 1 | 0 | 0.054 | 0.054 | 0.054 | 0.054 | 0.054 | 0.054 | 0.000 | 0.000 |
| source.right-interactive-delete/scalar.resolveLocations.sourceCall | 1 | 0 | 0.014 | 0.014 | 0.014 | 0.014 | 0.014 | 0.014 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.awaitOutcome | 771 | 0 | 0.859 | 1.305 | 1.457 | 2.347 | 625.051 | 625.051 | 0.353 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToHandler | 771 | 0 | 0.002 | 0.005 | 0.007 | 0.019 | 1.855 | 1.855 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.callbackToSettle | 771 | 0 | 0.003 | 0.006 | 0.008 | 0.013 | 2.396 | 2.396 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.handlerToCall | 771 | 0 | 0.006 | 0.010 | 0.013 | 0.026 | 4.668 | 4.668 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.outcomeToSend | 771 | 0 | 0.002 | 0.004 | 0.006 | 0.018 | 1.444 | 1.444 | 0.009 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.delivery | 771 | 0 | 0.287 | 3.533 | 7.852 | 10.044 | 646.037 | 616.457 | 12.266 | 9.253 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.post | 771 | 0 | 0.008 | 0.014 | 0.023 | 0.324 | 7.168 | 7.160 | 0.000 | 0.015 |
| source.right-predefined-data-deletion/scalar.readRoleRights.request.sendToCallback | 771 | 0 | 0.296 | 3.544 | 7.862 | 10.059 | 653.205 | 623.388 | 12.266 | 9.284 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.callbackBeforeReturn | 771 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.delivery | 771 | 0 | 0.226 | 0.381 | 2.137 | 4.068 | 214.088 | 213.703 | 0.000 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.post | 771 | 0 | 0.169 | 0.335 | 0.431 | 0.502 | 145.538 | 145.538 | 0.242 | 0.000 |
| source.right-predefined-data-deletion/scalar.readRoleRights.response.sendToCallback | 771 | 0 | 0.395 | 0.731 | 2.318 | 4.243 | 359.626 | 359.046 | 0.000 | 0.324 |
| source.right-predefined-data-deletion/scalar.readRoleRights.sourceCall | 771 | 0 | 0.003 | 0.006 | 0.007 | 0.022 | 2.520 | 2.520 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.awaitOutcome | 271 | 0 | 0.019 | 0.030 | 0.043 | 3.451 | 8.871 | 8.871 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.callbackToHandler | 271 | 0 | 0.003 | 0.005 | 0.007 | 0.019 | 0.809 | 0.809 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.callbackToSettle | 271 | 0 | 0.003 | 0.007 | 0.010 | 0.024 | 1.032 | 1.032 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.handlerToCall | 271 | 0 | 0.005 | 0.008 | 0.010 | 0.022 | 1.438 | 1.438 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.outcomeToSend | 271 | 0 | 0.001 | 0.003 | 0.004 | 0.006 | 0.421 | 0.421 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.delivery | 271 | 0 | 0.067 | 4.192 | 8.660 | 14.510 | 213.326 | 194.977 | 7.690 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.post | 271 | 0 | 0.007 | 0.012 | 0.015 | 0.026 | 2.177 | 2.177 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.request.sendToCallback | 271 | 0 | 0.074 | 4.199 | 8.667 | 14.521 | 215.502 | 197.105 | 7.701 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.callbackBeforeReturn | 271 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.delivery | 271 | 0 | 0.587 | 1.079 | 2.590 | 4.587 | 190.150 | 190.150 | 0.026 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.post | 271 | 0 | 0.738 | 1.261 | 1.450 | 1.630 | 223.717 | 223.717 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.response.sendToCallback | 271 | 0 | 1.336 | 2.439 | 3.694 | 5.732 | 413.868 | 406.392 | 0.206 | 0.000 |
| source.right-related-role-consistency/scalar.listMetadata.sourceCall | 271 | 0 | 0.023 | 0.040 | 0.045 | 0.048 | 6.532 | 6.532 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.awaitOutcome | 334 | 0 | 0.004 | 0.404 | 0.475 | 0.538 | 52.220 | 52.220 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToHandler | 334 | 0 | 0.003 | 0.006 | 0.008 | 0.009 | 1.157 | 1.157 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.callbackToSettle | 334 | 0 | 0.004 | 0.007 | 0.009 | 0.013 | 1.485 | 1.485 | 0.000 | 0.008 |
| source.right-related-role-consistency/scalar.readRoleRights.handlerToCall | 334 | 0 | 0.005 | 0.009 | 0.018 | 0.059 | 1.894 | 1.894 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.outcomeToSend | 334 | 0 | 0.002 | 0.004 | 0.004 | 0.007 | 0.645 | 0.645 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.delivery | 334 | 0 | 0.070 | 7.440 | 10.640 | 15.040 | 346.096 | 333.835 | 15.146 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.post | 334 | 0 | 0.009 | 0.016 | 0.020 | 0.023 | 3.371 | 3.371 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.request.sendToCallback | 334 | 0 | 0.080 | 7.450 | 10.646 | 15.048 | 349.468 | 337.116 | 15.146 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.callbackBeforeReturn | 334 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.delivery | 334 | 0 | 4.874 | 7.718 | 8.544 | 9.874 | 1082.027 | 1076.208 | 0.174 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.post | 334 | 0 | 0.043 | 10.046 | 11.102 | 12.551 | 1473.693 | 1473.693 | 30.952 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.response.sendToCallback | 334 | 0 | 8.247 | 16.796 | 19.289 | 21.451 | 2555.720 | 2462.445 | 28.155 | 0.000 |
| source.right-related-role-consistency/scalar.readRoleRights.sourceCall | 334 | 0 | 0.009 | 0.029 | 0.043 | 0.054 | 4.577 | 4.577 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.awaitOutcome | 31 | 0 | 0.009 | 0.013 | 0.013 | 0.013 | 0.269 | 0.269 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToHandler | 31 | 0 | 0.005 | 0.006 | 0.007 | 0.007 | 0.148 | 0.148 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.callbackToSettle | 31 | 0 | 0.004 | 0.025 | 0.036 | 0.036 | 0.224 | 0.224 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.handlerToCall | 31 | 0 | 0.006 | 0.008 | 0.009 | 0.009 | 0.173 | 0.173 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.outcomeToSend | 31 | 0 | 0.002 | 0.003 | 0.003 | 0.003 | 0.062 | 0.062 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.delivery | 31 | 0 | 0.082 | 6.174 | 6.234 | 6.234 | 37.040 | 37.040 | 0.119 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.post | 31 | 0 | 0.013 | 0.018 | 0.020 | 0.020 | 0.389 | 0.389 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.request.sendToCallback | 31 | 0 | 0.097 | 6.185 | 6.245 | 6.245 | 37.430 | 37.430 | 0.119 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.callbackBeforeReturn | 31 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.delivery | 31 | 0 | 0.042 | 3.991 | 4.294 | 4.294 | 22.651 | 22.651 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.post | 31 | 0 | 0.010 | 0.015 | 0.016 | 0.016 | 0.314 | 0.314 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.response.sendToCallback | 31 | 0 | 0.052 | 4.000 | 4.309 | 4.309 | 22.965 | 22.965 | 0.000 | 0.000 |
| source.right-related-role-consistency/scalar.resolveLocations.sourceCall | 31 | 0 | 0.011 | 0.016 | 0.026 | 0.026 | 0.352 | 0.352 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.awaitOutcome | 1075 | 0 | 0.173 | 0.323 | 0.399 | 0.511 | 172.132 | 172.132 | 0.112 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToHandler | 1075 | 0 | 0.002 | 0.003 | 0.006 | 0.027 | 2.022 | 2.022 | 0.004 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.callbackToSettle | 1075 | 0 | 0.002 | 0.004 | 0.006 | 0.013 | 2.079 | 2.079 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.handlerToCall | 1075 | 0 | 0.005 | 0.009 | 0.014 | 0.057 | 5.716 | 5.716 | 0.010 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.outcomeToSend | 1075 | 0 | 0.001 | 0.002 | 0.003 | 0.013 | 1.542 | 1.542 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.delivery | 1075 | 0 | 0.082 | 2.713 | 6.875 | 19.698 | 646.245 | 615.035 | 32.599 | 19.854 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.post | 1075 | 0 | 0.007 | 0.011 | 0.021 | 0.064 | 7.920 | 7.913 | 0.017 | 0.064 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.request.sendToCallback | 1075 | 0 | 0.089 | 2.719 | 6.883 | 19.705 | 654.165 | 622.645 | 32.616 | 19.943 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.callbackBeforeReturn | 1075 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.delivery | 1075 | 0 | 0.026 | 0.054 | 0.098 | 4.412 | 43.419 | 43.387 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.post | 1075 | 0 | 0.010 | 0.013 | 0.017 | 0.030 | 10.852 | 10.852 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.response.sendToCallback | 1075 | 0 | 0.037 | 0.064 | 0.120 | 4.421 | 54.271 | 54.227 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataProperties.sourceCall | 1075 | 0 | 0.022 | 0.040 | 0.058 | 0.712 | 26.818 | 26.818 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.awaitOutcome | 116 | 0 | 0.051 | 4.285 | 6.156 | 6.259 | 53.554 | 53.554 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToHandler | 116 | 0 | 0.001 | 0.003 | 0.006 | 0.007 | 0.183 | 0.183 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.callbackToSettle | 116 | 0 | 0.002 | 0.004 | 0.004 | 0.010 | 0.219 | 0.219 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.handlerToCall | 116 | 0 | 0.003 | 0.006 | 0.010 | 0.021 | 0.438 | 0.438 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.outcomeToSend | 116 | 0 | 0.001 | 0.002 | 0.004 | 0.005 | 0.143 | 0.143 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.delivery | 116 | 0 | 0.225 | 2.595 | 5.201 | 5.430 | 76.566 | 76.566 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.post | 116 | 0 | 0.006 | 0.010 | 0.016 | 0.018 | 0.777 | 0.777 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.request.sendToCallback | 116 | 0 | 0.234 | 2.600 | 5.208 | 5.436 | 77.342 | 77.342 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.callbackBeforeReturn | 116 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.delivery | 116 | 0 | 0.035 | 0.064 | 0.070 | 0.084 | 4.122 | 4.122 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.post | 116 | 0 | 0.017 | 0.044 | 0.060 | 0.076 | 2.419 | 2.419 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.response.sendToCallback | 116 | 0 | 0.055 | 0.098 | 0.116 | 0.118 | 6.541 | 6.541 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readMetadataRelations.sourceCall | 116 | 0 | 0.020 | 0.031 | 0.045 | 0.061 | 2.461 | 2.461 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.awaitOutcome | 602 | 0 | 1.080 | 1.692 | 1.993 | 2.775 | 632.908 | 632.908 | 4.381 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToHandler | 602 | 0 | 0.002 | 0.005 | 0.007 | 0.019 | 1.494 | 1.494 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.callbackToSettle | 602 | 0 | 0.003 | 0.006 | 0.007 | 0.017 | 2.019 | 2.019 | 0.006 | 0.006 |
| source.right-subordinate-register-update/scalar.readRoleRights.handlerToCall | 602 | 0 | 0.006 | 0.012 | 0.023 | 0.269 | 4.256 | 4.256 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.outcomeToSend | 602 | 0 | 0.002 | 0.004 | 0.006 | 0.031 | 1.206 | 1.206 | 0.021 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.delivery | 602 | 0 | 0.254 | 3.577 | 8.424 | 17.517 | 539.051 | 516.567 | 27.222 | 6.789 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.post | 602 | 0 | 0.009 | 0.016 | 0.025 | 0.381 | 6.419 | 6.419 | 0.000 | 0.022 |
| source.right-subordinate-register-update/scalar.readRoleRights.request.sendToCallback | 602 | 0 | 0.269 | 3.585 | 8.432 | 17.527 | 545.469 | 522.885 | 27.230 | 6.797 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.callbackBeforeReturn | 602 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.delivery | 602 | 0 | 0.329 | 0.588 | 1.687 | 8.963 | 241.458 | 241.330 | 0.911 | 0.752 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.post | 602 | 0 | 0.251 | 0.466 | 0.589 | 0.944 | 168.640 | 168.640 | 2.693 | 0.000 |
| source.right-subordinate-register-update/scalar.readRoleRights.response.sendToCallback | 602 | 0 | 0.584 | 1.049 | 2.090 | 9.221 | 410.098 | 409.554 | 1.350 | 0.752 |
| source.right-subordinate-register-update/scalar.readRoleRights.sourceCall | 602 | 0 | 0.003 | 0.006 | 0.008 | 0.021 | 2.022 | 2.022 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.awaitOutcome | 1895 | 0 | 0.074 | 0.821 | 4.091 | 6.434 | 381.512 | 381.512 | 0.598 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.callbackToHandler | 1895 | 0 | 0.002 | 0.004 | 0.006 | 0.022 | 3.704 | 3.704 | 0.012 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.callbackToSettle | 1895 | 0 | 0.002 | 0.004 | 0.006 | 0.021 | 4.306 | 4.306 | 0.004 | 0.021 |
| source.virtual-table-filters/scalar.readQueryType.handlerToCall | 1895 | 0 | 0.005 | 0.008 | 0.012 | 0.057 | 9.884 | 9.884 | 0.010 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.outcomeToSend | 1895 | 0 | 0.001 | 0.003 | 0.004 | 0.020 | 2.812 | 2.812 | 0.006 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.request.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.request.delivery | 1895 | 0 | 0.164 | 2.939 | 6.193 | 15.692 | 1213.467 | 1185.540 | 37.284 | 31.924 |
| source.virtual-table-filters/scalar.readQueryType.request.post | 1895 | 0 | 0.007 | 0.012 | 0.020 | 0.181 | 15.139 | 15.139 | 0.070 | 0.068 |
| source.virtual-table-filters/scalar.readQueryType.request.sendToCallback | 1895 | 0 | 0.171 | 2.947 | 6.204 | 15.704 | 1228.606 | 1200.365 | 37.306 | 31.956 |
| source.virtual-table-filters/scalar.readQueryType.response.callbackBeforeReturn | 1895 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.delivery | 1895 | 0 | 0.047 | 0.085 | 0.153 | 4.031 | 97.380 | 97.372 | 0.078 | 0.070 |
| source.virtual-table-filters/scalar.readQueryType.response.post | 1895 | 0 | 0.014 | 0.049 | 0.069 | 0.394 | 34.307 | 34.307 | 0.067 | 0.000 |
| source.virtual-table-filters/scalar.readQueryType.response.sendToCallback | 1895 | 0 | 0.060 | 0.135 | 0.208 | 4.039 | 131.687 | 131.663 | 0.156 | 0.070 |
| source.virtual-table-filters/scalar.readQueryType.sourceCall | 1895 | 0 | 0.032 | 0.128 | 0.171 | 0.321 | 81.745 | 81.745 | 0.000 | 0.000 |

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

Период таймера — 40 мс. Отмечено callback — 1164, пропущено сроков — 59, конец шкалы без callback — 558.807 мс. Окна дают ориентир по шкале; очередь конкретного сообщения по ним не измеряется.

Событий GC Host, пересекающих проход — 523, начавшихся в проходе — 523. Полуширина интервала привязки часов — 0.014 мс. Типы GC приведены как коды Node.js.

| Тип GC | События |
|---|---|
| 1 | 523 |

### Поздние цепочки

Задания выбраны по самым поздним наблюдаемым выпускам. Этапы внутри каждой цепочки идут по одной шкале. Последний запрос сопоставлен по заданию; его вклад в ожидание правила не доказан. Зависимость следующего допуска отмечена только при наблюдаемой разблокировке головы очереди. От барьера ветки BSL до возврата scanProject остаются другие ветки и финальная обработка.

Операция -17281. Последний сопоставленный запрос — read-attributes-by-reference/scalar.readMetadataMembers. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.014 |
| batchSend | batchCallback | 0.144 |
| batchCallback | incoming | 0.015 |
| incoming | admit | 30299.713 |
| admit | prepareStart | 0.043 |
| prepareStart | preparedOnHost | 0.177 |
| preparedOnHost | ready | 0.026 |
| ready | assigned | 22.445 |
| assigned | execute | 0.063 |
| execute | requestSent | 266.175 |
| requestSent | requestSettled | 0.227 |
| requestSettled | resultCallback | 4.131 |
| resultCallback | restored | 0.025 |
| restored | acceptStart | 6.062 |
| acceptStart | acceptEnd | 3.883 |
| acceptEnd | release | 0.094 |
| release | drainAccepted | 2.064 |
| drainAccepted | producerDrained | 0.043 |

Общие границы от начала прохода · маршруты завершены к 49173.823 мс, scanProject вернулся к 49518.773 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17298. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.014 |
| batchSend | batchCallback | 0.129 |
| batchCallback | incoming | 0.019 |
| incoming | admit | 30403.679 |
| admit | prepareStart | 1.392 |
| prepareStart | preparedOnHost | 0.187 |
| preparedOnHost | ready | 0.025 |
| ready | assigned | 73.376 |
| assigned | execute | 0.094 |
| execute | requestSent | 76.153 |
| requestSent | requestSettled | 0.260 |
| requestSettled | resultCallback | 0.939 |
| resultCallback | restored | 0.019 |
| restored | acceptStart | 0.865 |
| acceptStart | acceptEnd | 0.818 |
| acceptEnd | release | 0.035 |
| release | drainAccepted | 34.827 |
| drainAccepted | producerDrained | 0.043 |

Общие границы от начала прохода · маршруты завершены к 49173.823 мс, scanProject вернулся к 49518.773 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17301. Последний сопоставленный запрос — virtual-table-filters/scalar.readQueryType. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.014 |
| batchSend | batchCallback | 0.129 |
| batchCallback | incoming | 0.022 |
| incoming | admit | 30462.916 |
| admit | prepareStart | 3.651 |
| prepareStart | preparedOnHost | 0.220 |
| preparedOnHost | ready | 0.035 |
| ready | assigned | 52.635 |
| assigned | execute | 0.078 |
| execute | requestSent | 19.974 |
| requestSent | requestSettled | 0.406 |
| requestSettled | resultCallback | 0.864 |
| resultCallback | restored | 0.020 |
| restored | acceptStart | 1.783 |
| acceptStart | acceptEnd | 4.567 |
| acceptEnd | release | 0.145 |
| release | drainAccepted | 45.371 |
| drainAccepted | producerDrained | 0.043 |

Общие границы от начала прохода · маршруты завершены к 49173.823 мс, scanProject вернулся к 49518.773 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17302. Последний сопоставленный запрос — read-attributes-by-reference/scalar.readMetadataMembers. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.014 |
| batchSend | batchCallback | 0.129 |
| batchCallback | incoming | 0.023 |
| incoming | admit | 30463.491 |
| admit | prepareStart | 3.320 |
| prepareStart | preparedOnHost | 0.165 |
| preparedOnHost | ready | 0.020 |
| ready | assigned | 54.292 |
| assigned | execute | 0.078 |
| execute | requestSent | 7.168 |
| requestSent | requestSettled | 0.966 |
| requestSettled | resultCallback | 0.400 |
| resultCallback | restored | 0.015 |
| restored | acceptStart | 0.153 |
| acceptStart | acceptEnd | 0.630 |
| acceptEnd | release | 0.064 |
| release | drainAccepted | 61.900 |
| drainAccepted | producerDrained | 0.043 |

Общие границы от начала прохода · маршруты завершены к 49173.823 мс, scanProject вернулся к 49518.773 мс. Общий хвост к длительностям этого задания не отнесён.

Операция -17300. Последний сопоставленный запрос — read-attributes-by-reference/scalar.readMetadataMembers. Следующий разблокированный допуск — не доказано. Связь с барьером — исчерпан тот же BSL-обход.

| От наблюдаемой границы | До | мс |
|---|---|---|
| discovered | batchSend | 0.014 |
| batchSend | batchCallback | 0.129 |
| batchCallback | incoming | 0.021 |
| incoming | admit | 30407.439 |
| admit | prepareStart | 0.474 |
| prepareStart | preparedOnHost | 0.176 |
| preparedOnHost | ready | 0.025 |
| ready | assigned | 71.928 |
| assigned | execute | 0.100 |
| execute | requestSent | 39.450 |
| requestSent | requestSettled | 0.788 |
| requestSettled | resultCallback | 3.027 |
| resultCallback | restored | 0.014 |
| restored | acceptStart | 0.400 |
| acceptStart | acceptEnd | 0.639 |
| acceptEnd | release | 0.035 |
| release | drainAccepted | 68.173 |
| drainAccepted | producerDrained | 0.043 |

Общие границы от начала прохода · маршруты завершены к 49173.823 мс, scanProject вернулся к 49518.773 мс. Общий хвост к длительностям этого задания не отнесён.

Следующий участок для анализа — operation.readyToAssignment с p99 191.725 мс среди наблюдаемых границ доставки, приёма и назначения. Одна трасса и пересечения не устанавливают причину или ожидаемую экономию.

## Общая шкала

Отметки от начала scanProject в мс. tail — длительность от последнего результата до конца.

| Отметка | мс |
|---|---|
| assignment | 437.613 |
| batch | 433.679 |
| inventory | 18379.349 |
| lastResult | 48939.703 |
| tail | 579.070 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 3566.804 | 254.633 | 2979.603 | 0.000 |
| 1 | 602.880 | 377.708 | 569.499 | 0.000 |
| 2 | 456.761 | 331.615 | 411.453 | 0.000 |
| 3 | 538.764 | 318.617 | 442.879 | 0.000 |
| 4 | 44353.563 | 8187.686 | 13902.051 | 4464.104 |

Сумма интервалов — 49518.773 мс. Есть свободный запущенный Worker с готовой работой — 58.855 мс, без неё — 5106.354 мс. У всех открыты запросы к Host — 4464.104 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 9470.259 мс, шаги перечисления — 18305.484 мс, их пересечение — 3634.905 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 358.448 | 0.164 | 4.603 | 356.237 | 73.934 | 54.185 |
| bsl.read | 8651 | 880.309 | 0.159 | 2.390 | 873.535 | 184.264 | 227.116 |
| enumerate.bsl.next | 542 | 18299.934 | 101.955 | 1562.416 | 18299.934 | 3634.905 | 18299.934 |
| enumerate.metadata | 1 | 2360.594 | 2360.594 | 2360.594 | 2360.594 | 0.000 | 2360.594 |
| external.metadata | 714 | 19184.394 | 63.986 | 132.090 | 6735.132 | 6735.132 | 3365.683 |
| external.query | 98 | 3786.416 | 72.083 | 210.363 | 3221.007 | 3221.007 | 674.918 |
| members.common | 16287 | 380.227 | 0.030 | 1.006 | 331.386 | 59.901 | 71.225 |
| members.fieldsAndConflicts | 17045 | 517.630 | 0.078 | 0.713 | 517.630 | 95.092 | 106.801 |
| members.projectMembers | 17045 | 4792.034 | 0.166 | 212.832 | 4071.386 | 3313.980 | 875.902 |
| members.readGroup | 17045 | 325.138 | 0.026 | 2.121 | 207.433 | 38.147 | 51.804 |
| metadata.java.request | 812 | 18593.248 | 61.242 | 209.196 | 7773.680 | 7773.680 | 3150.094 |
| prepare | 12276 | 15908.067 | 0.180 | 132.335 | 3703.004 | 3158.568 | 3391.743 |
| query.cached | 10932 | 253.081 | 0.040 | 0.276 | 237.551 | 41.608 | 31.006 |
| query.composeQueryTables | 3535 | 1109.923 | 0.404 | 68.656 | 1049.254 | 406.008 | 189.370 |
| query.fieldType | 16703 | 1887.214 | 0.253 | 31.038 | 1887.214 | 246.934 | 162.411 |
| query.readLayer | 11030 | 4797.052 | 0.152 | 211.975 | 4062.718 | 3320.048 | 783.942 |
| query.resolveTypes | 651 | 110.475 | 0.318 | 0.859 | 110.475 | 23.628 | 4.490 |
| queue.ready | 12276 | 310265.773 | 98.533 | 2019.970 | 43895.998 | 7909.992 | 13479.437 |
| queue.run | 10241 | 168230.005 | 86.534 | 299.908 | 26590.772 | 7402.988 | 13470.196 |
| request.host | 55266 | 29520.590 | 0.900 | 1981.294 | 20480.124 | 7269.628 | 5620.018 |
| request.open | 55266 | 76426.504 | 3.968 | 1983.515 | 36693.539 | 8921.145 | 12438.505 |
| request.toHost | 55266 | 38210.384 | 2.863 | 56.562 | 22495.917 | 4484.157 | 7019.259 |
| request.toWorker | 55266 | 8695.531 | 0.561 | 21.456 | 8302.549 | 1099.950 | 3644.218 |
| rights.cached | 935 | 17.546 | 0.028 | 0.058 | 17.546 | 2.779 | 8.165 |
| rights.compose | 2 | 12.934 | 12.692 | 12.692 | 12.934 | 0.000 | 12.692 |
| rights.extensionObjects | 1 | 0.152 | 0.152 | 0.152 | 0.152 | 0.000 | 0.000 |
| rights.filter | 935 | 52.346 | 0.100 | 7.307 | 52.346 | 4.547 | 21.035 |
| rights.read | 935 | 181.204 | 0.253 | 13.504 | 181.204 | 22.705 | 88.309 |
| rule.alignment | 8651 | 12047.121 | 6.028 | 220.351 | 10555.501 | 2148.140 | 1752.939 |
| rule.block-blank-lines | 8651 | 964.438 | 0.400 | 12.200 | 955.112 | 208.321 | 182.047 |
| rule.bsp-predefined-values | 8651 | 5531.539 | 1.478 | 52.274 | 5029.727 | 3105.902 | 637.313 |
| rule.bsp-user-messages | 8651 | 3870.693 | 1.408 | 50.455 | 3641.670 | 1600.927 | 477.607 |
| rule.common-module-type | 1627 | 2357.624 | 3.516 | 7.693 | 1777.404 | 1492.421 | 1775.364 |
| rule.db-object-anyref-type | 1227 | 155.530 | 0.370 | 2.251 | 144.542 | 4.113 | 144.353 |
| rule.db-object-ref-non-ref-type | 1227 | 118.576 | 0.322 | 2.411 | 110.323 | 3.147 | 110.220 |
| rule.method-description | 8651 | 2886.161 | 1.441 | 55.404 | 2778.562 | 564.374 | 390.793 |
| rule.query-ambiguous-field | 8651 | 45420.240 | 16.711 | 2006.989 | 27593.070 | 4443.890 | 6088.852 |
| rule.query-composite-reference-field-coverage | 8651 | 11968.365 | 3.787 | 350.097 | 10189.837 | 1502.560 | 1075.439 |
| rule.read-attributes-by-reference | 8651 | 44104.286 | 23.621 | 1983.662 | 27725.961 | 6278.371 | 8073.832 |
| rule.right-delete | 771 | 3486.397 | 9.676 | 31.145 | 3128.007 | 543.975 | 1160.143 |
| rule.right-interactive-delete | 771 | 2769.052 | 7.019 | 22.257 | 2446.269 | 415.051 | 908.168 |
| rule.right-predefined-data-deletion | 771 | 2794.853 | 6.574 | 12.840 | 2503.639 | 383.957 | 928.214 |
| rule.right-related-role-consistency | 271 | 21247.791 | 143.141 | 158.090 | 7649.380 | 327.269 | 6746.804 |
| rule.right-subordinate-register-update | 771 | 3889.935 | 9.233 | 664.175 | 3320.517 | 584.610 | 1045.286 |
| rule.temp-table-index | 8651 | 3707.074 | 1.743 | 73.594 | 3508.428 | 535.057 | 424.743 |
| rule.virtual-table-filters | 8651 | 8496.837 | 3.111 | 176.325 | 7508.296 | 1160.179 | 834.666 |
| source.listMetadata | 271 | 14.902 | 0.063 | 3.464 | 14.902 | 0.247 | 13.778 |
| source.readCommonModuleFlags | 358 | 4315.825 | 23.664 | 45.066 | 3751.372 | 3647.539 | 296.294 |
| source.readConfiguration | 1627 | 5.681 | 0.005 | 0.162 | 5.681 | 5.062 | 5.681 |
| source.readKnownBatch | 7161 | 8572.467 | 0.713 | 1978.859 | 4609.267 | 615.352 | 2410.893 |
| source.readMetadataMembers | 17045 | 7674.344 | 0.382 | 213.153 | 6418.159 | 3575.010 | 1405.634 |
| source.readMetadataOwner | 2744 | 2398.339 | 0.202 | 1981.028 | 2398.339 | 73.235 | 2100.599 |
| source.readMetadataProperties | 1075 | 197.457 | 0.354 | 0.820 | 197.457 | 40.656 | 49.493 |
| source.readMetadataRelations | 116 | 55.875 | 4.308 | 6.286 | 55.875 | 5.126 | 27.050 |
| source.readQueryTable | 12120 | 18115.391 | 0.730 | 1976.657 | 5649.282 | 634.231 | 2467.962 |
| source.readQueryType | 16703 | 2118.932 | 0.270 | 31.055 | 2118.932 | 278.586 | 177.725 |
| source.readRoleRights | 3247 | 2925.665 | 1.472 | 15.001 | 2925.665 | 540.322 | 1033.463 |
| source.resolveLocations | 69 | 1.028 | 0.025 | 0.035 | 1.028 | 0.095 | 0.774 |
| source.resolveMetadataType | 1112 | 102.395 | 0.149 | 0.678 | 102.395 | 23.279 | 27.198 |
| store.apply | 18891 | 205.641 | 0.020 | 1.942 | 205.641 | 44.365 | 104.912 |
| store.assessInputs | 18891 | 3647.326 | 0.329 | 7.652 | 3647.326 | 755.291 | 1966.450 |
| store.commitMetadata | 10240 | 3091.227 | 0.457 | 12.763 | 3091.227 | 675.563 | 2522.108 |
| store.commitTarget | 8651 | 4000.781 | 1.057 | 12.342 | 4000.781 | 776.404 | 950.909 |
| store.publish | 18891 | 8.443 | 0.001 | 0.041 | 8.443 | 1.767 | 4.185 |
| store.reconcileFull | 2 | 107.985 | 58.859 | 58.859 | 107.985 | 0.000 | 0.000 |
| worker.assigned | 12276 | 180546.947 | 62.130 | 2018.779 | 45951.968 | 9215.627 | 15325.881 |
| worker.delivery | 12276 | 1302.516 | 0.151 | 4.374 | 1282.872 | 310.407 | 614.588 |
| worker.dispatch | 12276 | 11.981 | 0.002 | 0.023 | 11.981 | 3.431 | 4.968 |
| worker.execute | 12276 | 177701.508 | 61.322 | 2018.539 | 45840.498 | 9177.739 | 15214.886 |
| worker.restore | 12276 | 209.821 | 0.041 | 1.288 | 209.821 | 49.395 | 66.725 |
| worker.result | 12276 | 25687.039 | 5.094 | 430.688 | 12209.328 | 2817.893 | 5995.493 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/host | 265 | 3111.146 | 21.630 | 45.077 | 2819.735 | 2741.696 | 227.672 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 3427.043 | 25.175 | 47.621 | 3085.253 | 2776.174 | 254.971 |
| bsp-predefined-values/readCommonModuleFlags/toHost | 265 | 299.015 | 4.877 | 15.406 | 294.111 | 75.138 | 26.278 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 16.882 | 0.091 | 0.651 | 16.882 | 3.683 | 1.526 |
| bsp-user-messages/readCommonModuleFlags/host | 93 | 1208.156 | 25.213 | 34.151 | 1146.564 | 1118.159 | 68.940 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 1367.737 | 30.619 | 43.962 | 1295.656 | 1144.592 | 69.634 |
| bsp-user-messages/readCommonModuleFlags/toHost | 93 | 153.207 | 6.731 | 27.311 | 152.830 | 34.760 | 0.332 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 6.374 | 0.098 | 0.794 | 6.374 | 1.624 | 0.362 |
| common-module-type/readConfiguration/host | 1627 | 14.367 | 0.012 | 0.168 | 14.367 | 12.702 | 14.367 |
| common-module-type/readConfiguration/open | 1627 | 2285.859 | 3.471 | 7.639 | 1730.359 | 1450.211 | 1728.449 |
| common-module-type/readConfiguration/toHost | 1627 | 2207.849 | 3.403 | 7.572 | 1680.600 | 1408.838 | 1678.728 |
| common-module-type/readConfiguration/toWorker | 1627 | 63.643 | 0.058 | 3.748 | 63.290 | 51.612 | 63.252 |
| query-ambiguous-field/readKnownBatch.readQueryTable/host | 6304 | 8242.165 | 0.728 | 1978.874 | 4288.311 | 449.522 | 2386.612 |
| query-ambiguous-field/readKnownBatch.readQueryTable/open | 6304 | 14049.198 | 4.080 | 1983.043 | 9211.351 | 1287.543 | 3689.835 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toHost | 6304 | 5058.355 | 3.444 | 46.783 | 4536.852 | 754.024 | 1275.399 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toWorker | 6304 | 748.678 | 0.206 | 10.775 | 746.055 | 132.510 | 112.026 |
| query-ambiguous-field/readQueryTable/host | 4767 | 1474.568 | 0.559 | 3.105 | 1474.568 | 206.756 | 98.547 |
| query-ambiguous-field/readQueryTable/open | 4767 | 4815.926 | 2.850 | 17.895 | 4283.129 | 546.659 | 468.953 |
| query-ambiguous-field/readQueryTable/toHost | 4767 | 2776.035 | 2.330 | 17.658 | 2572.300 | 288.197 | 342.800 |
| query-ambiguous-field/readQueryTable/toWorker | 4767 | 565.323 | 0.203 | 9.001 | 563.833 | 84.938 | 32.108 |
| query-ambiguous-field/readQueryType/host | 4579 | 774.330 | 0.350 | 7.912 | 774.330 | 109.240 | 61.402 |
| query-ambiguous-field/readQueryType/open | 4579 | 3685.364 | 2.921 | 18.391 | 3343.485 | 456.620 | 396.600 |
| query-ambiguous-field/readQueryType/toHost | 4579 | 2573.612 | 2.481 | 18.039 | 2341.862 | 307.856 | 320.052 |
| query-ambiguous-field/readQueryType/toWorker | 4579 | 337.422 | 0.091 | 6.896 | 324.713 | 45.288 | 19.831 |
| query-composite-reference-field-coverage/readQueryTable/host | 8 | 3.513 | 0.873 | 0.873 | 3.513 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 17.359 | 6.557 | 6.557 | 17.359 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryTable/toHost | 8 | 12.556 | 6.003 | 6.003 | 12.556 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 1.290 | 0.330 | 0.330 | 1.290 | 0.000 | 0.000 |
| query-composite-reference-field-coverage/readQueryType/host | 10229 | 993.623 | 0.204 | 31.071 | 993.623 | 129.251 | 94.120 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 6006.190 | 2.141 | 55.590 | 5489.909 | 635.475 | 571.232 |
| query-composite-reference-field-coverage/readQueryType/toHost | 10229 | 4417.764 | 1.858 | 55.468 | 4114.896 | 435.703 | 454.141 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10229 | 594.802 | 0.075 | 10.798 | 590.887 | 78.911 | 29.999 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/host | 857 | 392.660 | 0.618 | 36.061 | 390.415 | 185.280 | 35.879 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/open | 857 | 922.941 | 3.183 | 36.582 | 895.661 | 250.629 | 175.832 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toHost | 857 | 465.166 | 2.179 | 16.947 | 452.416 | 60.311 | 130.569 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toWorker | 857 | 65.115 | 0.127 | 2.598 | 65.115 | 7.083 | 11.698 |
| read-attributes-by-reference/readMetadataMembers/host | 16008 | 7053.035 | 0.367 | 213.162 | 6201.273 | 3463.735 | 1402.576 |
| read-attributes-by-reference/readMetadataMembers/open | 16008 | 17244.426 | 2.995 | 213.332 | 13150.756 | 4839.249 | 4171.687 |
| read-attributes-by-reference/readMetadataMembers/toHost | 16008 | 9231.615 | 2.433 | 54.754 | 7682.936 | 1889.974 | 3231.494 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 16008 | 959.777 | 0.080 | 7.123 | 954.202 | 169.824 | 203.292 |
| read-attributes-by-reference/readMetadataOwner/host | 2744 | 2415.818 | 0.209 | 1981.294 | 2415.818 | 76.124 | 2106.329 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 6416.112 | 4.626 | 1983.515 | 5492.982 | 548.058 | 3349.782 |
| read-attributes-by-reference/readMetadataOwner/toHost | 2744 | 3818.393 | 4.351 | 56.562 | 3044.789 | 453.009 | 1230.260 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 181.901 | 0.068 | 8.709 | 181.251 | 33.012 | 59.583 |
| read-attributes-by-reference/resolveMetadataType/host | 1112 | 113.234 | 0.163 | 0.691 | 113.234 | 25.722 | 29.897 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 1282.504 | 3.998 | 33.712 | 1244.550 | 275.052 | 474.505 |
| read-attributes-by-reference/resolveMetadataType/toHost | 1112 | 1037.753 | 3.601 | 33.561 | 1008.194 | 226.405 | 426.081 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 131.517 | 0.078 | 8.814 | 131.476 | 23.410 | 20.655 |
| right-delete/readRoleRights/host | 769 | 965.009 | 1.721 | 15.014 | 965.009 | 170.117 | 363.056 |
| right-delete/readRoleRights/open | 769 | 2838.579 | 8.601 | 29.288 | 2592.150 | 448.467 | 941.593 |
| right-delete/readRoleRights/toHost | 769 | 1343.147 | 6.527 | 23.247 | 1251.613 | 195.499 | 444.095 |
| right-delete/readRoleRights/toWorker | 769 | 530.423 | 1.046 | 5.063 | 529.755 | 95.495 | 193.304 |
| right-delete/resolveLocations/host | 37 | 0.797 | 0.038 | 0.049 | 0.797 | 0.085 | 0.594 |
| right-delete/resolveLocations/open | 37 | 59.248 | 8.001 | 12.142 | 58.893 | 1.015 | 45.890 |
| right-delete/resolveLocations/toHost | 37 | 55.724 | 7.936 | 12.056 | 55.455 | 0.821 | 42.966 |
| right-delete/resolveLocations/toWorker | 37 | 2.728 | 0.355 | 1.021 | 2.727 | 0.109 | 2.417 |
| right-interactive-delete/readRoleRights/host | 771 | 663.543 | 1.306 | 2.749 | 663.543 | 124.762 | 250.695 |
| right-interactive-delete/readRoleRights/open | 771 | 2173.743 | 6.244 | 21.446 | 1958.119 | 330.037 | 725.842 |
| right-interactive-delete/readRoleRights/toHost | 771 | 985.487 | 4.674 | 18.763 | 911.308 | 124.416 | 327.802 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 524.713 | 1.076 | 5.428 | 524.562 | 97.153 | 190.119 |
| right-interactive-delete/resolveLocations/host | 1 | 0.037 | 0.037 | 0.037 | 0.037 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/open | 1 | 0.173 | 0.173 | 0.173 | 0.173 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/toHost | 1 | 0.080 | 0.080 | 0.080 | 0.080 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.056 | 0.056 | 0.056 | 0.056 | 0.000 | 0.000 |
| right-predefined-data-deletion/readRoleRights/host | 771 | 634.349 | 1.325 | 2.370 | 634.349 | 106.228 | 239.380 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 1651.101 | 4.873 | 11.433 | 1550.834 | 227.553 | 577.977 |
| right-predefined-data-deletion/readRoleRights/toHost | 771 | 655.380 | 3.547 | 10.063 | 625.490 | 68.266 | 230.495 |
| right-predefined-data-deletion/readRoleRights/toWorker | 771 | 361.373 | 0.736 | 4.249 | 360.788 | 58.464 | 132.302 |
| right-related-role-consistency/listMetadata/host | 271 | 17.607 | 0.080 | 3.478 | 17.607 | 0.313 | 16.250 |
| right-related-role-consistency/listMetadata/open | 271 | 648.546 | 5.866 | 16.828 | 608.889 | 12.523 | 537.458 |
| right-related-role-consistency/listMetadata/toHost | 271 | 216.342 | 4.202 | 14.527 | 197.926 | 1.570 | 171.272 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 414.597 | 2.442 | 5.738 | 407.076 | 10.640 | 362.203 |
| right-related-role-consistency/readRoleRights/host | 334 | 59.845 | 0.444 | 0.607 | 59.845 | 2.170 | 54.221 |
| right-related-role-consistency/readRoleRights/open | 334 | 2967.459 | 19.679 | 25.561 | 2625.332 | 101.195 | 2367.971 |
| right-related-role-consistency/readRoleRights/toHost | 334 | 350.801 | 7.453 | 15.053 | 338.419 | 2.242 | 317.980 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 2556.812 | 16.799 | 21.456 | 2463.360 | 98.557 | 2222.752 |
| right-related-role-consistency/resolveLocations/host | 31 | 0.926 | 0.044 | 0.050 | 0.926 | 0.077 | 0.738 |
| right-related-role-consistency/resolveLocations/open | 31 | 61.693 | 6.248 | 10.281 | 61.693 | 5.049 | 50.081 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 37.615 | 6.190 | 6.249 | 37.615 | 4.146 | 30.881 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 23.152 | 4.006 | 4.316 | 23.152 | 0.826 | 18.462 |
| right-subordinate-register-update/readMetadataProperties/host | 1075 | 206.896 | 0.369 | 0.830 | 206.896 | 42.848 | 51.718 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 919.357 | 3.237 | 20.023 | 873.394 | 133.388 | 245.254 |
| right-subordinate-register-update/readMetadataProperties/toHost | 1075 | 656.588 | 2.721 | 19.707 | 624.973 | 80.195 | 189.086 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 55.873 | 0.067 | 4.425 | 55.826 | 12.082 | 14.721 |
| right-subordinate-register-update/readMetadataRelations/host | 116 | 56.661 | 4.320 | 6.299 | 56.661 | 5.211 | 27.158 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 140.915 | 5.193 | 6.608 | 140.915 | 11.907 | 30.591 |
| right-subordinate-register-update/readMetadataRelations/toHost | 116 | 77.555 | 2.602 | 5.438 | 77.555 | 5.992 | 2.881 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 6.700 | 0.100 | 0.120 | 6.700 | 0.704 | 0.553 |
| right-subordinate-register-update/readRoleRights/host | 602 | 640.966 | 1.713 | 2.789 | 640.966 | 143.827 | 141.299 |
| right-subordinate-register-update/readRoleRights/open | 602 | 1599.740 | 5.459 | 19.267 | 1489.342 | 299.518 | 359.494 |
| right-subordinate-register-update/readRoleRights/toHost | 602 | 547.243 | 3.587 | 17.529 | 524.626 | 71.433 | 151.545 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 411.531 | 1.054 | 9.224 | 410.979 | 97.591 | 80.701 |
| virtual-table-filters/readQueryType/host | 1895 | 477.339 | 0.971 | 6.500 | 477.339 | 58.875 | 31.509 |
| virtual-table-filters/readQueryType/open | 1895 | 1845.288 | 3.919 | 16.051 | 1779.784 | 214.991 | 191.100 |
| virtual-table-filters/readQueryType/toHost | 1895 | 1233.102 | 2.949 | 15.709 | 1204.769 | 143.365 | 152.052 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 134.847 | 0.137 | 4.042 | 134.818 | 16.724 | 9.772 |

## Пакетные чтения

Логические позиции включают попадания в кэш и повторы. Промахи — позиции в отправленных пакетах. Ошибки и отмены считаются по позициям. Открытое ожидание суммируется по конвертам и может перекрываться с работой CPU.

| Вид | Логические | Попадания/повторы | Промахи | Worker → Host | Host → Worker | 1 | 2 | 3+ | Макс. | Ошибки | Отмены | Открыто, мс |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| readQueryTable | 63222 | 55877 | 7345 | 6304 | 6304 | 5599 | 522 | 183 | 26 | 0 | 0 | 14049.198 |
| readMetadataMembers | 2038 | 1001 | 1037 | 857 | 857 | 829 | 8 | 20 | 19 | 0 | 0 | 922.941 |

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
| bsl.backlog | 6208 |
| bsl.fast | 8651 |
| composition.build | 1 |
| composition.lookup | 44237 |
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

Задержка цикла Host p95 / максимум — 25.395 / 437.780 мс. Наблюдаемый пик heap Host / RSS процесса — 2303.180 / 3543.492 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Dispatcher · всего 8741, Code Style 117, датчики 20

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/dispatcher:dispatch@128 | 75 |
| workers/dispatcher:reply@66 | 11 |
| workers/dispatcher:<anonymous>@190 | 10 |
| core/kindQueues:take@28 | 9 |
| workers/dispatcher:<anonymous>@358 | 4 |
| workers/dispatcher:<anonymous>@102 | 2 |
| core/kindQueues:add@14 | 2 |
| workers/dispatcher:drained@93 | 2 |
| workers/dispatcher:<anonymous>@340 | 1 |
| workers/dispatcher:<anonymous>@142 | 1 |

### Host · всего 8722, Code Style 2972, датчики 71

| Функция и строка сборки | Сэмплы |
|---|---|
| core/metadata/roleRights:selectByName@854 | 312 |
| sources/freshness/inputGroups:add@15768 | 257 |
| core/metadata/roleRights:<anonymous>@868 | 102 |
| core/store/contracts:pairKey@16654 | 97 |
| sources/metadata/metadataInventory:candidateIdentity@35279 | 85 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@36764 | 65 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@35503 | 54 |
| sources/freshness/inputs:resolve@5062 | 47 |
| sources/metadata/composition/metadataComposition:prepare@35757 | 43 |
| core/metadata/metadataPropertyKeys:itemPath@36243 | 43 |
| core/store/results:ownIssues@20925 | 39 |
| core/settings:effectiveRule@4437 | 35 |
| sources/project/projectSource:excludedDirectory@3845 | 33 |
| core/store/results:sameShape@20886 | 32 |
| sources/project/projectSource:<anonymous>@3941 | 29 |
| execution/engine:checkTarget@16403 | 27 |
| core/store/resultCoverage:unitKey@20659 | 27 |
| sources/metadata/metadataObjectSource:<anonymous>@37673 | 27 |
| sources/freshness/inputGroups:reader@15782 | 26 |
| sources/metadata/metadataObjectSource:members@37652 | 25 |
| sources/metadata/metadataReads:runtimeSettings@34939 | 25 |
| core/store/results:<anonymous>@20904 | 24 |
| core/store/freshness:sequence@19463 | 23 |
| sources/metadata/composition/metadataComposition:lookup@35596 | 23 |
| sources/metadata/composition/metadataComposition:readGroup@35845 | 21 |

### Worker1 · всего 8817, Code Style 2718, датчики 17

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9688 | 318 |
| workers/workerTransport:get isCancellationRequested@11776 | 256 |
| ruleApi/metadataApi:remember@10106 | 217 |
| core/freezeSnapshot:freezeSnapshot@4113 | 191 |
| ruleApi/roleRightsResult:rightKey@9758 | 142 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 122 |
| analysis/bsl/tokenize:tokenize@4155 | 95 |
| analysis/bsl/tokenize:emit@4161 | 82 |
| ruleApi/roleRightsResult:effectiveRights@9713 | 80 |
| workers/workerTransport:post@11808 | 59 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7909 | 58 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8994 | 42 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6645 | 39 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8628 | 39 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7827 | 35 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5650 | 34 |
| ruleApi/roleRightsResult:candidateKey@9755 | 30 |
| ruleApi/roleRightsResult:effectiveRight@9723 | 27 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8444 | 23 |
| execution/normalizeIssues:normalizeIssues@10400 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7844 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8152 | 21 |
| execution/targetRunner:assertActive@10611 | 19 |
| analysis/sdbl/queryMetadata:remember@6565 | 18 |
| analysis/bsl/analyzeBsl:parseBodies@4300 | 17 |

### Worker2 · всего 8804, Code Style 2790, датчики 17

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9688 | 346 |
| workers/workerTransport:get isCancellationRequested@11776 | 296 |
| ruleApi/metadataApi:remember@10106 | 205 |
| core/freezeSnapshot:freezeSnapshot@4113 | 184 |
| ruleApi/roleRightsResult:rightKey@9758 | 159 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 144 |
| analysis/bsl/tokenize:tokenize@4155 | 114 |
| analysis/bsl/tokenize:emit@4161 | 88 |
| ruleApi/roleRightsResult:effectiveRights@9713 | 78 |
| workers/workerTransport:post@11808 | 65 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7909 | 52 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8628 | 41 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6645 | 37 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8994 | 37 |
| execution/normalizeIssues:normalizeIssues@10400 | 34 |
| ruleApi/roleRightsResult:candidateKey@9755 | 34 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5650 | 31 |
| ruleApi/roleRightsResult:effectiveRight@9723 | 29 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7827 | 23 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8444 | 23 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5543 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7844 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8152 | 20 |
| analysis/sdbl/values/queryFieldPath:coverage@6374 | 17 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8287 | 16 |

### Worker3 · всего 8814, Code Style 2736, датчики 19

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9688 | 326 |
| workers/workerTransport:get isCancellationRequested@11776 | 301 |
| core/freezeSnapshot:freezeSnapshot@4113 | 188 |
| ruleApi/metadataApi:remember@10106 | 180 |
| ruleApi/roleRightsResult:rightKey@9758 | 136 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 124 |
| analysis/bsl/tokenize:emit@4161 | 101 |
| analysis/bsl/tokenize:tokenize@4155 | 91 |
| ruleApi/roleRightsResult:effectiveRights@9713 | 69 |
| workers/workerTransport:post@11808 | 61 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7909 | 61 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8628 | 54 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8994 | 47 |
| ruleApi/roleRightsResult:candidateKey@9755 | 39 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6645 | 36 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5650 | 32 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7827 | 28 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7844 | 27 |
| analysis/sdbl/queryMetadata:remember@6565 | 25 |
| execution/normalizeIssues:normalizeIssues@10400 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8444 | 22 |
| ruleApi/roleRightsResult:effectiveRight@9723 | 21 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8287 | 20 |
| analysis/sdbl/syntax/extractQueryLiterals:sourcePosition@5586 | 19 |
| analysis/sdbl/values/queryFieldPath:include@6440 | 17 |

### Worker4 · всего 8807, Code Style 2782, датчики 19

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9688 | 345 |
| workers/workerTransport:get isCancellationRequested@11776 | 287 |
| core/freezeSnapshot:freezeSnapshot@4113 | 215 |
| ruleApi/metadataApi:remember@10106 | 210 |
| ruleApi/roleRightsResult:rightKey@9758 | 136 |
| analysis/bsl/tokenize:tokenize@4155 | 116 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 116 |
| analysis/bsl/tokenize:emit@4161 | 85 |
| workers/workerTransport:post@11808 | 57 |
| ruleApi/roleRightsResult:effectiveRights@9713 | 57 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7909 | 46 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8628 | 43 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8994 | 40 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7827 | 39 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5650 | 35 |
| ruleApi/roleRightsResult:effectiveRight@9723 | 35 |
| ruleApi/roleRightsResult:candidateKey@9755 | 33 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6645 | 32 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5543 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8444 | 23 |
| execution/normalizeIssues:normalizeIssues@10400 | 23 |
| cache/internal:getOrCreate@4459 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7844 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8152 | 19 |
| analysis/sdbl/values/queryFieldPath:include@6440 | 17 |
