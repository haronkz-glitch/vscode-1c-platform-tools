# Горячий профиль УТ · detailed

Полный анализ — **54.256 с**. События commit с непустыми issueBuckets не было.
54,756 с в #74 — ориентир. По этим двум запускам нельзя измерить накладные расходы датчиков.

Полный прогрев в том же процессе исключён из измерения. Сверка SHA-256 пар и замечаний с прогревом — совпадение.

## Где проверить возможность ускорения

- **request.toHost** — 56487 вызовов, объединение 18.987 с. Пересечение с внешними вызовами 2.063 с, с перечислением 5.606 с. Проверить задержку обработчика и размер передаваемых ответов.
- **enumerate.bsl.next** — 542 вызовов, объединение 15.024 с. Пересечение с внешними вызовами 2.393 с. Проверить влияние заполнения очереди на доступность следующих порций.
- **worker.result** — 12276 вызовов, объединение 9.359 с. Пересечение с внешними вызовами 1.714 с, с перечислением 2.989 с. Проверить размер результата и стоимость его восстановления.

Ранжирование по времени с хотя бы одним открытым вызовом в каждой группе. Это не CPU и не потенциальная экономия. Предложения выше — гипотезы.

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

## Условия

2026-12-17T13:57:32.142Z · ut74 · SHA `cfaf1f394df3baaa1b42c77726724c3569973cf7`

Стенд `acb13867832afca3c74bba042a87ee348817159a73460be8689f55a1acc4af28`

Правила `f647bf0474f45bc58ecfb17203eb263327b23594e100c96378115b3e65c8973e`

Настройки `492260f484b7daabcba8567f8ec2109938451c5e35a43873a5dc0ab031b0933a`

| Параметр | Значение |
|---|---|
| workers | 4 |
| window | 8 |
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

## Общая шкала

Отметки от начала scanProject в мс. tail — длительность от последнего результата до конца.

| Отметка | мс |
|---|---|
| batch | 405.522 |
| assignment | 409.771 |
| inventory | 53645.723 |
| lastResult | 53714.290 |
| tail | 542.064 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 3332.244 | 171.423 | 2621.127 | 0.000 |
| 1 | 2599.521 | 533.249 | 2380.175 | 0.000 |
| 2 | 2258.569 | 628.286 | 1686.457 | 0.000 |
| 3 | 8404.822 | 1341.948 | 2693.705 | 0.000 |
| 4 | 37661.198 | 3431.834 | 7545.883 | 3054.861 |

Сумма интервалов — 54256.354 мс. Есть свободный запущенный Worker с готовой работой — 8083.645 мс, без неё — 8511.511 мс. У всех открыты запросы к Host — 3054.861 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 6106.741 мс, шаги перечисления — 16927.347 мс, их пересечение — 2392.758 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 356.604 | 0.163 | 4.832 | 351.047 | 29.243 | 67.225 |
| bsl.read | 8651 | 904.814 | 0.165 | 2.152 | 840.664 | 86.493 | 152.127 |
| enumerate.bsl.next | 542 | 15024.060 | 117.262 | 572.636 | 15024.060 | 2392.758 | 15024.060 |
| enumerate.metadata | 1 | 2306.295 | 2306.295 | 2306.295 | 2306.295 | 0.000 | 2306.295 |
| external.metadata | 4746 | 4335.574 | 2.315 | 109.831 | 3368.727 | 3368.727 | 1753.452 |
| external.query | 98 | 3009.882 | 64.641 | 199.078 | 2773.131 | 2773.131 | 658.738 |
| members.common | 16287 | 338.589 | 0.031 | 1.123 | 338.494 | 34.034 | 89.037 |
| members.fieldsAndConflicts | 17045 | 527.947 | 0.080 | 0.451 | 527.947 | 53.209 | 115.025 |
| members.projectMembers | 17045 | 4502.490 | 0.164 | 206.126 | 4087.353 | 2944.570 | 1099.829 |
| members.readGroup | 17045 | 1359.568 | 0.015 | 180.645 | 1226.906 | 509.337 | 333.231 |
| prepare | 12276 | 12507.424 | 4.533 | 17.513 | 4623.304 | 2187.511 | 2385.046 |
| query.cached | 10931 | 103.428 | 0.014 | 0.094 | 103.298 | 7.075 | 22.012 |
| query.composeQueryTables | 3535 | 947.387 | 0.344 | 76.051 | 933.057 | 312.727 | 179.726 |
| query.fieldType | 16703 | 2752.186 | 0.227 | 266.321 | 2218.809 | 271.768 | 386.742 |
| query.readLayer | 11030 | 3696.257 | 0.080 | 201.011 | 3408.981 | 2788.184 | 805.104 |
| query.resolveTypes | 651 | 49.065 | 0.167 | 0.640 | 49.065 | 4.034 | 8.905 |
| queue.ready | 12276 | 161846.140 | 52.694 | 1976.822 | 44831.030 | 4651.733 | 8599.625 |
| queue.run | 19434 | 109597.851 | 17.840 | 1963.407 | 23101.917 | 3455.206 | 9466.597 |
| request.host | 56487 | 28312.226 | 0.932 | 1951.591 | 19426.517 | 4445.951 | 6354.651 |
| request.open | 56487 | 66641.796 | 3.537 | 1956.551 | 36307.109 | 5312.882 | 10559.426 |
| request.toHost | 56487 | 26598.811 | 1.885 | 122.878 | 18987.315 | 2063.058 | 5606.409 |
| request.toWorker | 56487 | 11730.760 | 0.566 | 21.087 | 10934.083 | 704.676 | 2163.818 |
| rights.cached | 935 | 11.072 | 0.019 | 0.043 | 11.072 | 0.688 | 3.396 |
| rights.compose | 2 | 13.218 | 12.045 | 12.045 | 13.218 | 0.432 | 13.218 |
| rights.extensionObjects | 1 | 0.257 | 0.257 | 0.257 | 0.257 | 0.000 | 0.257 |
| rights.filter | 935 | 53.911 | 0.103 | 6.918 | 53.911 | 4.422 | 25.613 |
| rights.read | 935 | 130.115 | 0.165 | 12.770 | 130.115 | 13.479 | 55.453 |
| rule.alignment | 8651 | 12204.188 | 6.179 | 212.385 | 10227.125 | 965.919 | 1796.833 |
| rule.block-blank-lines | 8651 | 1009.355 | 0.394 | 28.450 | 994.600 | 100.033 | 179.513 |
| rule.bsp-predefined-values | 8651 | 2670.054 | 1.309 | 24.636 | 2557.034 | 304.425 | 443.973 |
| rule.bsp-user-messages | 8651 | 2692.185 | 1.392 | 34.473 | 2601.437 | 279.920 | 442.524 |
| rule.common-module-type | 1627 | 1353.419 | 1.586 | 5.154 | 1003.244 | 551.270 | 714.391 |
| rule.db-object-anyref-type | 1227 | 162.669 | 0.359 | 3.261 | 147.303 | 85.390 | 105.813 |
| rule.db-object-ref-non-ref-type | 1227 | 117.436 | 0.285 | 2.065 | 111.113 | 64.392 | 80.833 |
| rule.method-description | 8651 | 2936.795 | 1.478 | 34.733 | 2793.523 | 214.405 | 460.370 |
| rule.query-ambiguous-field | 8651 | 41007.200 | 14.824 | 1987.775 | 25176.788 | 1846.017 | 6345.934 |
| rule.query-composite-reference-field-coverage | 8651 | 11354.905 | 3.396 | 271.006 | 9414.522 | 838.425 | 1517.572 |
| rule.read-attributes-by-reference | 8651 | 39236.444 | 20.953 | 1956.702 | 27757.099 | 4269.680 | 8051.954 |
| rule.right-delete | 771 | 2880.029 | 6.773 | 69.461 | 2773.704 | 215.553 | 1065.827 |
| rule.right-interactive-delete | 771 | 2754.005 | 7.024 | 32.962 | 2653.491 | 262.333 | 1004.281 |
| rule.right-predefined-data-deletion | 771 | 3246.604 | 9.317 | 24.634 | 3096.598 | 264.850 | 1190.324 |
| rule.right-related-role-consistency | 271 | 22636.498 | 147.894 | 176.406 | 8029.982 | 251.470 | 550.157 |
| rule.right-subordinate-register-update | 771 | 10053.913 | 18.070 | 2773.865 | 6517.140 | 859.631 | 1910.308 |
| rule.temp-table-index | 8651 | 3808.941 | 1.649 | 70.192 | 3624.401 | 238.050 | 580.334 |
| rule.virtual-table-filters | 8651 | 8195.833 | 3.214 | 191.025 | 7238.899 | 533.589 | 1176.200 |
| source.listMetadata | 271 | 15.820 | 0.075 | 3.420 | 15.820 | 0.254 | 4.275 |
| source.readCommonModuleFlags | 358 | 480.244 | 2.560 | 12.160 | 456.678 | 136.481 | 75.880 |
| source.readConfiguration | 1627 | 7.017 | 0.004 | 2.345 | 7.017 | 4.514 | 3.322 |
| source.readMetadataMembers | 17045 | 8315.657 | 0.451 | 206.619 | 7494.030 | 3497.996 | 1961.534 |
| source.readMetadataOwner | 2744 | 2378.056 | 0.212 | 1951.530 | 2377.870 | 54.382 | 1993.199 |
| source.readMetadataProperties | 1075 | 2448.601 | 8.444 | 164.237 | 2285.303 | 744.969 | 704.723 |
| source.readMetadataRelations | 116 | 56.691 | 4.399 | 5.941 | 56.691 | 4.755 | 17.554 |
| source.readQueryTable | 12120 | 8562.247 | 0.455 | 1950.979 | 4663.904 | 198.506 | 2458.930 |
| source.readQueryType | 16703 | 2979.940 | 0.247 | 266.338 | 2446.079 | 286.993 | 422.502 |
| source.readRoleRights | 3247 | 2608.180 | 1.353 | 14.191 | 2606.648 | 233.806 | 874.706 |
| source.resolveLocations | 69 | 1.099 | 0.027 | 0.029 | 1.099 | 0.052 | 0.219 |
| source.resolveMetadataType | 1112 | 109.056 | 0.148 | 5.179 | 109.056 | 11.563 | 23.148 |
| store.apply | 18891 | 196.969 | 0.019 | 0.267 | 196.969 | 28.571 | 85.042 |
| store.assessInputs | 18891 | 3644.659 | 0.326 | 7.817 | 3644.659 | 540.775 | 1852.263 |
| store.commitMetadata | 10240 | 2954.600 | 0.430 | 12.653 | 2954.600 | 552.030 | 2323.610 |
| store.commitTarget | 8651 | 4199.595 | 1.067 | 56.344 | 4199.595 | 501.983 | 946.852 |
| store.publish | 18891 | 8.359 | 0.001 | 0.067 | 8.359 | 1.211 | 3.799 |
| store.reconcileFull | 2 | 100.297 | 54.861 | 54.861 | 100.297 | 0.000 | 0.000 |
| worker.assigned | 12276 | 182975.918 | 58.635 | 2803.906 | 50924.110 | 5935.318 | 14306.220 |
| worker.delivery | 12276 | 1326.005 | 0.171 | 7.450 | 1217.702 | 225.867 | 358.162 |
| worker.dispatch | 12276 | 104.507 | 0.015 | 0.138 | 104.507 | 17.031 | 23.974 |
| worker.execute | 12276 | 170180.170 | 56.493 | 2798.217 | 50154.739 | 5629.584 | 13699.952 |
| worker.restore | 12276 | 245.585 | 0.037 | 38.395 | 245.585 | 33.197 | 52.738 |
| worker.result | 12276 | 11119.650 | 2.759 | 142.433 | 9358.786 | 1713.837 | 2989.079 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/host | 265 | 362.702 | 2.564 | 12.167 | 344.364 | 100.294 | 60.345 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 513.567 | 5.950 | 12.476 | 480.267 | 102.467 | 83.834 |
| bsp-predefined-values/readCommonModuleFlags/toHost | 265 | 102.924 | 1.517 | 7.493 | 98.008 | 1.381 | 20.592 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 47.940 | 0.596 | 6.033 | 47.910 | 2.630 | 4.482 |
| bsp-user-messages/readCommonModuleFlags/host | 93 | 120.302 | 2.560 | 3.642 | 120.302 | 38.474 | 15.948 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 170.630 | 4.056 | 7.796 | 170.630 | 41.846 | 20.610 |
| bsp-user-messages/readCommonModuleFlags/toHost | 93 | 30.251 | 2.081 | 5.340 | 30.251 | 0.128 | 4.216 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 20.077 | 1.439 | 4.614 | 20.077 | 3.244 | 0.446 |
| common-module-type/readConfiguration/host | 1627 | 12.836 | 0.010 | 2.351 | 12.836 | 7.855 | 7.500 |
| common-module-type/readConfiguration/open | 1627 | 1289.605 | 1.543 | 5.055 | 961.970 | 527.723 | 688.381 |
| common-module-type/readConfiguration/toHost | 1627 | 1235.828 | 1.498 | 3.904 | 923.984 | 505.134 | 665.613 |
| common-module-type/readConfiguration/toWorker | 1627 | 40.941 | 0.048 | 4.291 | 40.302 | 24.156 | 28.780 |
| query-ambiguous-field/readQueryTable/host | 12112 | 8632.467 | 0.461 | 1951.018 | 4734.031 | 203.699 | 2474.047 |
| query-ambiguous-field/readQueryTable/open | 12112 | 15034.782 | 1.957 | 1953.123 | 10019.785 | 618.902 | 3615.366 |
| query-ambiguous-field/readQueryTable/toHost | 12112 | 5148.909 | 1.454 | 122.280 | 4666.456 | 351.249 | 977.252 |
| query-ambiguous-field/readQueryTable/toWorker | 12112 | 1253.406 | 0.192 | 8.202 | 1245.413 | 88.043 | 270.474 |
| query-ambiguous-field/readQueryType/host | 4579 | 796.058 | 0.301 | 7.989 | 796.058 | 56.853 | 156.893 |
| query-ambiguous-field/readQueryType/open | 4579 | 2684.350 | 1.650 | 110.453 | 2498.311 | 164.180 | 449.909 |
| query-ambiguous-field/readQueryType/toHost | 4579 | 1585.245 | 1.234 | 105.045 | 1474.977 | 96.960 | 259.898 |
| query-ambiguous-field/readQueryType/toWorker | 4579 | 303.048 | 0.085 | 9.757 | 302.112 | 12.514 | 43.563 |
| query-composite-reference-field-coverage/readQueryTable/host | 8 | 2.691 | 0.669 | 0.669 | 2.691 | 0.000 | 0.655 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 8.977 | 3.899 | 3.899 | 8.977 | 0.067 | 0.967 |
| query-composite-reference-field-coverage/readQueryTable/toHost | 8 | 5.003 | 3.392 | 3.392 | 5.003 | 0.067 | 0.047 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 1.283 | 0.272 | 0.272 | 1.283 | 0.000 | 0.264 |
| query-composite-reference-field-coverage/readQueryType/host | 10229 | 1781.048 | 0.202 | 266.350 | 1266.148 | 191.577 | 198.181 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 5265.596 | 1.261 | 267.475 | 4413.848 | 402.500 | 731.086 |
| query-composite-reference-field-coverage/readQueryType/toHost | 10229 | 2940.102 | 1.013 | 122.878 | 2775.763 | 164.378 | 468.508 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10229 | 544.446 | 0.070 | 11.734 | 541.431 | 59.035 | 87.188 |
| read-attributes-by-reference/readMetadataMembers/host | 17045 | 8413.812 | 0.458 | 206.645 | 7582.645 | 3500.865 | 1983.986 |
| read-attributes-by-reference/readMetadataMembers/open | 17045 | 16246.826 | 2.473 | 206.815 | 13196.736 | 3887.040 | 3763.228 |
| read-attributes-by-reference/readMetadataMembers/toHost | 17045 | 6965.985 | 1.729 | 50.052 | 6037.222 | 716.079 | 1989.125 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 17045 | 867.030 | 0.075 | 5.662 | 854.864 | 84.975 | 222.218 |
| read-attributes-by-reference/readMetadataOwner/host | 2744 | 2392.288 | 0.219 | 1951.591 | 2392.092 | 55.994 | 1996.564 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 4304.131 | 2.393 | 1956.551 | 4103.068 | 253.911 | 2344.685 |
| read-attributes-by-reference/readMetadataOwner/toHost | 2744 | 1766.496 | 2.139 | 25.794 | 1644.287 | 192.620 | 333.748 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 145.346 | 0.061 | 7.331 | 145.244 | 12.449 | 30.100 |
| read-attributes-by-reference/resolveMetadataType/host | 1112 | 118.874 | 0.162 | 5.191 | 118.874 | 12.538 | 25.352 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 776.327 | 2.468 | 11.498 | 764.387 | 85.882 | 178.339 |
| read-attributes-by-reference/resolveMetadataType/toHost | 1112 | 510.267 | 1.727 | 11.313 | 502.246 | 61.270 | 129.206 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 147.186 | 0.078 | 10.993 | 147.137 | 12.376 | 24.371 |
| right-delete/readRoleRights/host | 769 | 870.651 | 1.570 | 14.200 | 869.116 | 71.639 | 307.434 |
| right-delete/readRoleRights/open | 769 | 2179.206 | 5.224 | 29.418 | 2109.974 | 159.881 | 824.321 |
| right-delete/readRoleRights/toHost | 769 | 797.140 | 3.188 | 22.229 | 769.999 | 47.375 | 361.215 |
| right-delete/readRoleRights/toWorker | 769 | 511.415 | 0.905 | 4.894 | 511.234 | 40.867 | 179.153 |
| right-delete/resolveLocations/host | 37 | 0.778 | 0.042 | 0.042 | 0.778 | 0.077 | 0.267 |
| right-delete/resolveLocations/open | 37 | 108.875 | 14.543 | 41.679 | 107.394 | 0.716 | 46.805 |
| right-delete/resolveLocations/toHost | 37 | 106.697 | 14.459 | 41.596 | 105.297 | 0.546 | 45.963 |
| right-delete/resolveLocations/toWorker | 37 | 1.400 | 0.063 | 0.067 | 1.355 | 0.093 | 0.612 |
| right-interactive-delete/readRoleRights/host | 771 | 632.153 | 1.280 | 5.965 | 632.153 | 64.244 | 198.040 |
| right-interactive-delete/readRoleRights/open | 771 | 2156.402 | 6.178 | 32.105 | 2102.946 | 210.266 | 814.786 |
| right-interactive-delete/readRoleRights/toHost | 771 | 1004.777 | 4.657 | 25.496 | 986.228 | 95.913 | 462.499 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 519.473 | 0.961 | 3.815 | 519.448 | 51.156 | 175.836 |
| right-interactive-delete/resolveLocations/host | 1 | 0.021 | 0.021 | 0.021 | 0.021 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/open | 1 | 2.559 | 2.559 | 2.559 | 2.559 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/toHost | 1 | 2.505 | 2.505 | 2.505 | 2.505 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.033 | 0.033 | 0.033 | 0.033 | 0.000 | 0.000 |
| right-predefined-data-deletion/readRoleRights/host | 771 | 613.496 | 1.250 | 5.957 | 613.496 | 50.247 | 197.348 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 2110.019 | 7.827 | 22.929 | 2061.587 | 169.026 | 850.455 |
| right-predefined-data-deletion/readRoleRights/toHost | 771 | 1142.241 | 6.111 | 21.219 | 1131.536 | 90.850 | 547.885 |
| right-predefined-data-deletion/readRoleRights/toWorker | 771 | 354.282 | 0.653 | 6.138 | 354.144 | 31.564 | 128.174 |
| right-related-role-consistency/listMetadata/host | 271 | 18.126 | 0.090 | 3.426 | 18.126 | 0.305 | 4.444 |
| right-related-role-consistency/listMetadata/open | 271 | 696.451 | 8.277 | 11.478 | 681.405 | 12.978 | 47.289 |
| right-related-role-consistency/listMetadata/toHost | 271 | 286.182 | 6.828 | 10.184 | 278.110 | 3.156 | 14.268 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 392.143 | 2.059 | 4.628 | 389.772 | 9.518 | 29.580 |
| right-related-role-consistency/readRoleRights/host | 334 | 47.561 | 0.359 | 0.528 | 47.561 | 1.441 | 3.069 |
| right-related-role-consistency/readRoleRights/open | 334 | 5059.084 | 20.628 | 29.059 | 4541.649 | 104.861 | 304.350 |
| right-related-role-consistency/readRoleRights/toHost | 334 | 301.605 | 6.994 | 8.981 | 299.623 | 6.026 | 54.185 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 4709.919 | 16.997 | 21.087 | 4413.601 | 99.666 | 289.367 |
| right-related-role-consistency/resolveLocations/host | 31 | 0.857 | 0.042 | 0.043 | 0.857 | 0.000 | 0.054 |
| right-related-role-consistency/resolveLocations/open | 31 | 115.352 | 10.506 | 15.138 | 115.352 | 0.000 | 4.131 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 90.529 | 10.456 | 15.088 | 90.529 | 0.000 | 1.755 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 23.966 | 3.843 | 4.378 | 23.966 | 0.000 | 2.322 |
| right-subordinate-register-update/readMetadataProperties/host | 1075 | 2458.900 | 8.453 | 164.247 | 2294.010 | 745.192 | 706.785 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 3676.366 | 10.559 | 165.082 | 3290.363 | 754.378 | 1020.493 |
| right-subordinate-register-update/readMetadataProperties/toHost | 1075 | 1134.690 | 4.085 | 12.934 | 1090.695 | 49.105 | 348.169 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 82.777 | 0.075 | 5.730 | 81.914 | 4.118 | 19.782 |
| right-subordinate-register-update/readMetadataRelations/host | 116 | 57.599 | 4.406 | 5.955 | 57.599 | 4.791 | 17.911 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 246.566 | 5.506 | 16.043 | 244.902 | 11.826 | 98.671 |
| right-subordinate-register-update/readMetadataRelations/toHost | 116 | 178.450 | 4.706 | 11.490 | 178.450 | 6.654 | 76.711 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 10.516 | 0.142 | 2.049 | 10.516 | 0.381 | 5.713 |
| right-subordinate-register-update/readRoleRights/host | 602 | 469.604 | 1.241 | 6.026 | 469.604 | 48.395 | 176.961 |
| right-subordinate-register-update/readRoleRights/open | 602 | 2717.456 | 7.007 | 51.283 | 2535.406 | 257.285 | 1021.655 |
| right-subordinate-register-update/readRoleRights/toHost | 602 | 615.032 | 3.368 | 46.965 | 601.301 | 44.546 | 267.596 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 1632.820 | 3.638 | 6.456 | 1621.362 | 177.666 | 676.168 |
| virtual-table-filters/readQueryType/host | 1895 | 509.403 | 0.922 | 18.069 | 509.403 | 57.190 | 92.782 |
| virtual-table-filters/readQueryType/open | 1895 | 1278.670 | 2.346 | 18.964 | 1244.670 | 87.980 | 204.154 |
| virtual-table-filters/readQueryType/toHost | 1895 | 647.955 | 1.229 | 12.377 | 637.210 | 24.356 | 90.272 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 121.312 | 0.132 | 8.087 | 121.312 | 6.817 | 21.986 |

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
| bsl.fast | 8651 |
| groups | 18891 |
| inventoryRetry | 0 |
| observed | 12276 |
| query.bypass | 98 |
| query.cached | 10931 |
| query.loader | 0 |
| query.reread | 0 |
| query.rereadTypes | 0 |
| query.shared | 1 |
| query.sharedTypes | 0 |
| retryPairs | 0 |
| rights.cached | 935 |
| rights.extensionIndex | 1 |
| rights.first | 1 |
| rights.loader | 0 |
| rights.reuse | 933 |
| rights.shared | 0 |

## CPU и память

Задержка цикла Host p95 / максимум — 25.756 / 462.422 мс. Наблюдаемый пик heap Host / RSS процесса — 1870.996 / 2943.859 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Host · всего 9526, Code Style 2844, датчики 29

| Функция и строка сборки | Сэмплы |
|---|---|
| core/metadata/roleRights:selectRoleRights@654 | 285 |
| sources/freshness/inputGroups:add@15060 | 274 |
| core/store/contracts:pairKey@15901 | 96 |
| core/metadata/roleRights:<anonymous>@668 | 87 |
| sources/metadata/metadataInventory:candidateIdentity@33906 | 78 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@35372 | 65 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@34127 | 63 |
| sources/freshness/inputs:resolve@4724 | 43 |
| sources/metadata/composition/metadataComposition:prepare@34380 | 39 |
| sources/project/projectSource:excludedDirectory@3508 | 37 |
| core/metadata/metadataPropertyKeys:itemPath@34851 | 37 |
| sources/metadata/metadataObjectSource:members@36267 | 37 |
| sources/metadata/metadataSource:read@37845 | 32 |
| execution/engine:checkTarget@15676 | 31 |
| sources/metadata/composition/metadataComposition:lookup@34220 | 31 |
| sources/project/projectSource:<anonymous>@3604 | 30 |
| core/store/results:ownIssues@20120 | 29 |
| core/store/resultCoverage:unitKey@19854 | 28 |
| core/store/results:sameShape@20081 | 28 |
| core/store/results:<anonymous>@20099 | 28 |
| core/store/freshness:sequence@18658 | 27 |
| cache/internal:getOrCreate@4471 | 27 |
| sources/metadata/composition/metadataComposition:readGroup@34466 | 26 |
| execution/targetSources:<anonymous>@15344 | 25 |
| sources/metadata/metadataObjectSource:<anonymous>@36288 | 24 |

### Worker1 · всего 9683, Code Style 2742, датчики 9

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11452 | 244 |
| ruleApi/roleRightsResult:effectiveRow@9471 | 237 |
| ruleApi/metadataApi:remember@9843 | 225 |
| core/freezeSnapshot:freezeSnapshot@4113 | 216 |
| ruleApi/roleRightsResult:rightKey@9541 | 152 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 123 |
| analysis/bsl/tokenize:emit@4161 | 104 |
| analysis/bsl/tokenize:tokenize@4155 | 96 |
| ruleApi/roleRightsResult:effectiveRights@9496 | 66 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 58 |
| workers/workerTransport:post@11483 | 56 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 54 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 52 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 52 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 41 |
| execution/normalizeIssues:normalizeIssues@10084 | 35 |
| ruleApi/roleRightsResult:candidateKey@9538 | 33 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 29 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8262 | 27 |
| execution/targetRunner:runTarget@10189 | 25 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@7970 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 21 |
| ruleApi/roleRightsResult:effectiveRight@9506 | 20 |
| execution/targetRunner:assertActive@10295 | 20 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8105 | 18 |

### Worker2 · всего 9677, Code Style 2820, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11452 | 331 |
| ruleApi/roleRightsResult:effectiveRow@9471 | 304 |
| ruleApi/metadataApi:remember@9843 | 205 |
| core/freezeSnapshot:freezeSnapshot@4113 | 198 |
| ruleApi/roleRightsResult:rightKey@9541 | 171 |
| analysis/bsl/tokenize:tokenize@4155 | 123 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 117 |
| analysis/bsl/tokenize:emit@4161 | 113 |
| ruleApi/roleRightsResult:effectiveRights@9496 | 81 |
| workers/workerTransport:post@11483 | 57 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 51 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 49 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 44 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 42 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 41 |
| ruleApi/roleRightsResult:candidateKey@9538 | 36 |
| execution/normalizeIssues:normalizeIssues@10084 | 26 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 25 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 25 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8105 | 23 |
| ruleApi/roleRightsResult:effectiveRight@9506 | 23 |
| cache/internal:getOrCreate@4459 | 20 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 18 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8262 | 17 |
| analysis/sdbl/values/queryFieldPath:include@6291 | 16 |

### Worker3 · всего 9637, Code Style 2843, датчики 4

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11452 | 315 |
| ruleApi/roleRightsResult:effectiveRow@9471 | 297 |
| core/freezeSnapshot:freezeSnapshot@4113 | 226 |
| ruleApi/metadataApi:remember@9843 | 192 |
| ruleApi/roleRightsResult:rightKey@9541 | 170 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 139 |
| analysis/bsl/tokenize:emit@4161 | 104 |
| analysis/bsl/tokenize:tokenize@4155 | 92 |
| ruleApi/roleRightsResult:effectiveRights@9496 | 69 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 55 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 52 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 51 |
| workers/workerTransport:post@11483 | 49 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 39 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 37 |
| ruleApi/roleRightsResult:candidateKey@9538 | 33 |
| execution/targetRunner:runTarget@10189 | 28 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 28 |
| ruleApi/roleRightsResult:effectiveRight@9506 | 27 |
| execution/normalizeIssues:normalizeIssues@10084 | 26 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 23 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 23 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@7970 | 22 |
| analysis/sdbl/queryMetadata:remember@6426 | 20 |
| analysis/sdbl/syntax/extractQueryLiterals:sourcePosition@5579 | 19 |

### Worker4 · всего 9650, Code Style 2892, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9471 | 340 |
| workers/workerTransport:get isCancellationRequested@11452 | 307 |
| core/freezeSnapshot:freezeSnapshot@4113 | 218 |
| ruleApi/metadataApi:remember@9843 | 205 |
| ruleApi/roleRightsResult:rightKey@9541 | 168 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 121 |
| analysis/bsl/tokenize:tokenize@4155 | 98 |
| analysis/bsl/tokenize:emit@4161 | 89 |
| ruleApi/roleRightsResult:effectiveRights@9496 | 74 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 57 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 49 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 46 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 43 |
| workers/workerTransport:post@11483 | 42 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 39 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 37 |
| ruleApi/roleRightsResult:candidateKey@9538 | 33 |
| ruleApi/roleRightsResult:effectiveRight@9506 | 33 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 26 |
| execution/normalizeIssues:normalizeIssues@10084 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8262 | 23 |
| cache/internal:getOrCreate@4459 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@7970 | 21 |
| analysis/sdbl/queryMetadata:remember@6426 | 18 |
| execution/targetRunner:runTarget@10189 | 16 |
