# 04 — Адресная приёмка

**ID-111-04-0001.** Добавить фактические API/test files `src/test/codeStyle/bslCalls.test.ts`, `serverCallsInLoop.user.test.ts`, `bspSingleReadInLoop.user.test.ts`, `callLoopRules111Import.test.ts` или соответствующие существующей компоновке каталога. Повторно использовать fixtures/helpers bslAnalysis, formCallArguments102, bslExecution, formRules102Import, #107/#109; обычные тесты rule manifest/API authoring types. Реальный анализ BSL и File fixtures через рабочие public методы, не только mock DTO. Тесты на готовую декларацию БСП — собственные минимальные fixture-модули (не копировать БСП), flags и формы в Designer/EDT. Проверять location/range/message/callKey, отрицательные cases. Данные CI без рабочей конфигурации.

### A — нейтральный API

| ID | Проверяем |
|---|---|
| A1 | resolve:none и direct, zero-arg и scalar/ref, selected literalString только индексы; без args не теряет site; старые callArguments сохраняют отсутствие zero/scalar фактов при прежнем отборе. Количество старых findings Task102/107 сохраняется. |
| A2 | Некорректное selection/field/enum/index отвергается до IO; [] filters дают пустой результат; case-insensitive RU/EN; не запрошенные providerExports/args не выгружаются, site facts freezeSnapshot. Worker-required в настоящем Host; две формы target kind; bsl form skipped not-applicable. |
| A3 | FOR/FOREACH body, WHILE condition/body, FOR header данного цикла не является поддерживаемым повтором; вложенный FOR header в outer body повторен во внешнем; IF/TRY внутри цикла; вложенность не размножает одно место; два отличных call ranges дают два факта. |
| A4 | Комментарии, строка с похожим вызовом, объявления, Новый, неизвестная препроцессорная ветка, отсутствующий закрывающий блок не становятся доказанным вызовом; aliases/dynamic не считать direct. |
| A5 | Лексическое затенение receiver параметром/Перем/модульной переменной/loop variable/присваиванием до и после места; form root name collision; не влияет на legacy shadowed. |
| A6 | Формы own/adopted/неизвестная динамика, local client/server/both, context/noContext и local declaration; provider common qualified unique exported, flags server-call=true vs false, client-only/global/nonexport/duplicate/conditional/partial/missing → ожидаемые proof states. |
| A7 | Non-form BSL server-only common module (serverCall=false допустимо на сервере), HTTP/Web service proof; session/manager/object/recordSet без server guard → unknown и 0, с явным server guard + при необходимости owner/moduleKind ('recordSet' exact case) + complete selected receiver absence → same-side. Owner provenance omitted for complete unique local identity accepted. Non-form resolve:none without guard must not report side=server and makes no metadata reads. Unknown/lexical shadow → no proven same-side. |
| A8 | providerExports: только запрошенные actual declarations, kind/count/min required; без opt-in missing name/условное/неэкспортное/двойное не подтверждается. Для opt-in узкие guarded cases отдельно C6 (ID-111-02-0007). Один provider reading для 100 одинаковых вызовов; при provider with selected export index hit не перечитывать BSL parse. |
| A9 | Только candidate names, loop/caller filters применены до IO. Direct own form bare routes — ноль Data metadata reads. qualified form names context union filtered, без argumentType; resolve:none ни provider metadata, ни form XML. Из 1000 noncandidate sites вне цикла — ноль provider reads. |
| A10 | Первая поддерживаемая форма/BSL target, два разных consuming rules, same BslModel/call index once, per-rule dependencies на used route/flags/modules; cancellation mid-loop, stale data/changed versions, не отравляется соседний memo, Host не вмешивается. |

### B — №487

| ID | Ожидание |
|---|---|
| B1 | Пример 03 с 2 вызовами: ссылка/скаляр и нулевой args, точные 2 warning; затем вариант пакетного вызова вне цикла — 0. |
| B2 | Local &НаКлиенте same-side, &НаСервере server→server, вызывающий метод неизвестен/условен → 0; &AtClient + &AtServerNoContext английские — 1. |
| B3 | Common module serverCall=true, unique exported server, verified form receiver, inside client loop including zero args → warning. Изменение flag/удаление export/коллизия receiver/adopted uncertainty → 0. |
| B4 | WHILE condition → 1; FOR collection header вне внешнего loop → 0; nested one warning/site; после цикла 0; unknown dynamic 0. |
| B5 | Импорт обоих правил с legacy #102: тяжёлый перенос один раз способен вызвать только #102; small/no args in loop только #487; независимые причины совместимы, no duplicate per own call. |

### C — №436

| ID | Ожидание |
|---|---|
| C1 | Server-only common caller, provider БСП с реальными flags server=true, serverCall=false, clientManagedApplication=false, clientOrdinaryApplication=true, externalConnection=true, global=false, двумя совместимыми exported functions (2,3,4 параметры), literal field. Пример БИН из 03 — 1; пакет outside loop + access map — 0. Английский Common.ObjectAttributeValue и ObjectsAttributeValue case-insensitive. |
| C2 | Contact provider с теми же реальными БСП flags, pair 4/4 min1, Дата и ТолькоПредставление, result warning говорит про преобразование/группировку, не про прямую замену. |
| C3 | Пропуски: first argument literal predefined name, second dotted/empty/variable, wrong arity/incompatible pair, unavailable/missing/nonexport/unsupported conditional/duplicate companion, чужой module, local/computed/qualified-chain/shadowed — 0. |
| C4 | Same-side proven in eligible form/server bsl source; client/unknown/both target — 0; форма bsl duplicate not-applicable; outside/repeated condition as A3; already plural/Query.Execute/downstream arbitrary method — 0. |
| C5 | Адекватный текст advisory для mutation scenarios («если данные не меняются»), без автоизменения прав/функции/результата. Отдельно реальная БСП signature confirms no type policing. |

### C6 — условные реальные экспорты (ID-111-02-0007)

- Fixture минимально воспроизводит фактический guard из БСП 3.1.11.189: обе unique exported функции реквизита с 4 позициями/2 обязательными в единственном `#Если НЕ МобильныйАвтономныйСервер Тогда` (без копирования исходников БСП; flags по C1). Доказанный server caller, негардированный call site внутри цикла: без opt-in ни guarded same-side site, ни tagged exports; с opt-in одинаковый обязательный availabilityGuard на обоих exports и на site, один conditional warning, динамическое сообщение содержит условие про отсутствие мобильного автономного сервера. Повторить английские алиасы и `#If Not MobileStandaloneServer Then`. Реальная совместимость проверяется по точным сигнатурам и guard pin, без дополнительных проходов рабочей конфигурации.
- Вызов из side==server внутри единственной положительной #Если Сервер Тогда может получить условный route (Server не доказывает desktop); с доказанным server внутри того же negative mobile guard допускается; явно positive mobile caller, иной/compound/nested/Else caller context, unknown side → 0. Provider guard mismatch/одна функция unguarded, positive mobile, compound/nested outer/Else/frame malformed, несколько объявлений или missing companion → 0 (даже если одна подходящая сигнатура существует).
- Tagged provider exports не должны автоматически делать другие call sites guarded same-side. В одном target eligible и неподдерживаемый conditional caller site — только eligible warning. Unconditional pair контактов → обычное сообщение, #487/#102/#107 и unchanged API selection не получают новую семантику; не добавляются config/metadata reads ради guard. Проверить TypeError для opt-in вне direct.

**ID-111-04-0002.** D1: Реальный UserRuleLoader импорт двух JS через стандартный механизм API2; WorkerRules/Compute targetRunner исполняет каждое правило отдельно и вместе, Issues проходят проверку допустимого URI/Range и отражаются в существующем Store, panel/MCP projection без изменений. Проверить target source form с location related module, BSL module с location target; use dependency URI register via readRelated. Import старых скриптов unchanged. Недоступный capability корректно отклоняется штатным loader. D2: Regression адресных тестов #97/#100/#102/#104/#107/#109, existing BSL/query/user-rules tests (только Code Style subsystem), включая старые route/scalar/empty cases, no new diagnostics for disabled rules. D3: instrumentation count один BSL parse одного assignment и максимум одна provider index сборка на уникальный module/version, скоуп вида target, supported route selective IO; usedRelatedUris/usedMetadataReads for both consumers and source-version/flag/export change invalidates old result; cancellation. Не добавлять новое profiling, time benchmarks, полный проход реальной пользовательской конфигурации, лишние окружения или повторные сравнения вне Task.

**ID-111-04-0003.** D4: Сверка кода и двух user scripts по ID, порядок modules/components, чистота авторского кода, отсутствуют несогласованные rules/workflows/packages. Выполнить штатное compile/typecheck и адресные тесты расширения. В task-111 дробные коммиты, pull request к main. Проверить существующие Linux/Windows CI; разбирать и исправлять относящиеся к Task ошибки, не менять чужие проверки ради зелёного статуса. Если macOS долго в очереди, можно не ждать согласно принятой инструкции пользователя; сообщить статус, ничего не скрывать. Не merge самостоятельно; пользователь дальше проверяет на своей машине. В отчёте exact SHA, tests actually run/pass/fail/skip, PR link, оставшиеся ограничения (нет фактического замера на рабочей конфигурации), отсутствие author-code changes.
