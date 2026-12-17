# Горячий профиль УТ · detailed

Полный анализ — **55.402 с**. События commit с непустыми issueBuckets не было.
54,756 с в #74 — ориентир. По этим двум запускам нельзя измерить накладные расходы датчиков.

Полный прогрев в том же процессе исключён из измерения. Сверка SHA-256 пар и замечаний с прогревом — совпадение.

## Где проверить возможность ускорения

- **request.toHost** — 56487 вызовов, объединение 18.824 с. Пересечение с внешними вызовами 2.044 с, с перечислением 5.744 с. Проверить задержку обработчика и размер передаваемых ответов.
- **enumerate.bsl.next** — 542 вызовов, объединение 15.273 с. Пересечение с внешними вызовами 2.427 с. Проверить влияние заполнения очереди на доступность следующих порций.
- **worker.result** — 12276 вызовов, объединение 8.959 с. Пересечение с внешними вызовами 1.607 с, с перечислением 3.066 с. Проверить размер результата и стоимость его восстановления.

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

Пары — побайтное совпадение с #74. SHA-256 · `051ace23c74497cdd22bb1afe90fd1b4a72856e615c396ac0ef67ad94150eb52`

Замечания — побайтное совпадение с #74. SHA-256 · `05df49a20190c295316d67c2051d9c7b231d25d342dd1861ea6e6f69f3c77741`

## Условия

2026-12-17T11:38:34.751Z · ut74 · SHA `4908967812ab3e134643a56fb7bfc8a006e7fa21`

Стенд `04a949497cc354acdeb58132132ef7293190fd7641601e5c3c91111de6a421cc`

Правила `fa2e5481f39fe30d81b290a7f735afaf13f2c39d28e6e8adc2920a39ea13315f`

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
| batch | 380.000 |
| assignment | 383.166 |
| inventory | 54785.861 |
| lastResult | 54856.510 |
| tail | 545.961 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 3353.913 | 160.157 | 2638.900 | 0.000 |
| 1 | 2650.137 | 594.262 | 2449.613 | 0.000 |
| 2 | 2285.894 | 589.270 | 1784.947 | 0.000 |
| 3 | 8281.322 | 1259.282 | 2766.811 | 0.000 |
| 4 | 38831.207 | 3315.030 | 7478.330 | 2846.902 |

Сумма интервалов — 55402.472 мс. Есть свободный запущенный Worker с готовой работой — 7760.457 мс, без неё — 8810.808 мс. У всех открыты запросы к Host — 2846.902 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 5918.001 мс, шаги перечисления — 17118.601 мс, их пересечение — 2427.267 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 354.787 | 0.158 | 5.155 | 349.125 | 30.491 | 70.920 |
| bsl.read | 8651 | 877.739 | 0.160 | 2.573 | 817.764 | 82.918 | 147.703 |
| enumerate.bsl.next | 542 | 15273.315 | 124.668 | 580.346 | 15273.315 | 2427.267 | 15273.315 |
| enumerate.metadata | 1 | 2222.926 | 2222.926 | 2222.926 | 2222.926 | 0.000 | 2222.926 |
| external.metadata | 4746 | 4292.342 | 2.260 | 11.923 | 3273.740 | 3273.740 | 1806.713 |
| external.query | 98 | 2956.794 | 63.252 | 204.016 | 2688.264 | 2688.264 | 645.273 |
| members.common | 16287 | 333.946 | 0.030 | 1.167 | 333.859 | 33.127 | 92.398 |
| members.fieldsAndConflicts | 17045 | 527.562 | 0.079 | 0.439 | 527.562 | 52.429 | 126.490 |
| members.projectMembers | 17045 | 4470.773 | 0.166 | 208.638 | 4026.948 | 2879.949 | 1146.542 |
| members.readGroup | 17045 | 1231.706 | 0.015 | 14.647 | 1098.406 | 367.873 | 349.567 |
| prepare | 12276 | 13099.031 | 4.738 | 17.202 | 4777.898 | 2293.771 | 2481.643 |
| query.cached | 10931 | 106.727 | 0.014 | 0.081 | 106.601 | 7.560 | 24.129 |
| query.composeQueryTables | 3535 | 944.236 | 0.372 | 64.019 | 922.940 | 304.434 | 202.004 |
| query.fieldType | 16703 | 2807.903 | 0.220 | 292.210 | 2226.287 | 271.868 | 453.752 |
| query.readLayer | 11030 | 3674.796 | 0.077 | 206.973 | 3349.576 | 2713.119 | 815.806 |
| query.resolveTypes | 651 | 48.914 | 0.165 | 0.410 | 48.914 | 4.047 | 9.805 |
| queue.ready | 12276 | 164901.100 | 54.199 | 1923.203 | 45583.998 | 4360.392 | 8442.112 |
| queue.run | 19434 | 123002.153 | 19.024 | 1908.021 | 24986.379 | 3328.416 | 9343.537 |
| request.host | 56487 | 27646.642 | 0.936 | 1898.984 | 19130.740 | 4196.997 | 6460.982 |
| request.open | 56487 | 66080.123 | 3.568 | 1901.469 | 36619.908 | 5086.563 | 10712.031 |
| request.toHost | 56487 | 26206.915 | 1.913 | 42.217 | 18823.585 | 2043.998 | 5743.662 |
| request.toWorker | 56487 | 12226.566 | 0.591 | 19.073 | 11626.427 | 630.084 | 2164.279 |
| rights.cached | 935 | 10.900 | 0.018 | 0.078 | 10.900 | 0.519 | 3.006 |
| rights.compose | 2 | 15.104 | 14.158 | 14.158 | 15.104 | 0.291 | 15.104 |
| rights.extensionObjects | 1 | 0.240 | 0.240 | 0.240 | 0.240 | 0.000 | 0.240 |
| rights.filter | 935 | 52.357 | 0.101 | 7.771 | 52.357 | 3.458 | 15.782 |
| rights.read | 935 | 118.737 | 0.162 | 14.764 | 118.737 | 6.377 | 45.663 |
| rule.alignment | 8651 | 11983.426 | 5.867 | 215.615 | 9988.365 | 981.300 | 1800.025 |
| rule.block-blank-lines | 8651 | 972.552 | 0.404 | 14.587 | 956.572 | 93.552 | 185.726 |
| rule.bsp-predefined-values | 8651 | 2754.043 | 1.339 | 23.356 | 2622.707 | 336.496 | 500.395 |
| rule.bsp-user-messages | 8651 | 2708.345 | 1.363 | 31.918 | 2605.505 | 283.659 | 469.520 |
| rule.common-module-type | 1627 | 1467.354 | 1.750 | 11.253 | 1090.110 | 595.411 | 769.012 |
| rule.db-object-anyref-type | 1227 | 164.232 | 0.374 | 2.282 | 149.395 | 80.425 | 105.109 |
| rule.db-object-ref-non-ref-type | 1227 | 119.491 | 0.313 | 2.118 | 113.059 | 62.762 | 79.443 |
| rule.method-description | 8651 | 2902.689 | 1.433 | 35.101 | 2783.789 | 223.141 | 472.486 |
| rule.query-ambiguous-field | 8651 | 40346.754 | 14.919 | 1932.803 | 24797.030 | 1886.963 | 6532.126 |
| rule.query-composite-reference-field-coverage | 8651 | 11280.271 | 3.449 | 300.496 | 9204.771 | 876.071 | 1543.082 |
| rule.read-attributes-by-reference | 8651 | 37137.227 | 19.556 | 1901.591 | 26620.787 | 4052.082 | 8070.625 |
| rule.right-delete | 771 | 2721.124 | 5.752 | 23.492 | 2604.323 | 161.984 | 954.862 |
| rule.right-interactive-delete | 771 | 2739.325 | 6.935 | 23.172 | 2599.084 | 167.942 | 984.077 |
| rule.right-predefined-data-deletion | 771 | 3114.909 | 7.204 | 26.441 | 2961.701 | 207.647 | 1100.348 |
| rule.right-related-role-consistency | 271 | 31537.936 | 198.520 | 209.361 | 10230.087 | 250.565 | 388.644 |
| rule.right-subordinate-register-update | 771 | 9473.802 | 17.660 | 2474.323 | 6034.361 | 575.664 | 1817.014 |
| rule.temp-table-index | 8651 | 3732.878 | 1.553 | 64.277 | 3490.977 | 249.466 | 614.192 |
| rule.virtual-table-filters | 8651 | 8037.596 | 3.185 | 171.149 | 7100.333 | 516.929 | 1265.431 |
| source.listMetadata | 271 | 17.253 | 0.084 | 3.200 | 17.253 | 0.181 | 3.981 |
| source.readCommonModuleFlags | 358 | 513.119 | 2.805 | 10.058 | 493.417 | 159.223 | 95.501 |
| source.readConfiguration | 1627 | 9.427 | 0.006 | 3.144 | 9.427 | 5.051 | 7.600 |
| source.readMetadataMembers | 17045 | 8142.940 | 0.444 | 209.164 | 7295.064 | 3294.216 | 2061.555 |
| source.readMetadataOwner | 2744 | 2320.882 | 0.214 | 1898.893 | 2320.593 | 52.450 | 1939.292 |
| source.readMetadataProperties | 1075 | 2093.597 | 8.528 | 18.637 | 1967.892 | 537.877 | 646.841 |
| source.readMetadataRelations | 116 | 58.704 | 4.545 | 6.403 | 58.704 | 0.825 | 12.343 |
| source.readQueryTable | 12120 | 8391.001 | 0.480 | 1896.065 | 4604.654 | 211.179 | 2452.930 |
| source.readQueryType | 16703 | 3046.540 | 0.238 | 292.228 | 2464.287 | 289.699 | 492.046 |
| source.readRoleRights | 3247 | 2563.080 | 1.326 | 16.395 | 2562.715 | 176.177 | 821.291 |
| source.resolveLocations | 69 | 1.096 | 0.032 | 0.054 | 1.096 | 0.023 | 0.217 |
| source.resolveMetadataType | 1112 | 106.199 | 0.157 | 0.530 | 106.199 | 11.352 | 24.844 |
| store.apply | 18891 | 196.345 | 0.019 | 0.801 | 196.345 | 28.671 | 86.054 |
| store.assessInputs | 18891 | 3599.360 | 0.318 | 7.842 | 3599.360 | 536.641 | 1862.438 |
| store.commitMetadata | 10240 | 2916.830 | 0.419 | 12.390 | 2916.830 | 578.198 | 2309.221 |
| store.commitTarget | 8651 | 4029.730 | 1.058 | 13.545 | 4029.730 | 385.403 | 966.409 |
| store.publish | 18891 | 9.051 | 0.001 | 0.115 | 9.051 | 1.290 | 4.122 |
| store.reconcileFull | 2 | 103.989 | 55.983 | 55.983 | 103.989 | 0.000 | 48.007 |
| worker.assigned | 12276 | 187390.716 | 56.208 | 2521.773 | 52048.559 | 5757.844 | 14479.701 |
| worker.delivery | 12276 | 1366.035 | 0.175 | 14.603 | 1254.902 | 231.166 | 383.364 |
| worker.dispatch | 12276 | 107.084 | 0.015 | 0.093 | 107.084 | 18.388 | 25.900 |
| worker.execute | 12276 | 175050.761 | 54.402 | 2512.315 | 51247.355 | 5393.142 | 13825.614 |
| worker.restore | 12276 | 213.806 | 0.038 | 1.289 | 213.806 | 30.408 | 60.021 |
| worker.result | 12276 | 10653.030 | 2.740 | 38.802 | 8958.536 | 1606.749 | 3066.243 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/host | 265 | 391.452 | 2.967 | 10.065 | 375.058 | 123.665 | 77.654 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 621.555 | 8.470 | 22.957 | 578.991 | 130.670 | 116.642 |
| bsp-predefined-values/readCommonModuleFlags/toHost | 265 | 158.183 | 2.609 | 16.625 | 151.532 | 9.550 | 33.190 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 71.920 | 1.793 | 8.352 | 71.889 | 6.148 | 11.039 |
| bsp-user-messages/readCommonModuleFlags/host | 93 | 124.778 | 2.423 | 4.239 | 124.778 | 38.159 | 18.426 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 218.256 | 6.553 | 20.491 | 218.256 | 43.117 | 26.824 |
| bsp-user-messages/readCommonModuleFlags/toHost | 93 | 59.234 | 2.963 | 18.915 | 59.234 | 4.213 | 3.141 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 34.244 | 3.217 | 6.640 | 34.244 | 0.745 | 5.258 |
| common-module-type/readConfiguration/host | 1627 | 18.392 | 0.013 | 3.150 | 18.392 | 10.056 | 14.056 |
| common-module-type/readConfiguration/open | 1627 | 1398.591 | 1.713 | 11.175 | 1045.585 | 569.713 | 740.771 |
| common-module-type/readConfiguration/toHost | 1627 | 1342.283 | 1.681 | 11.109 | 1006.312 | 549.255 | 714.694 |
| common-module-type/readConfiguration/toWorker | 1627 | 37.917 | 0.049 | 0.410 | 37.431 | 20.097 | 26.523 |
| query-ambiguous-field/readQueryTable/host | 12112 | 8467.846 | 0.488 | 1896.102 | 4681.398 | 217.635 | 2470.866 |
| query-ambiguous-field/readQueryTable/open | 12112 | 14758.341 | 1.993 | 1898.028 | 9860.969 | 658.316 | 3674.361 |
| query-ambiguous-field/readQueryTable/toHost | 12112 | 4984.324 | 1.495 | 19.385 | 4510.429 | 379.039 | 1044.389 |
| query-ambiguous-field/readQueryTable/toWorker | 12112 | 1306.171 | 0.193 | 7.701 | 1298.950 | 84.087 | 301.833 |
| query-ambiguous-field/readQueryType/host | 4579 | 787.095 | 0.297 | 7.027 | 786.692 | 45.550 | 176.116 |
| query-ambiguous-field/readQueryType/open | 4579 | 2707.706 | 1.841 | 13.841 | 2461.683 | 121.619 | 491.080 |
| query-ambiguous-field/readQueryType/toHost | 4579 | 1596.551 | 1.302 | 13.648 | 1456.234 | 61.707 | 272.166 |
| query-ambiguous-field/readQueryType/toWorker | 4579 | 324.061 | 0.086 | 9.042 | 310.080 | 16.273 | 59.168 |
| query-composite-reference-field-coverage/readQueryTable/host | 8 | 2.838 | 0.681 | 0.681 | 2.838 | 0.000 | 0.681 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 31.679 | 26.578 | 26.578 | 31.679 | 0.000 | 0.960 |
| query-composite-reference-field-coverage/readQueryTable/toHost | 8 | 27.610 | 25.663 | 25.663 | 27.610 | 0.000 | 0.062 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 1.230 | 0.274 | 0.274 | 1.230 | 0.000 | 0.217 |
| query-composite-reference-field-coverage/readQueryType/host | 10229 | 1849.558 | 0.198 | 292.240 | 1281.529 | 212.931 | 225.822 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 5290.709 | 1.213 | 293.196 | 4382.305 | 418.263 | 764.164 |
| query-composite-reference-field-coverage/readQueryType/toHost | 10229 | 2830.045 | 0.963 | 42.217 | 2677.407 | 181.502 | 490.249 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10229 | 611.106 | 0.071 | 11.500 | 605.541 | 41.183 | 84.741 |
| read-attributes-by-reference/readMetadataMembers/host | 17045 | 8247.944 | 0.451 | 209.173 | 7390.049 | 3298.038 | 2088.231 |
| read-attributes-by-reference/readMetadataMembers/open | 17045 | 16218.778 | 2.560 | 209.977 | 13090.000 | 3687.803 | 3907.592 |
| read-attributes-by-reference/readMetadataMembers/toHost | 17045 | 7007.238 | 1.796 | 27.441 | 6045.103 | 700.032 | 2052.194 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 17045 | 963.596 | 0.077 | 9.208 | 952.217 | 91.485 | 249.415 |
| read-attributes-by-reference/readMetadataOwner/host | 2744 | 2337.039 | 0.223 | 1898.984 | 2336.735 | 54.406 | 1942.948 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 4173.737 | 2.448 | 1901.469 | 3964.634 | 263.399 | 2314.988 |
| read-attributes-by-reference/readMetadataOwner/toHost | 2744 | 1690.802 | 2.119 | 28.637 | 1557.150 | 190.135 | 343.792 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 145.896 | 0.062 | 10.379 | 145.872 | 24.398 | 43.272 |
| read-attributes-by-reference/resolveMetadataType/host | 1112 | 116.763 | 0.169 | 0.543 | 116.763 | 12.441 | 27.303 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 835.483 | 2.454 | 22.990 | 828.013 | 69.929 | 177.800 |
| read-attributes-by-reference/resolveMetadataType/toHost | 1112 | 591.243 | 1.942 | 22.763 | 587.455 | 52.604 | 135.381 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 127.476 | 0.075 | 12.664 | 127.476 | 5.301 | 15.411 |
| right-delete/readRoleRights/host | 769 | 862.851 | 1.531 | 16.409 | 862.484 | 53.606 | 281.521 |
| right-delete/readRoleRights/open | 769 | 2101.841 | 4.829 | 22.533 | 2027.161 | 124.769 | 753.942 |
| right-delete/readRoleRights/toHost | 769 | 709.991 | 3.055 | 20.977 | 683.865 | 39.482 | 316.160 |
| right-delete/readRoleRights/toWorker | 769 | 529.000 | 0.901 | 5.175 | 529.000 | 33.624 | 182.112 |
| right-delete/resolveLocations/host | 37 | 0.871 | 0.049 | 0.066 | 0.871 | 0.038 | 0.271 |
| right-delete/resolveLocations/open | 37 | 54.060 | 8.828 | 10.404 | 53.970 | 0.547 | 24.247 |
| right-delete/resolveLocations/toHost | 37 | 51.305 | 8.720 | 10.322 | 51.285 | 0.430 | 23.578 |
| right-delete/resolveLocations/toWorker | 37 | 1.883 | 0.086 | 0.188 | 1.883 | 0.079 | 0.468 |
| right-interactive-delete/readRoleRights/host | 771 | 627.341 | 1.316 | 2.494 | 627.341 | 40.832 | 185.737 |
| right-interactive-delete/readRoleRights/open | 771 | 2164.184 | 6.087 | 22.412 | 2078.665 | 131.838 | 816.172 |
| right-interactive-delete/readRoleRights/toHost | 771 | 1012.465 | 4.539 | 20.701 | 979.986 | 53.773 | 484.901 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 524.378 | 0.946 | 3.555 | 524.378 | 38.873 | 180.185 |
| right-interactive-delete/resolveLocations/host | 1 | 0.017 | 0.017 | 0.017 | 0.017 | 0.000 | 0.000 |
| right-interactive-delete/resolveLocations/open | 1 | 0.562 | 0.562 | 0.562 | 0.562 | 0.083 | 0.000 |
| right-interactive-delete/resolveLocations/toHost | 1 | 0.497 | 0.497 | 0.497 | 0.497 | 0.083 | 0.000 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.048 | 0.048 | 0.048 | 0.048 | 0.000 | 0.000 |
| right-predefined-data-deletion/readRoleRights/host | 771 | 598.535 | 1.229 | 1.940 | 598.535 | 42.224 | 185.788 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 1990.820 | 5.745 | 24.113 | 1951.082 | 133.302 | 778.815 |
| right-predefined-data-deletion/readRoleRights/toHost | 771 | 1042.407 | 4.584 | 22.652 | 1035.591 | 68.046 | 498.007 |
| right-predefined-data-deletion/readRoleRights/toWorker | 771 | 349.878 | 0.612 | 3.356 | 349.878 | 25.454 | 120.106 |
| right-related-role-consistency/listMetadata/host | 271 | 20.469 | 0.106 | 3.210 | 20.469 | 0.226 | 4.198 |
| right-related-role-consistency/listMetadata/open | 271 | 656.909 | 9.157 | 19.305 | 646.890 | 16.127 | 40.056 |
| right-related-role-consistency/listMetadata/toHost | 271 | 241.187 | 7.552 | 17.903 | 233.530 | 7.666 | 8.713 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 395.252 | 2.051 | 3.162 | 394.812 | 8.235 | 27.319 |
| right-related-role-consistency/readRoleRights/host | 334 | 47.792 | 0.328 | 0.443 | 47.792 | 0.729 | 0.846 |
| right-related-role-consistency/readRoleRights/open | 334 | 5153.843 | 18.713 | 25.644 | 4879.595 | 91.975 | 188.274 |
| right-related-role-consistency/readRoleRights/toHost | 334 | 209.405 | 3.426 | 10.914 | 208.199 | 1.369 | 14.819 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 4896.646 | 16.850 | 19.073 | 4750.076 | 89.877 | 180.908 |
| right-related-role-consistency/resolveLocations/host | 31 | 1.005 | 0.063 | 0.064 | 1.005 | 0.000 | 0.052 |
| right-related-role-consistency/resolveLocations/open | 31 | 78.477 | 8.741 | 12.941 | 78.477 | 0.000 | 0.818 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 73.915 | 8.645 | 12.821 | 73.915 | 0.000 | 0.235 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 3.557 | 0.699 | 0.861 | 3.557 | 0.000 | 0.531 |
| right-subordinate-register-update/readMetadataProperties/host | 1075 | 2105.759 | 8.539 | 18.656 | 1977.849 | 538.029 | 649.274 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 3294.281 | 10.412 | 25.463 | 2972.348 | 551.517 | 980.447 |
| right-subordinate-register-update/readMetadataProperties/toHost | 1075 | 1122.323 | 4.017 | 10.960 | 1072.073 | 47.578 | 342.404 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 66.199 | 0.075 | 6.257 | 66.034 | 4.049 | 12.932 |
| right-subordinate-register-update/readMetadataRelations/host | 116 | 59.733 | 4.559 | 6.419 | 59.733 | 0.897 | 12.672 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 217.675 | 6.297 | 13.675 | 217.675 | 6.270 | 76.613 |
| right-subordinate-register-update/readMetadataRelations/toHost | 116 | 149.122 | 4.576 | 9.008 | 149.122 | 4.702 | 60.984 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 8.819 | 0.112 | 0.256 | 8.819 | 0.671 | 2.957 |
| right-subordinate-register-update/readRoleRights/host | 602 | 459.521 | 1.306 | 1.874 | 459.521 | 40.967 | 177.773 |
| right-subordinate-register-update/readRoleRights/open | 602 | 2750.529 | 6.837 | 22.358 | 2499.506 | 215.599 | 1047.624 |
| right-subordinate-register-update/readRoleRights/toHost | 602 | 589.211 | 3.086 | 18.492 | 567.245 | 41.880 | 302.213 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 1701.797 | 3.548 | 5.006 | 1689.704 | 148.572 | 712.542 |
| virtual-table-filters/readQueryType/host | 1895 | 519.042 | 0.954 | 15.758 | 519.042 | 44.726 | 115.084 |
| virtual-table-filters/readQueryType/open | 1895 | 1362.107 | 2.584 | 19.430 | 1329.715 | 73.628 | 268.912 |
| virtual-table-filters/readQueryType/toHost | 1895 | 717.574 | 1.298 | 18.703 | 708.992 | 22.942 | 131.706 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 125.492 | 0.133 | 4.123 | 125.387 | 5.960 | 24.218 |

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
| rights.bypass | 0 |
| rights.cached | 935 |
| rights.extensionIndex | 1 |
| rights.first | 1 |
| rights.loader | 0 |
| rights.reuse | 933 |
| rights.shared | 0 |

## CPU и память

Задержка цикла Host p95 / максимум — 27.509 / 466.354 мс. Наблюдаемый пик heap Host / RSS процесса — 2166.593 / 3244.367 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Host · всего 9716, Code Style 2858, датчики 43

| Функция и строка сборки | Сэмплы |
|---|---|
| core/metadata/roleRights:selectRoleRights@654 | 299 |
| sources/freshness/inputGroups:add@15002 | 266 |
| core/metadata/roleRights:<anonymous>@668 | 98 |
| core/store/contracts:pairKey@15843 | 95 |
| sources/metadata/metadataInventory:candidateIdentity@33848 | 81 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@35314 | 68 |
| sources/metadata/composition/metadataComposition:prepare@34322 | 51 |
| core/metadata/metadataPropertyKeys:itemPath@34793 | 47 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@34069 | 46 |
| sources/freshness/inputs:resolve@4724 | 44 |
| cache/internal:getOrCreate@4471 | 36 |
| sources/metadata/metadataSource:read@37787 | 34 |
| execution/engine:checkTarget@15618 | 34 |
| sources/project/projectSource:excludedDirectory@3508 | 32 |
| core/store/results:sameShape@20023 | 32 |
| core/settings:effectiveRule@4100 | 31 |
| core/store/results:<anonymous>@20041 | 31 |
| core/store/results:ownIssues@20062 | 30 |
| sources/bsl/bslSource:walk2@25489 | 28 |
| sources/metadata/metadataObjectSource:members@36209 | 27 |
| sources/metadata/metadataObjectSource:<anonymous>@36230 | 26 |
| sources/metadata/composition/metadataComposition:lookup@34162 | 25 |
| sources/metadata/composition/metadataComposition:readGroup@34408 | 24 |
| sources/freshness/inputGroups:reader@15016 | 23 |
| core/store/resultCoverage:unitKey@19796 | 22 |

### Worker1 · всего 9770, Code Style 3091, датчики 7

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRights@9448 | 546 |
| workers/workerTransport:get isCancellationRequested@11394 | 418 |
| ruleApi/roleRightsResult:rightKey@9483 | 259 |
| core/freezeSnapshot:freezeSnapshot@4113 | 192 |
| ruleApi/metadataApi:remember@9785 | 188 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 137 |
| analysis/bsl/tokenize:emit@4161 | 100 |
| analysis/bsl/tokenize:tokenize@4155 | 100 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 45 |
| workers/workerTransport:post@11425 | 45 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 42 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 42 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 39 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 28 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 27 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 26 |
| execution/targetRunner:runTarget@10131 | 26 |
| execution/normalizeIssues:normalizeIssues@10026 | 26 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@7970 | 22 |
| execution/targetRunner:assertActive@10237 | 21 |
| analysis/sdbl/queryMetadata:remember@6426 | 20 |
| execution/targetRunner:checkCancellation@10242 | 20 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8262 | 19 |
| cache/internal:getOrCreate@4459 | 19 |
| analysis/sdbl/syntax/extractQueryLiterals:sourcePosition@5579 | 19 |

### Worker2 · всего 9805, Code Style 3167, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRights@9448 | 528 |
| workers/workerTransport:get isCancellationRequested@11394 | 436 |
| ruleApi/roleRightsResult:rightKey@9483 | 310 |
| core/freezeSnapshot:freezeSnapshot@4113 | 210 |
| ruleApi/metadataApi:remember@9785 | 180 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 139 |
| analysis/bsl/tokenize:tokenize@4155 | 103 |
| analysis/bsl/tokenize:emit@4161 | 91 |
| workers/workerTransport:post@11425 | 55 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 49 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 48 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 36 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 36 |
| execution/normalizeIssues:normalizeIssues@10026 | 32 |
| execution/targetRunner:runTarget@10131 | 31 |
| execution/targetRunner:assertActive@10237 | 27 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8262 | 26 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 25 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 23 |
| analysis/sdbl/syntax/extractQueryLiterals:sourcePosition@5579 | 22 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@7970 | 19 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 19 |
| analysis/sdbl/queryMetadata:remember@6426 | 19 |
| execution/targetRunner:checkCancellation@10242 | 18 |
| core/stableIdentity:<anonymous>@9266 | 16 |

### Worker3 · всего 9778, Code Style 3040, датчики 5

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRights@9448 | 497 |
| workers/workerTransport:get isCancellationRequested@11394 | 430 |
| core/freezeSnapshot:freezeSnapshot@4113 | 251 |
| ruleApi/roleRightsResult:rightKey@9483 | 240 |
| ruleApi/metadataApi:remember@9785 | 217 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 124 |
| analysis/bsl/tokenize:emit@4161 | 85 |
| analysis/bsl/tokenize:tokenize@4155 | 79 |
| workers/workerTransport:post@11425 | 49 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 47 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 45 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 39 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 36 |
| execution/targetRunner:assertActive@10237 | 33 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 32 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 30 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@7970 | 29 |
| execution/targetRunner:runTarget@10131 | 23 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 23 |
| analysis/sdbl/values/queryFieldPath:coverage@6225 | 22 |
| execution/normalizeIssues:normalizeIssues@10026 | 21 |
| analysis/sdbl/queryMetadata:remember@6426 | 17 |
| analysis/bsl/analyzeBsl:parseBodies@4300 | 17 |
| analysis/sdbl/values/queryFieldPath:include@6291 | 17 |
| execution/targetRunner:checkCancellation@10242 | 15 |

### Worker4 · всего 9854, Code Style 3129, датчики 9

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRights@9448 | 511 |
| workers/workerTransport:get isCancellationRequested@11394 | 389 |
| ruleApi/roleRightsResult:rightKey@9483 | 270 |
| core/freezeSnapshot:freezeSnapshot@4113 | 210 |
| ruleApi/metadataApi:remember@9785 | 206 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 110 |
| analysis/bsl/tokenize:tokenize@4155 | 94 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8446 | 79 |
| analysis/bsl/tokenize:emit@4161 | 67 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7727 | 51 |
| workers/workerTransport:post@11425 | 45 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6468 | 39 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7645 | 36 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8812 | 36 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 36 |
| execution/normalizeIssues:normalizeIssues@10026 | 35 |
| execution/targetRunner:assertActive@10237 | 32 |
| execution/targetRunner:runTarget@10131 | 27 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7662 | 27 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8262 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@7970 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8105 | 20 |
| ruleApi/metadataApiMembers:readOwner@9288 | 19 |
| analysis/sdbl/queryMetadata:remember@6426 | 17 |
| cache/internal:getOrCreate@4459 | 17 |
