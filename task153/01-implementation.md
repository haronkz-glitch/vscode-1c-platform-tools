# 01 — Применимость прав и границы исправления

[Оглавление](00-index.md) · [Функциональные проверки и приёмка](02-acceptance.md)

## ID-153-01-0001. Где возникает неопределённость

В `build/task146/ut/storage/code-style/metadata-inventory/a7abfb8d897ea55a1ffeed82.json` у `src/CF/Languages/Русский.xml` вид `Language`. В `AS` и `ОсновныеДоработки` есть заимствования того же вида. `MetadataInventory.get` берёт `kind` из `objectType`, а `RoleRightsSource.compose` сохраняет его.

В профиле #146 и статически проверенном JAR MD-Sparrow `0.8.0-rev.1` совпадает SHA-256 `4d1ff2bb9fa8ce4190ce67b69b6c3c1f001042455655b968a7f9558e1d907981`. Для `cf-enum-labels` [ReadJsonCmd](https://github.com/haronkz-glitch/md-sparrow/blob/v0.8.0-rev.1/src/main/java/io/github/yellowhammer/designerxml/cli/ReadJsonCmd.java#L371-L380) передаёт два словаря. В [role-rights.json](https://github.com/haronkz-glitch/md-sparrow/blob/v0.8.0-rev.1/src/main/resources/io/github/yellowhammer/designerxml/cf/role-rights.json) и в `objectKinds` из [ui-labels.json](https://github.com/haronkz-glitch/md-sparrow/blob/v0.8.0-rev.1/src/main/resources/io/github/yellowhammer/designerxml/cf/ui-labels.json) нет ключа `Language` или эквивалента под другим именем. [RoleRightsCatalog.kind](https://github.com/haronkz-glitch/md-sparrow/blob/v0.8.0-rev.1/src/main/java/io/github/yellowhammer/designerxml/cf/RoleRightsCatalog.java#L69-L78) допускает также пропуск ещё не исследованных видов. Одного отсутствия ключа для вывода о правах недостаточно.

В `src/features/codeStyle/sources/metadata/rights/roleRightsDto.ts` функция `roleRightsCatalog` копирует `rightsByKind` и дополняет его пустыми списками по названиям видов из `objectKinds`. Пропуск в обоих словарях остаётся. Поэтому `RoleRightsIndex.effectiveRow` возвращает `unknown` до обработки явных значений и умолчаний. [Правило связанных ролей](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/3811222e781486dd760a2651bc18346f6aa47945/user-rules/right-related-role-consistency.js#L119-L138) отдельно замечает отсутствие вида в одном из каталогов.

## ID-153-01-0002. Предметное основание

В [модели прав 1С:EDT 2025.2](https://edt.1c.ru/dev/edt/2025.2/apidocs/com/_1c/g5/v8/dt/rights/model/util/RightsModelUtil.html) метод `isMdObjectHasRights` проверяет класс объекта по закрытому множеству `ALL_SUPPORTED_RIGHT_ECLASSES`. В [поставке 2025.2](https://edt.1c.ru/downloads/releases/ruby/2025.2/plugins/com._1c.g5.v8.dt.rights.model_6.2.400.v202605050943.jar) и [поставке 2026.2](https://edt.1c.ru/downloads/releases/ruby/2026.2/plugins/com._1c.g5.v8.dt.rights.model_6.3.1.v202610261959.jar) класс [LANGUAGE](https://edt.1c.ru/dev/edt/2025.2/apidocs/com/_1c/g5/v8/dt/metadata/mdclass/MdClassPackage.Literals.html#LANGUAGE) в него не входит. В 2026.2 это верно и для отдельного множества классов расширения.

В 21 матрице `resources/v<версия>/rightInfos/rightInfos.xml` [поставки 2025.2](https://edt.1c.ru/downloads/releases/ruby/2025.2/artifacts.xml.xz) для 8.3.8–8.3.27 и 8.5.1 есть привязка `Catalog.Delete`, а привязок для `Language` и его базового класса `MdObject` нет. [Пример для 8.3.27](https://edt.1c.ru/downloads/releases/ruby/2025.2/plugins/com._1c.g5.v8.dt.platform_v8.3.27_1.0.200.v202603261442.jar). Это основание для пустого набора всех прав роли у языка в проверенной модели. Подключать EDT к расширению или к тестам не требуется.

## ID-153-01-0003. Изменение общего источника

Уточнить [#43, ID-043-03-0002](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/43) только для доказанного случая неприменимости. Источником допустимых прав остаётся `cf-enum-labels.rightsByKind`. Явные записи конкретной роли приходят отдельно из `cf-role-rights-get`.

1. В `roleRightsCatalog` после успешной проверки каталога один раз восполнить отсутствующий `rightsByKind.Language` значением `[]`. Непустой массив поставщика и его обработку сохранить. Не привязывать решение к имени JAR или наличию `releaseTag` — у вручную указанной поставки метка может отсутствовать. Не расширять заполнение пустыми списками на другие виды.
2. В `roleRightsSource.ts` при существующем отборе записей по владельцам учесть конфликт до любых фильтров запроса. Если при пустом списке для `Language` у роли есть принятая явная запись для языка, сохранить её в `records`, включая `false` и `restricted`. Сопоставлять вид владельца без учёта регистра и с точной границей имени. Для этой роли выдать карту без ключа `Language`, чтобы применимость осталась неизвестной. Это относится и к явно переданному пустому списку. Не менять общий каталог, соседние роли, состав объектов или полноту всей роли из-за этого конфликта. Обычным ролям оставить общую ссылку на карту для [передачи #82](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/82).
3. Сохранить штатные состояния отказа, неполноты и отмены. При отсутствующем, пустом или повреждённом каталоге не добавлять подтверждение. Для неизвестного вида в готовом снимке запрос действующего права по-прежнему даёт `unknown`. В [проверке связанных ролей #47](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/47) сохранить `role-rights-catalog` при неизвестной применимости даже без строк прав. Независимые причины неполноты инвентаря, заимствования и наследования сохраняются.

## ID-153-01-0004. Поведение потребителей

`selectRoleRights`, `effectiveRights` в обоих режимах и `effectiveRight` уже различают пустой список и неизвестный вид. При подтверждённом `[]` в полном снимке язык остаётся в `objects`, при выборе по имени права исключается, перечисление не даёт строки, точечный запрос возвращает `undefined`. Ни одно умолчание роли не создаёт разрешения или запрета. Для других объектов сохранить явные и действующие права, ограничения, порядок и кратность.

Менять только общий источник прав Code Style и его проверки. Сохранить форматы Designer и EDT, конфигурации и расширения, API 3, инвентарь, механизм кэша и пользовательские правила. Без новых чтений, обходов, разбора XML, собственного справочника прав или изменений внешнего MD-Sparrow.
