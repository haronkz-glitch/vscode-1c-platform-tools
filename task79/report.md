# Горячий профиль УТ · detailed

Полный анализ — **54.060 с**. События commit с непустыми issueBuckets не было.
54,756 с в #74 — ориентир. По этим двум запускам нельзя измерить накладные расходы датчиков.

Полный прогрев в том же процессе исключён из измерения. Сверка SHA-256 пар и замечаний с прогревом — совпадение.

## Где проверить возможность ускорения

- **request.toHost** — 55266 вызовов, объединение 19.104 с. Пересечение с внешними вызовами 2.146 с, с перечислением 5.675 с. Проверить задержку обработчика и размер передаваемых ответов.
- **enumerate.bsl.next** — 542 вызовов, объединение 15.265 с. Пересечение с внешними вызовами 2.413 с. Проверить влияние заполнения очереди на доступность следующих порций.
- **worker.result** — 12276 вызовов, объединение 9.222 с. Пересечение с внешними вызовами 1.766 с, с перечислением 3.106 с. Проверить размер результата и стоимость его восстановления.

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

2026-12-17T15:32:07.661Z · ut74 · SHA `37f11d9a94d71b851b83205a26af0f9b8e540756`

Стенд `79e2b57a91f4313087a4faae5a712314f9a23719285f895ba8df68833ce83983`

Правила `d4ad88638df2600fc9e6ad124e084819cc8bb27a1869ac68be29584b93546ae4`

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
| batch | 394.403 |
| assignment | 397.134 |
| inventory | 53450.270 |
| lastResult | 53519.594 |
| tail | 540.132 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 3569.815 | 182.489 | 2865.508 | 0.000 |
| 1 | 2440.922 | 550.808 | 2224.125 | 0.000 |
| 2 | 2132.041 | 607.880 | 1612.599 | 0.000 |
| 3 | 8393.984 | 1258.149 | 2691.323 | 0.000 |
| 4 | 37522.964 | 3435.176 | 7721.534 | 2913.625 |

Сумма интервалов — 54059.727 мс. Есть свободный запущенный Worker с готовой работой — 8068.554 мс, без неё — 8468.208 мс. У всех открыты запросы к Host — 2913.625 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 6034.501 мс, шаги перечисления — 17115.089 мс, их пересечение — 2412.513 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 351.413 | 0.162 | 3.884 | 346.943 | 28.904 | 69.553 |
| bsl.read | 8651 | 883.742 | 0.161 | 2.072 | 823.716 | 85.230 | 146.726 |
| enumerate.bsl.next | 542 | 15264.631 | 120.877 | 539.104 | 15264.631 | 2412.513 | 15264.631 |
| enumerate.metadata | 1 | 2242.055 | 2242.055 | 2242.055 | 2242.055 | 0.000 | 2242.055 |
| external.metadata | 4746 | 4467.973 | 2.386 | 10.787 | 3398.296 | 3398.296 | 1862.276 |
| external.query | 98 | 2902.873 | 61.172 | 205.913 | 2683.519 | 2683.519 | 575.487 |
| members.common | 16287 | 389.084 | 0.032 | 1.327 | 343.927 | 35.807 | 92.194 |
| members.fieldsAndConflicts | 17045 | 528.814 | 0.078 | 0.351 | 528.814 | 54.229 | 126.542 |
| members.projectMembers | 17045 | 4378.634 | 0.172 | 209.108 | 3949.822 | 2888.306 | 1011.545 |
| members.readGroup | 17045 | 1293.833 | 0.028 | 13.257 | 1070.127 | 387.027 | 308.630 |
| prepare | 12276 | 13325.801 | 4.911 | 14.007 | 4854.603 | 2409.715 | 2564.021 |
| query.cached | 10931 | 124.535 | 0.018 | 0.501 | 114.331 | 8.847 | 23.650 |
| query.composeQueryTables | 3535 | 961.118 | 0.364 | 60.709 | 921.471 | 304.385 | 175.866 |
| query.fieldType | 16703 | 2799.967 | 0.225 | 292.916 | 2217.171 | 273.120 | 436.210 |
| query.readLayer | 11030 | 3661.130 | 0.108 | 207.365 | 3321.549 | 2708.552 | 727.106 |
| query.resolveTypes | 651 | 48.421 | 0.162 | 0.407 | 48.421 | 4.210 | 9.819 |
| queue.ready | 12276 | 160689.850 | 52.839 | 1929.337 | 44600.195 | 4534.410 | 8748.441 |
| queue.run | 19434 | 109001.510 | 18.459 | 1915.161 | 23342.998 | 3456.637 | 9714.119 |
| request.host | 55266 | 27745.878 | 0.991 | 1914.213 | 19256.722 | 4269.288 | 6275.201 |
| request.open | 55266 | 66031.200 | 3.694 | 1917.185 | 36004.963 | 5153.007 | 10507.291 |
| request.toHost | 55266 | 26083.099 | 1.948 | 55.058 | 19104.179 | 2145.937 | 5674.517 |
| request.toWorker | 55266 | 12202.222 | 0.598 | 20.267 | 11395.037 | 639.534 | 2307.142 |
| rights.cached | 935 | 11.672 | 0.020 | 0.075 | 11.672 | 0.604 | 3.571 |
| rights.compose | 2 | 14.979 | 14.051 | 14.051 | 14.979 | 0.248 | 14.979 |
| rights.extensionObjects | 1 | 0.244 | 0.244 | 0.244 | 0.244 | 0.000 | 0.244 |
| rights.filter | 935 | 52.590 | 0.104 | 7.209 | 52.590 | 3.642 | 24.654 |
| rights.read | 935 | 120.403 | 0.161 | 14.646 | 120.403 | 6.926 | 56.048 |
| rule.alignment | 8651 | 12157.094 | 6.212 | 203.438 | 10218.974 | 967.553 | 1762.458 |
| rule.block-blank-lines | 8651 | 991.554 | 0.406 | 27.631 | 977.536 | 95.654 | 185.068 |
| rule.bsp-predefined-values | 8651 | 2705.511 | 1.332 | 22.806 | 2600.964 | 313.071 | 468.131 |
| rule.bsp-user-messages | 8651 | 2755.237 | 1.365 | 47.022 | 2668.564 | 308.977 | 475.143 |
| rule.common-module-type | 1627 | 1495.068 | 1.789 | 9.575 | 1097.896 | 609.626 | 785.879 |
| rule.db-object-anyref-type | 1227 | 160.131 | 0.346 | 3.192 | 145.296 | 85.913 | 106.331 |
| rule.db-object-ref-non-ref-type | 1227 | 115.397 | 0.294 | 2.195 | 108.504 | 63.623 | 80.456 |
| rule.method-description | 8651 | 2951.625 | 1.493 | 36.576 | 2817.416 | 234.211 | 453.022 |
| rule.query-ambiguous-field | 8651 | 40105.377 | 14.212 | 1936.936 | 24723.459 | 1758.837 | 6175.353 |
| rule.query-composite-reference-field-coverage | 8651 | 11174.136 | 3.467 | 302.017 | 9182.035 | 761.946 | 1477.026 |
| rule.read-attributes-by-reference | 8651 | 38704.476 | 20.172 | 1908.092 | 27366.812 | 4166.445 | 7813.740 |
| rule.right-delete | 771 | 2899.618 | 6.669 | 21.049 | 2779.253 | 199.039 | 1056.217 |
| rule.right-interactive-delete | 771 | 2846.068 | 7.602 | 20.109 | 2735.792 | 211.840 | 1031.553 |
| rule.right-predefined-data-deletion | 771 | 3423.682 | 10.634 | 29.210 | 3254.325 | 233.541 | 1206.408 |
| rule.right-related-role-consistency | 271 | 22967.701 | 152.084 | 163.942 | 8310.560 | 241.541 | 635.330 |
| rule.right-subordinate-register-update | 771 | 10031.463 | 19.600 | 2502.810 | 6469.540 | 644.600 | 1911.862 |
| rule.temp-table-index | 8651 | 3740.179 | 1.631 | 69.067 | 3562.495 | 265.828 | 614.394 |
| rule.virtual-table-filters | 8651 | 8286.462 | 3.178 | 196.086 | 7341.395 | 569.210 | 1260.641 |
| source.listMetadata | 271 | 16.323 | 0.080 | 3.313 | 16.323 | 0.297 | 1.183 |
| source.readCommonModuleFlags | 358 | 517.135 | 2.915 | 12.570 | 501.082 | 146.416 | 85.651 |
| source.readConfiguration | 1627 | 9.210 | 0.006 | 1.081 | 7.585 | 4.461 | 5.604 |
| source.readKnownBatch | 7161 | 7837.102 | 0.583 | 1914.193 | 4022.454 | 335.548 | 2274.599 |
| source.readMetadataMembers | 17045 | 8278.140 | 0.645 | 209.417 | 7157.083 | 3330.639 | 1865.257 |
| source.readMetadataOwner | 2744 | 2326.862 | 0.218 | 1903.891 | 2326.533 | 51.486 | 1939.819 |
| source.readMetadataProperties | 1075 | 2245.556 | 8.788 | 29.935 | 2098.373 | 564.201 | 634.094 |
| source.readMetadataRelations | 116 | 58.974 | 4.553 | 7.848 | 58.974 | 0.732 | 25.407 |
| source.readQueryTable | 12120 | 16424.653 | 0.561 | 1903.825 | 4574.032 | 215.663 | 2401.768 |
| source.readQueryType | 16703 | 3045.849 | 0.246 | 292.931 | 2462.410 | 287.863 | 476.967 |
| source.readRoleRights | 3247 | 2712.226 | 1.419 | 16.231 | 2712.218 | 207.997 | 901.003 |
| source.resolveLocations | 69 | 1.118 | 0.032 | 0.042 | 1.118 | 0.052 | 0.168 |
| source.resolveMetadataType | 1112 | 107.522 | 0.160 | 1.819 | 107.522 | 11.432 | 22.650 |
| store.apply | 18891 | 194.320 | 0.019 | 0.349 | 194.320 | 28.243 | 84.171 |
| store.assessInputs | 18891 | 3671.391 | 0.319 | 9.694 | 3671.391 | 546.630 | 1883.271 |
| store.commitMetadata | 10240 | 2969.454 | 0.422 | 14.462 | 2969.454 | 573.647 | 2370.340 |
| store.commitTarget | 8651 | 4138.255 | 1.106 | 12.431 | 4138.255 | 418.660 | 924.763 |
| store.publish | 18891 | 8.544 | 0.001 | 0.021 | 8.544 | 1.283 | 3.987 |
| store.reconcileFull | 2 | 107.422 | 56.543 | 56.543 | 107.422 | 0.000 | 50.879 |
| worker.assigned | 12276 | 181978.815 | 57.180 | 2531.706 | 50489.912 | 5852.012 | 14249.580 |
| worker.delivery | 12276 | 1361.913 | 0.177 | 8.706 | 1254.188 | 247.628 | 387.633 |
| worker.dispatch | 12276 | 121.025 | 0.017 | 0.088 | 121.025 | 22.510 | 30.239 |
| worker.execute | 12276 | 169361.395 | 54.946 | 2528.028 | 49614.603 | 5466.314 | 13552.669 |
| worker.restore | 12276 | 216.803 | 0.038 | 5.223 | 216.803 | 36.866 | 57.815 |
| worker.result | 12276 | 10917.679 | 2.802 | 34.848 | 9221.973 | 1766.052 | 3105.759 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/host | 265 | 399.397 | 2.952 | 12.577 | 389.331 | 112.281 | 69.760 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 566.729 | 5.561 | 16.143 | 545.704 | 115.119 | 87.213 |
| bsp-predefined-values/readCommonModuleFlags/toHost | 265 | 107.239 | 2.664 | 4.643 | 107.239 | 3.816 | 14.769 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 60.093 | 1.407 | 7.055 | 59.289 | 2.000 | 3.232 |
| bsp-user-messages/readCommonModuleFlags/host | 93 | 120.814 | 2.878 | 3.521 | 119.295 | 36.396 | 16.344 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 222.704 | 5.830 | 42.980 | 220.437 | 76.056 | 18.317 |
| bsp-user-messages/readCommonModuleFlags/toHost | 93 | 73.095 | 2.147 | 39.638 | 73.095 | 39.894 | 1.643 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 28.795 | 1.557 | 8.281 | 28.795 | 0.062 | 0.330 |
| common-module-type/readConfiguration/host | 1627 | 18.359 | 0.015 | 1.091 | 16.708 | 9.688 | 12.157 |
| common-module-type/readConfiguration/open | 1627 | 1425.864 | 1.729 | 9.516 | 1053.523 | 583.706 | 757.353 |
| common-module-type/readConfiguration/toHost | 1627 | 1369.617 | 1.691 | 9.484 | 1017.742 | 563.965 | 735.226 |
| common-module-type/readConfiguration/toWorker | 1627 | 37.888 | 0.049 | 0.571 | 37.190 | 21.347 | 26.056 |
| query-ambiguous-field/readKnownBatch.readQueryTable/host | 6304 | 7454.305 | 0.589 | 1914.213 | 3647.041 | 153.426 | 2167.854 |
| query-ambiguous-field/readKnownBatch.readQueryTable/open | 6304 | 11067.303 | 2.427 | 1917.185 | 6921.204 | 415.717 | 2807.242 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toHost | 6304 | 2879.141 | 1.782 | 55.058 | 2738.141 | 227.615 | 546.455 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toWorker | 6304 | 733.857 | 0.214 | 9.676 | 731.410 | 52.097 | 132.051 |
| query-ambiguous-field/readQueryTable/host | 4767 | 1040.108 | 0.447 | 3.647 | 1040.108 | 70.162 | 257.449 |
| query-ambiguous-field/readQueryTable/open | 4767 | 3155.609 | 1.462 | 18.082 | 2909.668 | 205.612 | 698.448 |
| query-ambiguous-field/readQueryTable/toHost | 4767 | 1596.925 | 1.072 | 17.444 | 1516.412 | 108.344 | 359.749 |
| query-ambiguous-field/readQueryTable/toWorker | 4767 | 518.576 | 0.199 | 2.959 | 518.178 | 32.096 | 129.986 |
| query-ambiguous-field/readQueryType/host | 4579 | 788.293 | 0.303 | 5.251 | 788.059 | 54.424 | 166.271 |
| query-ambiguous-field/readQueryType/open | 4579 | 2668.092 | 1.751 | 28.811 | 2471.826 | 139.456 | 465.596 |
| query-ambiguous-field/readQueryType/toHost | 4579 | 1592.072 | 1.269 | 28.446 | 1477.314 | 74.119 | 254.978 |
| query-ambiguous-field/readQueryType/toWorker | 4579 | 287.727 | 0.083 | 5.464 | 286.671 | 16.333 | 56.455 |
| query-composite-reference-field-coverage/readQueryTable/host | 8 | 2.949 | 0.706 | 0.706 | 2.949 | 0.000 | 0.690 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 8.651 | 3.221 | 3.221 | 8.651 | 0.000 | 1.551 |
| query-composite-reference-field-coverage/readQueryTable/toHost | 8 | 4.379 | 2.703 | 2.703 | 4.379 | 0.000 | 0.576 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 1.323 | 0.286 | 0.286 | 1.323 | 0.000 | 0.286 |
| query-composite-reference-field-coverage/readQueryType/host | 10229 | 1827.446 | 0.198 | 292.943 | 1261.136 | 194.373 | 205.382 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 5155.071 | 1.221 | 293.996 | 4251.406 | 373.465 | 709.556 |
| query-composite-reference-field-coverage/readQueryType/toHost | 10229 | 2787.221 | 0.995 | 19.394 | 2591.752 | 146.628 | 448.057 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10229 | 540.404 | 0.070 | 8.918 | 537.938 | 46.073 | 74.311 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/host | 857 | 438.234 | 0.778 | 34.474 | 435.005 | 190.505 | 119.116 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/open | 857 | 800.930 | 2.437 | 34.773 | 786.831 | 240.309 | 225.476 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toHost | 857 | 296.471 | 1.411 | 10.152 | 292.782 | 47.938 | 95.893 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toWorker | 857 | 66.224 | 0.095 | 4.342 | 66.224 | 4.984 | 14.461 |
| read-attributes-by-reference/readMetadataMembers/host | 16008 | 7567.891 | 0.469 | 209.424 | 6872.283 | 3188.739 | 1789.355 |
| read-attributes-by-reference/readMetadataMembers/open | 16008 | 14732.765 | 2.452 | 209.532 | 12370.166 | 3620.192 | 3501.111 |
| read-attributes-by-reference/readMetadataMembers/toHost | 16008 | 6310.441 | 1.656 | 21.482 | 5735.272 | 723.353 | 1894.696 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 16008 | 854.434 | 0.076 | 6.602 | 850.704 | 93.156 | 203.948 |
| read-attributes-by-reference/readMetadataOwner/host | 2744 | 2344.438 | 0.228 | 1904.042 | 2344.093 | 53.614 | 1943.660 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 4241.448 | 2.434 | 1907.891 | 4030.928 | 292.277 | 2303.255 |
| read-attributes-by-reference/readMetadataOwner/toHost | 2744 | 1741.320 | 2.136 | 27.116 | 1609.709 | 225.363 | 341.380 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 155.690 | 0.063 | 5.697 | 155.523 | 22.113 | 32.262 |
| read-attributes-by-reference/resolveMetadataType/host | 1112 | 118.505 | 0.174 | 1.834 | 118.505 | 12.606 | 24.946 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 722.106 | 2.370 | 10.407 | 712.486 | 85.258 | 154.553 |
| read-attributes-by-reference/resolveMetadataType/toHost | 1112 | 482.052 | 1.754 | 9.992 | 476.233 | 61.513 | 106.010 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 121.549 | 0.075 | 10.278 | 121.481 | 11.649 | 23.816 |
| right-delete/readRoleRights/host | 769 | 890.683 | 1.630 | 16.244 | 890.683 | 63.688 | 308.308 |
| right-delete/readRoleRights/open | 769 | 2252.464 | 5.352 | 20.159 | 2179.089 | 148.311 | 841.025 |
| right-delete/readRoleRights/toHost | 769 | 839.741 | 3.455 | 18.875 | 812.459 | 45.979 | 369.470 |
| right-delete/readRoleRights/toWorker | 769 | 522.040 | 0.918 | 3.234 | 522.040 | 38.643 | 188.816 |
| right-delete/resolveLocations/host | 37 | 0.831 | 0.043 | 0.051 | 0.831 | 0.043 | 0.254 |
| right-delete/resolveLocations/open | 37 | 75.789 | 8.821 | 9.924 | 75.789 | 0.201 | 34.542 |
| right-delete/resolveLocations/toHost | 37 | 70.099 | 8.748 | 9.850 | 70.099 | 0.087 | 30.550 |
| right-delete/resolveLocations/toWorker | 37 | 4.859 | 0.071 | 3.294 | 4.859 | 0.071 | 3.739 |
| right-interactive-delete/readRoleRights/host | 771 | 662.319 | 1.425 | 2.892 | 662.319 | 48.831 | 209.936 |
| right-interactive-delete/readRoleRights/open | 771 | 2263.115 | 6.728 | 19.271 | 2198.699 | 162.594 | 844.532 |
| right-interactive-delete/readRoleRights/toHost | 771 | 1063.854 | 5.003 | 17.387 | 1040.607 | 70.434 | 468.452 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 536.943 | 1.003 | 4.455 | 536.240 | 45.782 | 192.139 |
| right-interactive-delete/resolveLocations/host | 1 | 0.021 | 0.021 | 0.021 | 0.021 | 0.021 | 0.000 |
| right-interactive-delete/resolveLocations/open | 1 | 0.472 | 0.472 | 0.472 | 0.472 | 0.472 | 0.000 |
| right-interactive-delete/resolveLocations/toHost | 1 | 0.397 | 0.397 | 0.397 | 0.397 | 0.397 | 0.000 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.054 | 0.054 | 0.054 | 0.054 | 0.054 | 0.000 |
| right-predefined-data-deletion/readRoleRights/host | 771 | 656.001 | 1.399 | 2.185 | 656.001 | 47.208 | 207.887 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 2307.090 | 9.233 | 27.895 | 2245.884 | 146.278 | 872.352 |
| right-predefined-data-deletion/readRoleRights/toHost | 771 | 1300.440 | 7.794 | 26.523 | 1283.579 | 74.277 | 567.627 |
| right-predefined-data-deletion/readRoleRights/toWorker | 771 | 350.650 | 0.607 | 4.933 | 350.650 | 27.212 | 130.902 |
| right-related-role-consistency/listMetadata/host | 271 | 19.430 | 0.100 | 3.323 | 19.430 | 0.376 | 1.495 |
| right-related-role-consistency/listMetadata/open | 271 | 737.164 | 9.937 | 18.886 | 729.999 | 10.809 | 87.620 |
| right-related-role-consistency/listMetadata/toHost | 271 | 305.561 | 8.375 | 16.650 | 305.477 | 2.085 | 47.303 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 412.173 | 2.134 | 3.112 | 407.798 | 8.348 | 39.016 |
| right-related-role-consistency/readRoleRights/host | 334 | 50.753 | 0.392 | 0.533 | 50.753 | 0.519 | 4.099 |
| right-related-role-consistency/readRoleRights/open | 334 | 5435.901 | 22.491 | 33.766 | 4824.741 | 48.399 | 396.218 |
| right-related-role-consistency/readRoleRights/toHost | 334 | 391.045 | 6.784 | 18.999 | 378.379 | 1.575 | 56.793 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 4994.104 | 17.392 | 20.267 | 4679.545 | 46.318 | 382.548 |
| right-related-role-consistency/resolveLocations/host | 31 | 1.065 | 0.066 | 0.069 | 1.065 | 0.031 | 0.024 |
| right-related-role-consistency/resolveLocations/open | 31 | 139.766 | 13.667 | 13.833 | 139.766 | 0.117 | 10.898 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 112.991 | 11.778 | 13.596 | 112.991 | 0.061 | 10.718 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 25.710 | 3.948 | 4.067 | 25.710 | 0.024 | 0.156 |
| right-subordinate-register-update/readMetadataProperties/host | 1075 | 2257.495 | 8.798 | 29.948 | 2108.412 | 564.305 | 636.368 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 3604.827 | 10.648 | 30.092 | 3222.020 | 580.927 | 990.707 |
| right-subordinate-register-update/readMetadataProperties/toHost | 1075 | 1259.275 | 4.331 | 11.186 | 1217.719 | 58.527 | 407.883 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 88.057 | 0.076 | 9.933 | 87.871 | 6.264 | 14.809 |
| right-subordinate-register-update/readMetadataRelations/host | 116 | 59.947 | 4.564 | 7.874 | 59.947 | 0.794 | 25.684 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 183.605 | 5.581 | 16.476 | 183.605 | 4.754 | 66.759 |
| right-subordinate-register-update/readMetadataRelations/toHost | 116 | 109.880 | 3.428 | 11.918 | 109.880 | 3.486 | 33.350 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 13.777 | 0.120 | 5.434 | 13.777 | 0.474 | 7.725 |
| right-subordinate-register-update/readRoleRights/host | 602 | 485.899 | 1.324 | 1.963 | 485.899 | 50.088 | 181.565 |
| right-subordinate-register-update/readRoleRights/open | 602 | 2848.764 | 7.083 | 29.697 | 2608.645 | 261.084 | 1079.845 |
| right-subordinate-register-update/readRoleRights/toHost | 602 | 662.098 | 3.329 | 26.537 | 628.248 | 45.361 | 323.676 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 1700.766 | 3.565 | 6.285 | 1693.652 | 177.978 | 711.769 |
| virtual-table-filters/readQueryType/host | 1895 | 540.694 | 0.949 | 30.509 | 540.694 | 58.146 | 127.607 |
| virtual-table-filters/readQueryType/open | 1895 | 1414.971 | 2.848 | 30.798 | 1369.356 | 97.391 | 285.559 |
| virtual-table-filters/readQueryType/toHost | 1895 | 727.747 | 1.539 | 13.266 | 705.441 | 34.139 | 135.990 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 146.530 | 0.135 | 8.740 | 146.449 | 5.107 | 26.928 |

## Пакетные чтения

Логические позиции включают попадания в кэш и повторы. Промахи — позиции в отправленных пакетах. Ошибки и отмены считаются по позициям. Открытое ожидание суммируется по конвертам и может перекрываться с работой CPU.

| Вид | Логические | Попадания/повторы | Промахи | Worker → Host | Host → Worker | 1 | 2 | 3+ | Макс. | Ошибки | Отмены | Открыто, мс |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| readQueryTable | 63222 | 55877 | 7345 | 6304 | 6304 | 5599 | 522 | 183 | 26 | 0 | 0 | 11067.303 |
| readMetadataMembers | 2038 | 1001 | 1037 | 857 | 857 | 829 | 8 | 20 | 19 | 0 | 0 | 800.930 |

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
| logical.readMetadataMembers | 2038 |
| logical.readQueryTable | 63222 |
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

Задержка цикла Host p95 / максимум — 25.788 / 477.102 мс. Наблюдаемый пик heap Host / RSS процесса — 2163.019 / 3263.602 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Host · всего 9486, Code Style 2855, датчики 38

| Функция и строка сборки | Сэмплы |
|---|---|
| core/metadata/roleRights:selectRoleRights@655 | 331 |
| sources/freshness/inputGroups:add@15391 | 255 |
| core/metadata/roleRights:<anonymous>@669 | 102 |
| core/store/contracts:pairKey@16240 | 82 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@35711 | 66 |
| sources/metadata/metadataInventory:candidateIdentity@34245 | 66 |
| core/store/results:sameShape@20420 | 62 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@34466 | 51 |
| sources/freshness/inputs:resolve@4737 | 45 |
| sources/metadata/metadataSource:read@38177 | 44 |
| core/store/results:<anonymous>@20438 | 41 |
| sources/metadata/composition/metadataComposition:prepare@34719 | 40 |
| core/metadata/metadataPropertyKeys:itemPath@35190 | 39 |
| execution/engine:checkTarget@16015 | 36 |
| sources/project/projectSource:excludedDirectory@3521 | 34 |
| sources/metadata/metadataObjectSource:members@36598 | 29 |
| cache/internal:getOrCreate@4484 | 29 |
| sources/bsl/bslSource:walk2@25886 | 28 |
| sources/metadata/composition/metadataComposition:readGroup@34805 | 27 |
| core/store/freshness:sequence@18997 | 26 |
| sources/project/projectSource:<anonymous>@3617 | 26 |
| sources/metadata/composition/metadataComposition:lookup@34559 | 25 |
| analysis/metadata/resolveTypes:visit2@10768 | 25 |
| core/store/resultCoverage:unitKey@20193 | 24 |
| core/store/results:prepare@20582 | 24 |

### Worker1 · всего 9574, Code Style 2869, датчики 7

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 301 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 275 |
| core/freezeSnapshot:freezeSnapshot@4113 | 244 |
| ruleApi/roleRightsResult:rightKey@9751 | 192 |
| ruleApi/metadataApi:remember@10056 | 170 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 129 |
| analysis/bsl/tokenize:tokenize@4155 | 106 |
| analysis/bsl/tokenize:emit@4161 | 104 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 74 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 53 |
| workers/workerTransport:post@11743 | 46 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 45 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 45 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 38 |
| ruleApi/roleRightsResult:candidateKey@9748 | 37 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 35 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 34 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 29 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 29 |
| execution/targetRunner:runTarget@10448 | 27 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 26 |
| execution/normalizeIssues:normalizeIssues@10343 | 24 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 23 |
| cache/internal:getOrCreate@4459 | 20 |

### Worker2 · всего 9599, Code Style 2840, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 321 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 249 |
| ruleApi/metadataApi:remember@10056 | 225 |
| core/freezeSnapshot:freezeSnapshot@4113 | 209 |
| ruleApi/roleRightsResult:rightKey@9751 | 159 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 117 |
| analysis/bsl/tokenize:tokenize@4155 | 109 |
| analysis/bsl/tokenize:emit@4161 | 87 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 65 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 54 |
| workers/workerTransport:post@11743 | 52 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 46 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 43 |
| ruleApi/roleRightsResult:candidateKey@9748 | 42 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 37 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 33 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 32 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 30 |
| execution/normalizeIssues:normalizeIssues@10343 | 28 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 23 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8280 | 22 |
| analysis/sdbl/queryMetadata:remember@6558 | 20 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 20 |
| execution/targetRunner:runTarget@10448 | 18 |

### Worker3 · всего 9544, Code Style 2704, датчики 14

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 287 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 241 |
| core/freezeSnapshot:freezeSnapshot@4113 | 209 |
| ruleApi/metadataApi:remember@10056 | 205 |
| ruleApi/roleRightsResult:rightKey@9751 | 180 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 139 |
| analysis/bsl/tokenize:tokenize@4155 | 125 |
| analysis/bsl/tokenize:emit@4161 | 81 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 66 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 56 |
| workers/workerTransport:post@11743 | 48 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 46 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 46 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 39 |
| execution/targetRunner:runTarget@10448 | 36 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 35 |
| ruleApi/roleRightsResult:candidateKey@9748 | 32 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 29 |
| execution/targetRunner:assertActive@10554 | 24 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 22 |
| execution/normalizeIssues:normalizeIssues@10343 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 21 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 20 |
| analysis/sdbl/queryMetadata:remember@6558 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:canProvide@8144 | 18 |

### Worker4 · всего 9545, Code Style 2747, датчики 13

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 300 |
| workers/workerTransport:get isCancellationRequested@11712 | 296 |
| core/freezeSnapshot:freezeSnapshot@4113 | 210 |
| ruleApi/metadataApi:remember@10056 | 185 |
| ruleApi/roleRightsResult:rightKey@9751 | 176 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 135 |
| analysis/bsl/tokenize:tokenize@4155 | 101 |
| analysis/bsl/tokenize:emit@4161 | 81 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 65 |
| workers/workerTransport:post@11743 | 60 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 47 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 46 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 45 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 44 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 40 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 38 |
| execution/normalizeIssues:normalizeIssues@10343 | 32 |
| ruleApi/roleRightsResult:candidateKey@9748 | 31 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 26 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 23 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 22 |
| cache/internal:getOrCreate@4459 | 21 |
| analysis/bsl/analyzeBsl:parseBodies@4300 | 21 |
| execution/targetRunner:runTarget@10448 | 19 |
| execution/targetRunner:assertActive@10554 | 19 |
