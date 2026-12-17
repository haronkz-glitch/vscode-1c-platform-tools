# Горячий профиль УТ · detailed

Полный анализ — **48.163 с**. События commit с непустыми issueBuckets не было.
54,756 с в #74 — ориентир. По этим двум запускам нельзя измерить накладные расходы датчиков.

Полный прогрев в том же процессе исключён из измерения. Сверка SHA-256 пар и замечаний с прогревом — совпадение.

## Где проверить возможность ускорения

- **enumerate.bsl.next** — 542 вызовов, объединение 47.472 с. Пересечение с внешними вызовами 9.775 с. Проверить влияние заполнения очереди на доступность следующих порций.
- **request.toHost** — 55266 вызовов, объединение 35.481 с. Пересечение с внешними вызовами 6.762 с, с перечислением 35.379 с. Проверить задержку обработчика и размер передаваемых ответов.
- **worker.result** — 12276 вызовов, объединение 21.269 с. Пересечение с внешними вызовами 5.192 с, с перечислением 21.238 с. Проверить размер результата и стоимость его восстановления.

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

2026-12-17T19:39:20.309Z · ut74 · SHA `b22c168cffee2fdc437a6acc08d726ed65bb1aec`

Стенд `413f02fe90ab420e671874293f15f5a6b8fc863d103b5b56cebaa0116bd7fdfa`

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

## Общая шкала

Отметки от начала scanProject в мс. tail — длительность от последнего результата до конца.

| Отметка | мс |
|---|---|
| assignment | 387.076 |
| batch | 385.437 |
| inventory | 47502.811 |
| lastResult | 47625.995 |
| tail | 536.526 |

| Назначено Worker | мс | с внешними вызовами | с перечислением | у всех открыты запросы |
|---|---|---|---|---|
| 0 | 1338.617 | 74.206 | 798.575 | 0.000 |
| 1 | 1052.406 | 172.119 | 1016.916 | 0.000 |
| 2 | 1324.795 | 648.097 | 1318.907 | 0.000 |
| 3 | 1692.023 | 742.528 | 1666.013 | 0.000 |
| 4 | 1622.895 | 414.062 | 1611.966 | 0.000 |
| 5 | 1639.799 | 514.989 | 1633.929 | 0.000 |
| 6 | 1223.256 | 542.886 | 1217.086 | 0.000 |
| 7 | 1497.496 | 583.197 | 1480.389 | 0.000 |
| 8 | 36771.235 | 6087.278 | 36730.387 | 2747.203 |

Сумма интервалов — 48162.521 мс. Есть свободный запущенный Worker с готовой работой — 296.336 мс, без неё — 11094.950 мс. У всех открыты запросы к Host — 2747.203 мс. Открытый запрос не доказывает простой.

Внешние вызовы — 9779.363 мс, шаги перечисления — 47474.167 мс, их пересечение — 9774.631 мс. Ожидание шага перечисления включает другую работу и не равно времени диска.

## Операции, мс

Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsl.decode | 8651 | 414.002 | 0.186 | 5.893 | 409.846 | 70.057 | 409.509 |
| bsl.read | 8651 | 996.327 | 0.180 | 2.921 | 990.610 | 179.623 | 989.609 |
| enumerate.bsl.next | 542 | 47472.011 | 282.568 | 3287.179 | 47472.011 | 9774.631 | 47472.011 |
| enumerate.metadata | 1 | 2331.673 | 2331.673 | 2331.673 | 2331.673 | 0.000 | 2331.673 |
| external.metadata | 4746 | 11495.904 | 5.252 | 427.498 | 6349.673 | 6349.673 | 6348.078 |
| external.query | 98 | 5849.523 | 153.913 | 431.676 | 4100.809 | 4100.809 | 4097.469 |
| members.common | 16287 | 443.974 | 0.037 | 7.925 | 396.693 | 80.716 | 393.496 |
| members.fieldsAndConflicts | 17045 | 650.671 | 0.098 | 0.497 | 650.671 | 122.716 | 642.854 |
| members.projectMembers | 17045 | 8126.138 | 0.203 | 436.402 | 5921.626 | 4468.701 | 5909.710 |
| members.readGroup | 17045 | 4014.947 | 0.030 | 84.641 | 3056.751 | 1195.138 | 3054.041 |
| prepare | 12276 | 30294.824 | 9.128 | 854.089 | 6966.764 | 3932.777 | 6964.824 |
| query.cached | 10929 | 143.102 | 0.022 | 0.411 | 131.550 | 20.417 | 130.895 |
| query.composeQueryTables | 3535 | 1188.799 | 0.466 | 69.543 | 1106.814 | 460.067 | 1103.684 |
| query.fieldType | 16703 | 6240.157 | 0.267 | 875.542 | 3104.413 | 810.309 | 3096.686 |
| query.readLayer | 11030 | 6976.176 | 0.129 | 435.999 | 4991.749 | 4160.749 | 4984.640 |
| query.resolveTypes | 651 | 58.317 | 0.200 | 0.845 | 58.317 | 11.106 | 58.317 |
| queue.ready | 12276 | 114982.619 | 39.625 | 2022.183 | 35449.385 | 5659.771 | 35420.666 |
| queue.run | 10241 | 61352.154 | 34.234 | 168.888 | 15341.146 | 4583.276 | 15338.567 |
| request.host | 55266 | 53261.382 | 1.091 | 2016.400 | 26240.520 | 7641.036 | 26174.483 |
| request.open | 55266 | 166289.624 | 9.165 | 2017.981 | 42691.214 | 8952.905 | 42569.311 |
| request.toHost | 55266 | 99750.793 | 6.468 | 428.592 | 35480.974 | 6761.832 | 35378.852 |
| request.toWorker | 55266 | 13277.449 | 0.597 | 23.512 | 11704.954 | 1641.979 | 11683.947 |
| rights.cached | 935 | 11.391 | 0.019 | 0.220 | 11.391 | 1.419 | 11.391 |
| rights.compose | 2 | 18.135 | 14.565 | 14.565 | 18.135 | 15.748 | 18.135 |
| rights.extensionObjects | 1 | 0.177 | 0.177 | 0.177 | 0.177 | 0.000 | 0.177 |
| rights.filter | 935 | 55.672 | 0.111 | 7.710 | 55.672 | 12.262 | 55.672 |
| rights.read | 935 | 129.255 | 0.179 | 15.231 | 129.255 | 35.243 | 129.255 |
| rule.alignment | 8651 | 15469.174 | 7.681 | 299.931 | 11188.367 | 2105.671 | 11175.935 |
| rule.block-blank-lines | 8651 | 1334.628 | 0.543 | 42.643 | 1291.645 | 291.794 | 1290.507 |
| rule.bsp-predefined-values | 8651 | 4304.881 | 1.871 | 42.498 | 3781.418 | 875.614 | 3777.891 |
| rule.bsp-user-messages | 8651 | 3852.433 | 1.928 | 62.780 | 3545.123 | 669.037 | 3540.773 |
| rule.common-module-type | 1627 | 4306.671 | 3.158 | 428.739 | 1912.343 | 672.629 | 1911.780 |
| rule.db-object-anyref-type | 1227 | 194.517 | 0.427 | 2.480 | 180.431 | 117.640 | 180.431 |
| rule.db-object-ref-non-ref-type | 1227 | 135.051 | 0.355 | 2.467 | 126.744 | 81.692 | 126.744 |
| rule.method-description | 8651 | 3977.798 | 2.016 | 55.114 | 3569.754 | 597.567 | 3565.866 |
| rule.query-ambiguous-field | 8651 | 72005.498 | 25.296 | 2077.265 | 28089.397 | 4717.249 | 27979.108 |
| rule.query-composite-reference-field-coverage | 8651 | 24100.490 | 7.093 | 891.490 | 15041.267 | 2646.964 | 15008.421 |
| rule.read-attributes-by-reference | 8651 | 76715.947 | 42.659 | 2011.026 | 35713.185 | 7662.324 | 35604.881 |
| rule.right-delete | 771 | 2890.708 | 6.498 | 40.526 | 2696.211 | 389.673 | 2695.656 |
| rule.right-interactive-delete | 771 | 6380.235 | 17.660 | 253.573 | 5041.694 | 726.198 | 5041.211 |
| rule.right-predefined-data-deletion | 771 | 8202.022 | 18.658 | 257.035 | 5839.961 | 877.645 | 5839.261 |
| rule.right-related-role-consistency | 271 | 30688.840 | 206.070 | 238.315 | 7026.144 | 716.196 | 7025.070 |
| rule.right-subordinate-register-update | 771 | 23106.401 | 60.449 | 4380.927 | 9164.085 | 1666.056 | 9161.559 |
| rule.temp-table-index | 8651 | 5145.771 | 2.274 | 142.904 | 4635.845 | 755.135 | 4628.351 |
| rule.virtual-table-filters | 8651 | 12936.241 | 4.777 | 686.660 | 10338.356 | 1727.509 | 10298.878 |
| source.listMetadata | 271 | 16.092 | 0.081 | 3.333 | 16.092 | 1.056 | 16.092 |
| source.readCommonModuleFlags | 358 | 1490.846 | 11.077 | 19.704 | 1239.242 | 422.773 | 1238.355 |
| source.readConfiguration | 1627 | 18.154 | 0.006 | 5.862 | 11.652 | 8.773 | 11.652 |
| source.readKnownBatch | 7161 | 16747.723 | 0.705 | 2016.377 | 4727.281 | 794.184 | 4717.204 |
| source.readMetadataMembers | 17045 | 15252.520 | 0.776 | 436.558 | 10970.551 | 5569.402 | 10934.854 |
| source.readMetadataOwner | 2744 | 2476.602 | 0.261 | 2003.873 | 2474.332 | 98.576 | 2473.114 |
| source.readMetadataProperties | 1075 | 7163.893 | 30.531 | 435.827 | 5449.048 | 1527.361 | 5447.657 |
| source.readMetadataRelations | 116 | 68.329 | 5.878 | 6.829 | 68.329 | 8.811 | 68.329 |
| source.readQueryTable | 12120 | 25681.818 | 0.676 | 2006.420 | 5187.157 | 577.349 | 5171.539 |
| source.readQueryType | 16703 | 6524.275 | 0.289 | 875.564 | 3385.802 | 847.087 | 3376.837 |
| source.readRoleRights | 3247 | 2890.732 | 1.608 | 16.898 | 2885.501 | 472.619 | 2885.501 |
| source.resolveLocations | 69 | 1.033 | 0.025 | 0.039 | 1.033 | 0.095 | 1.033 |
| source.resolveMetadataType | 1112 | 122.213 | 0.186 | 0.546 | 122.213 | 24.234 | 121.563 |
| store.apply | 18891 | 226.488 | 0.025 | 1.641 | 226.488 | 58.760 | 226.230 |
| store.assessInputs | 18891 | 3922.516 | 0.362 | 10.139 | 3922.516 | 1092.914 | 3913.553 |
| store.commitMetadata | 10240 | 3080.919 | 0.460 | 14.803 | 3080.919 | 1157.181 | 3080.919 |
| store.commitTarget | 8651 | 4630.767 | 1.245 | 14.154 | 4630.767 | 858.262 | 4614.704 |
| store.publish | 18891 | 9.364 | 0.001 | 0.028 | 9.364 | 2.455 | 9.353 |
| store.reconcileFull | 2 | 104.573 | 55.899 | 55.899 | 104.573 | 0.000 | 48.674 |
| worker.assigned | 12276 | 335460.526 | 116.993 | 4422.535 | 46823.904 | 9705.157 | 46675.592 |
| worker.delivery | 12276 | 1418.314 | 0.198 | 8.431 | 1399.724 | 424.059 | 1398.489 |
| worker.dispatch | 12276 | 9.512 | 0.001 | 0.030 | 9.512 | 2.478 | 9.504 |
| worker.execute | 12276 | 298068.468 | 111.541 | 4416.970 | 45634.127 | 9079.116 | 45487.035 |
| worker.restore | 12276 | 240.752 | 0.047 | 0.885 | 240.752 | 56.612 | 240.480 |
| worker.result | 12276 | 35723.480 | 7.662 | 855.199 | 21269.106 | 5192.277 | 21238.212 |

### Запросы по правилам и видам

| Участок | Вызовы | Сумма | p95 | Макс. | Объединение | ∩ внешние | ∩ перечисление |
|---|---|---|---|---|---|---|---|
| bsp-predefined-values/readCommonModuleFlags/host | 265 | 1117.009 | 12.858 | 19.719 | 959.671 | 343.442 | 959.151 |
| bsp-predefined-values/readCommonModuleFlags/open | 265 | 1528.525 | 14.855 | 31.033 | 1277.989 | 404.165 | 1277.263 |
| bsp-predefined-values/readCommonModuleFlags/toHost | 265 | 389.591 | 5.441 | 13.141 | 358.690 | 80.620 | 358.583 |
| bsp-predefined-values/readCommonModuleFlags/toWorker | 265 | 21.925 | 0.235 | 2.953 | 21.893 | 3.398 | 21.793 |
| bsp-user-messages/readCommonModuleFlags/host | 93 | 377.333 | 9.932 | 11.515 | 370.957 | 117.125 | 370.591 |
| bsp-user-messages/readCommonModuleFlags/open | 93 | 528.309 | 13.180 | 17.221 | 518.670 | 129.181 | 518.303 |
| bsp-user-messages/readCommonModuleFlags/toHost | 93 | 133.299 | 4.606 | 8.351 | 132.935 | 11.637 | 132.898 |
| bsp-user-messages/readCommonModuleFlags/toWorker | 93 | 17.677 | 0.185 | 7.319 | 17.644 | 1.219 | 17.644 |
| common-module-type/readConfiguration/host | 1627 | 26.201 | 0.014 | 5.870 | 19.674 | 13.940 | 19.674 |
| common-module-type/readConfiguration/open | 1627 | 4218.690 | 3.087 | 428.673 | 1882.150 | 652.511 | 1881.587 |
| common-module-type/readConfiguration/toHost | 1627 | 4154.323 | 3.022 | 428.592 | 1858.432 | 636.406 | 1857.868 |
| common-module-type/readConfiguration/toWorker | 1627 | 38.166 | 0.050 | 0.293 | 36.743 | 23.709 | 36.743 |
| query-ambiguous-field/readKnownBatch.readQueryTable/host | 6304 | 16075.979 | 0.714 | 2016.400 | 4083.515 | 384.747 | 4079.162 |
| query-ambiguous-field/readKnownBatch.readQueryTable/open | 6304 | 26778.387 | 6.067 | 2017.981 | 12435.756 | 1795.798 | 12412.410 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toHost | 6304 | 9942.996 | 5.385 | 68.416 | 8311.519 | 1394.276 | 8289.511 |
| query-ambiguous-field/readKnownBatch.readQueryTable/toWorker | 6304 | 759.412 | 0.259 | 8.165 | 752.877 | 121.330 | 751.047 |
| query-ambiguous-field/readQueryTable/host | 4767 | 1247.237 | 0.543 | 11.943 | 1247.237 | 217.928 | 1235.426 |
| query-ambiguous-field/readQueryTable/open | 4767 | 7468.965 | 4.388 | 24.840 | 6126.510 | 1014.442 | 6036.856 |
| query-ambiguous-field/readQueryTable/toHost | 4767 | 5632.188 | 3.940 | 24.549 | 4770.416 | 760.326 | 4699.290 |
| query-ambiguous-field/readQueryTable/toWorker | 4767 | 589.540 | 0.232 | 6.094 | 588.777 | 98.211 | 581.317 |
| query-ambiguous-field/readQueryType/host | 4579 | 1524.966 | 0.364 | 555.924 | 1516.414 | 479.011 | 1515.769 |
| query-ambiguous-field/readQueryType/open | 4579 | 7729.208 | 4.927 | 556.575 | 6361.749 | 1162.942 | 6358.627 |
| query-ambiguous-field/readQueryType/toHost | 4579 | 5863.759 | 4.312 | 32.814 | 4818.011 | 682.651 | 4815.657 |
| query-ambiguous-field/readQueryType/toWorker | 4579 | 340.482 | 0.095 | 8.041 | 329.125 | 39.433 | 329.000 |
| query-composite-reference-field-coverage/readQueryTable/host | 8 | 4.048 | 1.147 | 1.147 | 4.048 | 0.554 | 4.048 |
| query-composite-reference-field-coverage/readQueryTable/open | 8 | 23.271 | 10.479 | 10.479 | 23.271 | 0.781 | 23.271 |
| query-composite-reference-field-coverage/readQueryTable/toHost | 8 | 17.787 | 9.817 | 9.817 | 17.787 | 0.075 | 17.787 |
| query-composite-reference-field-coverage/readQueryTable/toWorker | 8 | 1.436 | 0.376 | 0.376 | 1.436 | 0.152 | 1.436 |
| query-composite-reference-field-coverage/readQueryType/host | 10229 | 3857.782 | 0.248 | 875.581 | 2057.207 | 668.372 | 2053.401 |
| query-composite-reference-field-coverage/readQueryType/open | 10229 | 15831.688 | 4.236 | 881.288 | 10698.698 | 1868.696 | 10681.829 |
| query-composite-reference-field-coverage/readQueryType/toHost | 10229 | 11371.618 | 3.873 | 34.727 | 8784.599 | 1254.988 | 8774.874 |
| query-composite-reference-field-coverage/readQueryType/toWorker | 10229 | 602.288 | 0.075 | 14.101 | 598.182 | 70.425 | 594.654 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/host | 857 | 741.635 | 0.862 | 127.096 | 736.275 | 437.174 | 730.372 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/open | 857 | 1998.384 | 6.185 | 127.208 | 1929.369 | 709.840 | 1900.576 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toHost | 857 | 1191.075 | 4.603 | 19.634 | 1163.480 | 272.636 | 1141.387 |
| read-attributes-by-reference/readKnownBatch.readMetadataMembers/toWorker | 857 | 65.674 | 0.115 | 4.503 | 65.372 | 11.318 | 64.575 |
| read-attributes-by-reference/readMetadataMembers/host | 16008 | 14175.504 | 0.584 | 436.572 | 10625.472 | 5394.213 | 10594.736 |
| read-attributes-by-reference/readMetadataMembers/open | 16008 | 40583.782 | 7.293 | 438.553 | 23827.421 | 6958.679 | 23743.033 |
| read-attributes-by-reference/readMetadataMembers/toHost | 16008 | 25521.731 | 5.345 | 254.846 | 17371.120 | 3476.567 | 17297.879 |
| read-attributes-by-reference/readMetadataMembers/toWorker | 16008 | 886.547 | 0.083 | 20.086 | 881.297 | 177.943 | 876.192 |
| read-attributes-by-reference/readMetadataOwner/host | 2744 | 2495.450 | 0.272 | 2003.973 | 2493.099 | 102.653 | 2491.843 |
| read-attributes-by-reference/readMetadataOwner/open | 2744 | 8142.250 | 6.286 | 2010.857 | 6740.199 | 917.117 | 6725.678 |
| read-attributes-by-reference/readMetadataOwner/toHost | 2744 | 5514.260 | 5.865 | 37.003 | 4332.766 | 802.734 | 4319.484 |
| read-attributes-by-reference/readMetadataOwner/toWorker | 2744 | 132.540 | 0.071 | 7.733 | 132.440 | 36.021 | 132.085 |
| read-attributes-by-reference/resolveMetadataType/host | 1112 | 134.883 | 0.204 | 0.556 | 134.883 | 26.872 | 134.190 |
| read-attributes-by-reference/resolveMetadataType/open | 1112 | 2416.699 | 6.783 | 28.928 | 2240.860 | 471.363 | 2229.364 |
| read-attributes-by-reference/resolveMetadataType/toHost | 1112 | 2141.495 | 6.290 | 28.668 | 1985.487 | 407.600 | 1974.978 |
| read-attributes-by-reference/resolveMetadataType/toWorker | 1112 | 140.320 | 0.082 | 10.208 | 140.213 | 39.099 | 139.919 |
| right-delete/readRoleRights/host | 769 | 963.101 | 1.860 | 16.914 | 960.908 | 159.527 | 960.908 |
| right-delete/readRoleRights/open | 769 | 2041.836 | 3.968 | 36.991 | 1958.558 | 301.569 | 1958.328 |
| right-delete/readRoleRights/toHost | 769 | 519.593 | 0.893 | 34.988 | 488.206 | 87.594 | 488.206 |
| right-delete/readRoleRights/toWorker | 769 | 559.141 | 1.089 | 5.300 | 559.129 | 83.228 | 558.899 |
| right-delete/resolveLocations/host | 37 | 0.952 | 0.048 | 0.080 | 0.952 | 0.089 | 0.952 |
| right-delete/resolveLocations/open | 37 | 208.760 | 16.349 | 20.477 | 206.857 | 19.303 | 206.763 |
| right-delete/resolveLocations/toHost | 37 | 206.424 | 16.272 | 20.437 | 204.635 | 19.139 | 204.540 |
| right-delete/resolveLocations/toWorker | 37 | 1.384 | 0.058 | 0.061 | 1.384 | 0.152 | 1.384 |
| right-interactive-delete/readRoleRights/host | 771 | 696.177 | 1.490 | 3.685 | 696.177 | 106.015 | 696.177 |
| right-interactive-delete/readRoleRights/open | 771 | 5731.318 | 16.869 | 252.839 | 4632.557 | 655.030 | 4632.197 |
| right-interactive-delete/readRoleRights/toHost | 771 | 4496.863 | 14.803 | 251.237 | 3729.966 | 512.339 | 3729.606 |
| right-interactive-delete/readRoleRights/toWorker | 771 | 538.279 | 1.073 | 1.935 | 537.984 | 86.977 | 537.984 |
| right-interactive-delete/resolveLocations/host | 1 | 0.015 | 0.015 | 0.015 | 0.015 | 0.000 | 0.015 |
| right-interactive-delete/resolveLocations/open | 1 | 0.749 | 0.749 | 0.749 | 0.749 | 0.000 | 0.749 |
| right-interactive-delete/resolveLocations/toHost | 1 | 0.679 | 0.679 | 0.679 | 0.679 | 0.000 | 0.679 |
| right-interactive-delete/resolveLocations/toWorker | 1 | 0.055 | 0.055 | 0.055 | 0.055 | 0.000 | 0.055 |
| right-predefined-data-deletion/readRoleRights/host | 771 | 699.689 | 1.531 | 2.138 | 699.689 | 108.627 | 699.689 |
| right-predefined-data-deletion/readRoleRights/open | 771 | 6935.290 | 17.037 | 255.582 | 5158.589 | 767.347 | 5158.113 |
| right-predefined-data-deletion/readRoleRights/toHost | 771 | 5870.149 | 15.499 | 254.568 | 4439.910 | 647.965 | 4439.601 |
| right-predefined-data-deletion/readRoleRights/toWorker | 771 | 365.452 | 0.703 | 2.791 | 365.355 | 62.487 | 365.144 |
| right-related-role-consistency/listMetadata/host | 271 | 19.787 | 0.103 | 3.344 | 19.787 | 1.328 | 19.787 |
| right-related-role-consistency/listMetadata/open | 271 | 2349.941 | 20.185 | 40.848 | 2107.319 | 157.725 | 2107.167 |
| right-related-role-consistency/listMetadata/toHost | 271 | 1840.719 | 18.577 | 39.039 | 1678.647 | 123.106 | 1678.495 |
| right-related-role-consistency/listMetadata/toWorker | 271 | 489.435 | 2.509 | 3.061 | 477.420 | 37.175 | 477.420 |
| right-related-role-consistency/readRoleRights/host | 334 | 53.798 | 0.436 | 1.005 | 53.798 | 4.544 | 53.798 |
| right-related-role-consistency/readRoleRights/open | 334 | 8147.253 | 37.383 | 51.562 | 5492.876 | 521.173 | 5492.378 |
| right-related-role-consistency/readRoleRights/toHost | 334 | 2378.857 | 19.184 | 36.393 | 2087.905 | 211.862 | 2087.905 |
| right-related-role-consistency/readRoleRights/toWorker | 334 | 5714.598 | 20.966 | 23.512 | 5008.790 | 461.286 | 5008.292 |
| right-related-role-consistency/resolveLocations/host | 31 | 0.912 | 0.043 | 0.070 | 0.912 | 0.076 | 0.912 |
| right-related-role-consistency/resolveLocations/open | 31 | 341.794 | 27.151 | 31.155 | 335.803 | 32.004 | 335.803 |
| right-related-role-consistency/resolveLocations/toHost | 31 | 315.718 | 27.041 | 31.078 | 313.570 | 28.435 | 313.570 |
| right-related-role-consistency/resolveLocations/toWorker | 31 | 25.165 | 4.116 | 5.729 | 25.165 | 3.494 | 25.165 |
| right-subordinate-register-update/readMetadataProperties/host | 1075 | 7177.950 | 30.546 | 435.840 | 5458.547 | 1528.077 | 5457.156 |
| right-subordinate-register-update/readMetadataProperties/open | 1075 | 12172.793 | 39.328 | 443.425 | 7437.308 | 1576.538 | 7435.453 |
| right-subordinate-register-update/readMetadataProperties/toHost | 1075 | 4929.275 | 15.539 | 262.403 | 4075.862 | 558.963 | 4075.148 |
| right-subordinate-register-update/readMetadataProperties/toWorker | 1075 | 65.568 | 0.081 | 9.358 | 65.208 | 11.275 | 65.122 |
| right-subordinate-register-update/readMetadataRelations/host | 116 | 69.670 | 5.891 | 6.844 | 69.670 | 9.029 | 69.670 |
| right-subordinate-register-update/readMetadataRelations/open | 116 | 1155.777 | 18.881 | 26.027 | 1150.834 | 186.254 | 1150.744 |
| right-subordinate-register-update/readMetadataRelations/toHost | 116 | 1076.057 | 18.362 | 25.516 | 1076.057 | 175.360 | 1075.967 |
| right-subordinate-register-update/readMetadataRelations/toWorker | 116 | 10.050 | 0.157 | 0.391 | 10.050 | 1.865 | 10.050 |
| right-subordinate-register-update/readRoleRights/host | 602 | 519.884 | 1.465 | 2.051 | 519.884 | 100.488 | 519.884 |
| right-subordinate-register-update/readRoleRights/open | 602 | 5961.342 | 16.104 | 256.757 | 4123.608 | 730.753 | 4123.105 |
| right-subordinate-register-update/readRoleRights/toHost | 602 | 3668.039 | 11.545 | 253.418 | 2962.183 | 510.659 | 2961.743 |
| right-subordinate-register-update/readRoleRights/toWorker | 602 | 1773.419 | 3.995 | 5.268 | 1753.570 | 340.402 | 1753.413 |
| virtual-table-filters/readQueryType/host | 1895 | 1281.419 | 1.062 | 669.576 | 1248.792 | 436.601 | 1242.581 |
| virtual-table-filters/readQueryType/open | 1895 | 3994.613 | 5.996 | 671.990 | 3674.727 | 744.369 | 3655.704 |
| virtual-table-filters/readQueryType/toHost | 1895 | 2574.298 | 4.584 | 26.339 | 2389.427 | 300.443 | 2377.284 |
| virtual-table-filters/readQueryType/toWorker | 1895 | 138.896 | 0.147 | 11.378 | 138.668 | 16.636 | 137.999 |

## Пакетные чтения

Логические позиции включают попадания в кэш и повторы. Промахи — позиции в отправленных пакетах. Ошибки и отмены считаются по позициям. Открытое ожидание суммируется по конвертам и может перекрываться с работой CPU.

| Вид | Логические | Попадания/повторы | Промахи | Worker → Host | Host → Worker | 1 | 2 | 3+ | Макс. | Ошибки | Отмены | Открыто, мс |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| readQueryTable | 63222 | 55877 | 7345 | 6304 | 6304 | 5599 | 522 | 183 | 26 | 0 | 0 | 26778.387 |
| readMetadataMembers | 2038 | 1001 | 1037 | 857 | 857 | 829 | 8 | 20 | 19 | 0 | 0 | 1998.384 |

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
| bsl.backlog | 831 |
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

Задержка цикла Host p95 / максимум — 28.639 / 467.665 мс. Наблюдаемый пик heap Host / RSS процесса — 2199.226 / 4032.418 МиБ.

Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.

### Dispatcher · всего 8549, Code Style 123, датчики 8

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/dispatcher:dispatch@109 | 89 |
| workers/dispatcher:<anonymous>@163 | 14 |
| workers/dispatcher:reply@66 | 8 |
| workers/dispatcher:admit@88 | 5 |
| core/kindQueues:take@28 | 4 |
| core/kindQueues:canAdmit@51 | 1 |
| core/kindQueues:add@14 | 1 |
| workers/dispatcher:<anonymous>@300 | 1 |

### Host · всего 8507, Code Style 3298, датчики 43

| Функция и строка сборки | Сэмплы |
|---|---|
| core/metadata/roleRights:selectRoleRights@819 | 337 |
| sources/freshness/inputGroups:add@15669 | 303 |
| core/metadata/roleRights:<anonymous>@833 | 119 |
| core/store/contracts:pairKey@16541 | 106 |
| sources/metadata/metadataInventory:candidateIdentity@34876 | 88 |
| sources/metadata/queries/queryMetadataComposition:composeQueryTables@36342 | 76 |
| sources/metadata/composition/metadataMemberProjection:projectMembers@35097 | 72 |
| sources/freshness/inputs:resolve@5015 | 66 |
| sources/metadata/composition/metadataComposition:prepare@35350 | 51 |
| core/metadata/metadataPropertyKeys:itemPath@35821 | 47 |
| sources/project/projectSource:excludedDirectory@3798 | 43 |
| sources/metadata/metadataSource:read@38808 | 43 |
| core/settings:effectiveRule@4390 | 41 |
| sources/bsl/bslSource:walk2@26495 | 39 |
| sources/metadata/metadataObjectSource:members@37229 | 39 |
| cache/internal:getOrCreate@4761 | 37 |
| sources/project/projectSource:<anonymous>@3894 | 37 |
| core/store/results:ownIssues@20760 | 36 |
| execution/engine:checkTarget@16296 | 36 |
| core/store/results:<anonymous>@20739 | 36 |
| core/store/results:sameShape@20721 | 33 |
| sources/metadata/composition/metadataComposition:readGroup@35436 | 32 |
| core/store/freshness:sequence@19298 | 28 |
| sources/metadata/composition/metadataComposition:lookup@35190 | 27 |
| sources/metadata/metadataObjectSource:<anonymous>@37250 | 27 |

### Worker1 · всего 8575, Code Style 1716, датчики 3

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 171 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 152 |
| ruleApi/metadataApi:remember@10056 | 118 |
| core/freezeSnapshot:freezeSnapshot@4113 | 115 |
| ruleApi/roleRightsResult:rightKey@9751 | 83 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 82 |
| analysis/bsl/tokenize:tokenize@4155 | 66 |
| analysis/bsl/tokenize:emit@4161 | 51 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 48 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 36 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 32 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 31 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 28 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 25 |
| workers/workerTransport:post@11744 | 23 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 23 |
| execution/normalizeIssues:normalizeIssues@10343 | 21 |
| ruleApi/roleRightsResult:candidateKey@9748 | 21 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 20 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8280 | 18 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 17 |
| analysis/sdbl/resolution/resolveQuerySelect:condition@8583 | 15 |
| analysis/sdbl/values/queryFieldPath:include@6433 | 15 |
| execution/targetRunner:runTarget@10448 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 14 |

### Worker2 · всего 8609, Code Style 1810, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 199 |
| workers/workerTransport:get isCancellationRequested@11712 | 185 |
| core/freezeSnapshot:freezeSnapshot@4113 | 139 |
| ruleApi/metadataApi:remember@10056 | 124 |
| ruleApi/roleRightsResult:rightKey@9751 | 111 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 69 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 59 |
| analysis/bsl/tokenize:emit@4161 | 54 |
| analysis/bsl/tokenize:tokenize@4155 | 53 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 36 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 32 |
| workers/workerTransport:post@11744 | 30 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 27 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 24 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 23 |
| ruleApi/roleRightsResult:candidateKey@9748 | 20 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 19 |
| execution/normalizeIssues:normalizeIssues@10343 | 18 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 16 |
| cache/internal:getOrCreate@4459 | 16 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 16 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 15 |
| analysis/sdbl/resolution/resolveQuerySelect:source@8349 | 15 |
| analysis/sdbl/queryMetadata:remember@6558 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 13 |

### Worker3 · всего 8604, Code Style 1888, датчики 2

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 182 |
| ruleApi/metadataApi:remember@10056 | 146 |
| core/freezeSnapshot:freezeSnapshot@4113 | 141 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 137 |
| ruleApi/roleRightsResult:rightKey@9751 | 114 |
| analysis/bsl/tokenize:tokenize@4155 | 76 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 73 |
| analysis/bsl/tokenize:emit@4161 | 61 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 54 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 43 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 42 |
| workers/workerTransport:post@11744 | 34 |
| execution/normalizeIssues:normalizeIssues@10343 | 29 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 28 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 24 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 22 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 21 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 21 |
| ruleApi/roleRightsResult:candidateKey@9748 | 21 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 21 |
| execution/targetRunner:runTarget@10448 | 19 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 18 |
| analysis/sdbl/syntax/extractQueryLiterals:sourcePosition@5579 | 13 |
| execution/targetRunner:checkCancellation@10559 | 13 |
| analysis/bsl/analyzeBsl:parseBodies@4300 | 13 |

### Worker4 · всего 8585, Code Style 1780, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 188 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 169 |
| core/freezeSnapshot:freezeSnapshot@4113 | 134 |
| ruleApi/roleRightsResult:rightKey@9751 | 122 |
| ruleApi/metadataApi:remember@10056 | 117 |
| analysis/bsl/tokenize:tokenize@4155 | 79 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 73 |
| analysis/bsl/tokenize:emit@4161 | 68 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 49 |
| workers/workerTransport:post@11744 | 38 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 34 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 33 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 31 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 29 |
| execution/normalizeIssues:normalizeIssues@10343 | 26 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 24 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 20 |
| ruleApi/roleRightsResult:candidateKey@9748 | 18 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 16 |
| execution/targetRunner:runTarget@10448 | 15 |
| core/stableIdentity:<anonymous>@9456 | 14 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 13 |
| execution/targetRunner:checkCancellation@10559 | 12 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 12 |

### Worker5 · всего 8646, Code Style 1753, датчики 6

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 185 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 163 |
| ruleApi/metadataApi:remember@10056 | 135 |
| core/freezeSnapshot:freezeSnapshot@4113 | 123 |
| ruleApi/roleRightsResult:rightKey@9751 | 100 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 76 |
| analysis/bsl/tokenize:tokenize@4155 | 62 |
| analysis/bsl/tokenize:emit@4161 | 54 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 46 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 37 |
| workers/workerTransport:post@11744 | 29 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 29 |
| execution/normalizeIssues:normalizeIssues@10343 | 26 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 26 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 26 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 22 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 22 |
| analysis/sdbl/queryMetadata:remember@6558 | 19 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 16 |
| analysis/sdbl/values/queryFieldPath:include@6433 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 13 |
| execution/targetRunner:checkCancellation@10559 | 13 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 13 |
| ruleApi/roleRightsResult:candidateKey@9748 | 13 |
| execution/targetRunner:runTarget@10448 | 12 |

### Worker6 · всего 8581, Code Style 1703, датчики 5

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 188 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 153 |
| core/freezeSnapshot:freezeSnapshot@4113 | 117 |
| ruleApi/metadataApi:remember@10056 | 112 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 98 |
| ruleApi/roleRightsResult:rightKey@9751 | 93 |
| analysis/bsl/tokenize:tokenize@4155 | 78 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 61 |
| analysis/bsl/tokenize:emit@4161 | 46 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 40 |
| workers/workerTransport:post@11744 | 32 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 26 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 22 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 20 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 17 |
| ruleApi/roleRightsResult:candidateKey@9748 | 17 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8280 | 17 |
| execution/targetRunner:runTarget@10448 | 16 |
| execution/normalizeIssues:normalizeIssues@10343 | 16 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 16 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 16 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 14 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 13 |
| ruleApi/metadataApiMembers:readOwner@9481 | 13 |

### Worker7 · всего 8597, Code Style 1759, датчики 5

| Функция и строка сборки | Сэмплы |
|---|---|
| workers/workerTransport:get isCancellationRequested@11712 | 179 |
| ruleApi/roleRightsResult:effectiveRow@9681 | 155 |
| ruleApi/metadataApi:remember@10056 | 133 |
| ruleApi/roleRightsResult:rightKey@9751 | 117 |
| core/freezeSnapshot:freezeSnapshot@4113 | 112 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 84 |
| analysis/bsl/tokenize:tokenize@4155 | 76 |
| analysis/bsl/tokenize:emit@4161 | 56 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 46 |
| workers/workerTransport:post@11744 | 37 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 33 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 29 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 28 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 24 |
| ruleApi/roleRightsResult:candidateKey@9748 | 21 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 18 |
| execution/normalizeIssues:normalizeIssues@10343 | 18 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 16 |
| cache/internal:getOrCreate@4459 | 15 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 15 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 14 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 14 |
| execution/targetRunner:runTarget@10448 | 13 |
| execution/targetRunner:assertActive@10554 | 12 |
| analysis/sdbl/analyzeQuerySemantics:analyzeQuerySemantics@9022 | 11 |

### Worker8 · всего 8589, Code Style 1802, датчики 7

| Функция и строка сборки | Сэмплы |
|---|---|
| ruleApi/roleRightsResult:effectiveRow@9681 | 218 |
| workers/workerTransport:get isCancellationRequested@11712 | 179 |
| ruleApi/roleRightsResult:rightKey@9751 | 126 |
| core/freezeSnapshot:freezeSnapshot@4113 | 120 |
| ruleApi/metadataApi:remember@10056 | 115 |
| analysis/bsl/tokenize:tokenize@4155 | 80 |
| analysis/bsl/analyzeBsl:analyzeBsl@4404 | 65 |
| ruleApi/roleRightsResult:effectiveRights@9706 | 52 |
| analysis/bsl/tokenize:emit@4161 | 50 |
| analysis/sdbl/resolution/resolveQuerySelect:bindExpression@8621 | 37 |
| workers/workerTransport:post@11744 | 32 |
| analysis/sdbl/resolution/resolveQueryFields:resolveField@7902 | 32 |
| analysis/sdbl/syntax/extractQueryLiterals:extractQueryLiterals@5643 | 29 |
| ruleApi/roleRightsResult:candidateKey@9748 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:projection@8437 | 24 |
| analysis/sdbl/resolution/resolveQuerySelect:tableFields@8987 | 23 |
| analysis/sdbl/resolution/resolveQueryFields:normalize2@7820 | 23 |
| execution/normalizeIssues:normalizeIssues@10343 | 19 |
| analysis/sdbl/syntax/querySyntaxNodes:querySyntaxNodes@6638 | 18 |
| analysis/sdbl/resolution/resolveQuerySelect:branch@8280 | 17 |
| ruleApi/roleRightsResult:effectiveRight@9716 | 16 |
| analysis/sdbl/resolution/resolveQueryFields:bindField@7837 | 16 |
| analysis/sdbl/resolution/resolveQueryFields:<anonymous>@8145 | 12 |
| analysis/sdbl/syntax/extractQueryLiterals:delimiterKind@5536 | 10 |
| analysis/sdbl/resolution/resolveQuerySelect:source@8349 | 9 |
