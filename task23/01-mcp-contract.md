# 01 — Архитектура и контракт инструментов

## Основание и компоненты

**ID-023-01-0001** — Реализовать [Issue #23](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/23) на базе Task 22. Использовать один экземпляр CodeStyleService, действующие IssueStore, RuleRegistry, SettingsProvider, ScanScheduler, CheckModeProjects и обработчики событий. Панель и MCP используют одно ядро. Техническая информация о готовности и ревизии относится к этому ядру; отдельного хранилища замечаний нет.

| Компонент рабочей базы | Ответственность |
| --- | --- |
| `src/features/codeStyle/service.ts` | Фасад для ядра, разрешённый контекст проекта, ограниченные методы для чтения. |
| `src/features/codeStyle/actions/{types,registry,dispatcher,registerActions,registerCodeStyleCommands,settingsActions}.ts` | Единый реестр, маршрутизация, JSON-схемы и обработчики. |
| `src/features/codeStyle/core/{types,issueStore,scanSummary,scanPlanner,scheduler,checkModeProjects,events,eventProjects,settings}.ts` | Действующие модели результатов, полноты, жизненного цикла и настроек; минимальные дополнения по документу 03. |
| `src/features/codeStyle/sources/{projectSource,sourceSettings}.ts` | Действующая идентичность проектов и источников. |
| `src/shared/{channelServer,channelRequest,mcpCommandPolicy,agentCommandDescriptions,commandExecutionTypes}.ts` | Штатный канал, выбор проекта, доступность команд и описание. |
| MCP `src/{toolParams,server,formatCommandResult}.ts` | Универсальный JSON, синхронный канал и существующий лимит данных. |

## Внешние инструменты

**ID-023-01-0002** — Сохранить три MCP-инструмента и их соответствующие VS Code commandId. Заменить заглушку третьей команды. В реестре добавить принадлежность определения к внешнему инструменту (`tool`); валидация поля и маршрутизация должны использовать одну и ту же запись реестра. Сохранить эффекты Task 22.

| Action ID | Tool | Effect |
| --- | --- | --- |
| getSettings | codeStyle_manage | read |
| setCheckMode | codeStyle_manage | settingsWrite |
| setSources | codeStyle_manage | settingsWrite |
| setRules | codeStyle_manage | settingsWrite |
| listIssues | codeStyle_getIssues | read |
| getIssueDetails | codeStyle_getIssues | read |

Обе новые операции зарегистрировать через действующий ActionRegistry и ActionDispatcher; контракты, валидация, справка и выполнение — в Platform Tools. Для нового инструмента разрешить только принадлежащие ему read-операции. Manage сохраняет четыре свои операции. Ошибочный маршрут (в частности, setRules через getIssues или listIssues через manage) отклоняется до выполнения с указанием правильного инструмента. Не выводить принадлежность из одного лишь effect: getSettings также read.

## Оболочка, проект и выполнение

**ID-023-01-0003** — Внешний вызов по Task 22:

```json
{
  "projectPath": "C:/work/project",
  "wait": true,
  "params": {
    "action": "listIssues"
  }
}
```

`projectPath` необязателен; проект разрешается каналом по штатной семантике, без переключения текущего проекта при явном пути. Обработчик работает только с доверенным корнем из контекста вызова. `wait` по умолчанию true; явное false отклоняется. `params` — JSON-объект; `action` обязателен для getIssues. Отсутствие/ошибка action сопровождается указанием на codeStyle_describe. Одна операция на вызов. Сохранить Workspace Trust, выбор окна, жизненный цикл регистраций и поведение существующих команд.

Расширить ActionContext узкими проектными read-методами для подготовки согласованного актуального набора по документу 03, а не передавать изменяемый сервис, планировщик или VS Code API обработчику. Для новой команды сохранить JSON-совместимость, строгую валидацию и обычное освобождение ресурсов. Read не удерживает блокировку записи настроек во время ожидания: изменения должны иметь возможность завершиться.

## Справка

**ID-023-01-0004** — Дополнить `codeStyle_describe` в действующем механизме:

- отсутствие params либо {}: data = { actions: [{ id, title, description, tool }, ...] }, ровно шесть операций;
- { "action": "listIssues" } (либо любой из шести ID): data = { action: { id, title, description, tool, effect, inputSchema, examples } }.

Полные схемы других операций в подробном ответе отсутствуют. Существующие четыре определения и их контракты сохранить, добавив tool. Для двух новых описать обязательность action, все поля и допустимые значения, семантику фильтров, краткого/полного ответа, ID, повторения запроса при pending, курсор и ошибки; включить пригодные для непосредственного вызова JSON-примеры документа 02. Неизвестные поля справки и неизвестный ID отклоняются по Task 22. Справка не зависит от проекта. Действующие описания команд в agentCommandDescriptions обновить в части трёх инструментов.

## Конверт результата

**ID-023-01-0005** — Сохранить StructuredCommandResult и форматирование MCP. Полезные данные в data. Формат data новых успешных вызовов следует Task 22:

```json
{
  "action": "listIssues",
  "incomplete": false,
  "result": {
    "status": "ready",
    "projectKey": "C:/work/project",
    "checkMode": "all",
    "total": 0,
    "items": [],
    "rules": {},
    "hasMore": false
  }
}
```

- ready: success:true, exitCode:0, incomplete:false; неполная *страница* сама по себе не означает incomplete, её продолжение задаётся hasMore.
- pending: success:true, exitCode:0, incomplete:true; result содержит status, projectKey, checkMode (если определён), и краткое поле message с причиной ожидания. Нет items, rules, total и nextCursor. Повторить исходный запрос.
- error: success:false, exitCode:1, stderr — причина; data содержит error {code,message}, result {status:"error", projectKey?, checkMode?}, action (если удалось определить). При наличии разрешённого проекта и известного режима включить их и при ошибке. Для ошибок до разрешения проекта/режима отсутствующие значения не выдумывать.

В ответах с несколькими причинами передавать конкретную актуальную причину в error.message; допустим компактный массив структурированных причин в result.errors для технических ошибок проверок, в пределах общего размера. Дополнительные сведения о сбое и ID отдельного слишком большого нарушения передаются в сообщении или result, без нарушения действующего валидатора ActionResult.error. Обработчик команды getIssues сохраняет status/error и доступный контекст, в том числе при ответе dispatcher success:false. stdout/stderr при ready/pending пустые. Поле StructuredCommandResult.errors предназначено для другого инструмента (синтаксической проверки); ошибок Code Style в нём нет. Не менять форматы Manage.

## MCP и лимиты транспорта

**ID-023-01-0006** — В MCP уже имеется общий `params` для префикса Code Style по Task 22. Новые операции не требуют новых внешних схем и не требуют дублирования внутренних контрактов в MCP. Существующий formatData ограничивает сериализованный data 100000 символов (pretty, затем compact, затем обрезка); выдача по документу 02 укладывается в 95000 символов компактного JSON до передачи в форматтер. Не увеличивать DATA_LIMIT. Учитывать действующий синхронный таймаут канала (в MCP по умолчанию 30 минут, MCP_1C_WAIT_TIMEOUT_MS); автоматическое ожидание ядра по документу 03 — максимум 60 секунд, без нового пользовательского параметра. Приёмка выполняется также через стандартный MCP-вызов с достаточным таймаутом клиента.

Разрешены адресные изменения описаний, проверок схем/транспорта, а при фактической необходимости — совместимости существующего канала в пределах согласованного поведения. В остальном исходники второго репозитория сохраняются.
