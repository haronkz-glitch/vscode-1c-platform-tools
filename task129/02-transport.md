# 02 — Транспорт выбранных данных и безопасная инвалидация

## ID-129-02-0001. Контракт данных, не функций

Межпоточный срез — обычные cloneable значения, не фасад с методами. Переиспользовать структуру `Slice` из `workers/dataProtocol.ts`; не дублировать модель списка/идентичности метаданных. Разместить общий небольшой codec `workers/inventorySlice.ts` для обеих существующих границ; типы Store-сообщения в `workers/storeProtocol.ts`, Data-селектора — в `workers/dataProtocol.ts`. Внешние API не меняются.

```ts
// Общая действующая структура Data DTO: version, complete, lists, names, keys.
type InventorySliceDto = Slice;
type SliceLookup = Pick<InventoryChange, 'name' | 'key'>;
type InventoryChangeDto = Omit<InventoryChange, 'current'> & {
    readonly current?: InventorySliceDto;
};
type DescriptorMode = 'file' | 'remove' | 'dependencies';
type InventoryFact =
    | { method: 'invalidateDescriptor'; args: [uri: string, change: InventoryChangeDto, mode?: DescriptorMode] }
    | { method: 'confirm'; args: [root: string, current: InventorySliceDto] };
// Существующая оболочка fact: type, key, clock, revision, storeGeneration.
// Существующие cloneable факты без InventorySlice остаются на прежнем пути.
function packDescriptor(change: InventoryChange): InventoryChangeDto;
function packLists(slice: InventorySlice, kinds: readonly string[]): InventorySliceDto;
function unpackInventorySlice(dto: InventorySliceDto): InventorySlice;
function unpackDescriptor(dto: InventoryChangeDto): InventoryChange;
```

Это внутренние сигнатуры, имена допустимо адаптировать существующему стилю. У методов упаковки нет доступа к VS Code, файлам, парсеру, Worker, проектному каталогу или кэшу. Явно сформировать только поля контракта; никаких функций, результатов скриптов и ссылок на доменные экземпляры. Запретить проведение двух указанных методов через нетипизированный путь, принимающий исходные `InventorySlice`/неуточнённые args (исключить эти методы из generic dispatch или использовать точные перегрузки и типизированные tuples); не переписывать все остальные факты ради типизации. Map с `undefined` и пустым массивом требуется сохранить; не заменять JSON или stringify, не использовать function.toString, eval, ручную сериализацию функций. Не добавлять дублирующий полный `structuredClone` каждого факта: настоящий postMessage сам выполняет клонирование.

## ID-129-02-0002. Дескриптор: только необходимый срез

В текущей модели `affectedBy(change)` (`core/store/inventoryInputs.ts:35–55`) сравнивает список вида `change.kind` и lookup при совпадении наблюдаемого имени ИЛИ ключа; `freshness.inputs.observed` ограничивает читателей (`inputIndex.ts:152–161`). Упаковка при наличии `current` выполняет только:
- `slice.list(change.kind)` → ровно одна запись lists, даже если результат undefined;
- `slice.lookup(change.name)` и отдельно `slice.lookup(undefined, change.key)` → по одной записи names/keys с теми строками, что определены исходным change. Для подтверждённого отсутствия сохранить запись со значением `[]`; не удалять её;
- `slice.version`, `slice.complete`, все исходные поля change (`projectKey, root, kind, name, key, contentOnly, uncertain`).
Если current отсутствует, не вызывать list/lookup и не конструировать искусственный срез; dirty-события (`events.ts:175–204`) используют старую семантику. Одинаково узкую проекцию сформировать **уже на стороне Data**, а не передавать полный Map инвентаря Data → Host и только там обрезать.

Расширить ровно существующую внутреннюю команду `slice` (`workers/dataProtocol.ts:39`), не добавлять RPC:

```ts
type SliceLookup = Pick<InventoryChange, 'name' | 'key'>;
type SliceCommand = {
    type: 'slice'; key: string; sourceKey: string; revision: number;
    version?: string; kinds: readonly string[]; lookup?: SliceLookup;
};
// DataClient.slice(project, source, revision, token, version, kinds, lookup?)
```

Сохранить sourceKey, ревизии, проверенный version и отмену. Все найденные штатные потребители используют этот выбор: в `core/events.ts:352–354` для confirm — существующие confirm.kinds без lookup, иначе для change — [change.kind] и {name:change.name,key:change.key}. В `applyDeletion:488–495` передать [change.kind] и lookup того же change, version оставить undefined как прежде. В сигнатуре refine (`events.ts:56`) явно передать version: string|undefined, kinds и необязательный lookup. `service.ts:155–159` пересылает их только DataClient; локальный `local.inventory.slice` вызывается как прежде без вида/lookup и сохраняет старый полный локальный фасад (IPC у него нет). Прямой тест DataClient в `metadataSource.test.ts:256–267` уже запрашивает confirm.kinds. Перед удалением старой ветви проверить все вызовы/тестовые команды; виды обязательны для штатной межпоточной команды, неизвестный новый потребитель не является поводом оставить скрытую выгрузку всего каталога. Если на фактическом main появится другой доказанно необходимый потребитель полного Slice, сохранить лишь его отдельный старый режим: нельзя применять к полному legacy DTO Map.has как coverage, потому что отсутствие имени/ключа в полной карте означает проверенное []; выбранные срезы всегда явно содержат запрошенный ключ даже при []. Указать эту находку в ревью. На исходных save/delete/confirm полного режима не должно быть.

В `workers/dataWorker.ts:194–210` оставить единственный путь: взять существующий provider.inventory.slice, заполнить lists для выбранных видов (один вызов list на уникальный вид); при наличии lookup заполнить ровно две карты из slice.lookup(lookup.name) и slice.lookup(undefined,lookup.key), включая проверенное []. Вернуть version/complete без изменений. Удалить специальный полный проход `provider.inventory.get(...), for (index.byKey)` для массовой упаковки ответа, а не внутреннее получение каталога самим провайдером. Выбранная проекция вида может содержать множество объектов, штатный Data-инвентарь может читать/перестраивать свой индекс, а lookup может находить неоднозначных кандидатов; это не запрещать, O(1) по размеру проекции или отсутствие JAR-вызова не обещать. Нельзя получать вид дважды из Data ради упаковки; дальнейшая упаковка Host → Store читает только уже полученные карты. Не добавлять новый каталог/кэш/поиск или возможность специального чтения под одно правило.

После `dataClient.ts:288–292` вызова DataWorker восстанавливать методы тем же общим `unpackInventorySlice`, что на Store; применяется 02-0003. Для корня names/keys пусты. После удаления последнего объекта вид, которого раньше не было в полном Map, может иметь доказанную пустую проекцию по действующему `slice.list(kind)`; сохранять её как ListProjection с objects:[], а returned undefined оставлять undefined. Не синтезировать пустую проекцию вручную.

## ID-129-02-0003. Покрытие lookup: известное отсутствие не равно отсутствующим данным

`sources/metadata/metadataInventory.ts:64–70` и `sources/metadata/composition/metadataComposition.ts:77–87` могут записать одновременно `usage.name` и `usage.key`; именно в композиции возможен также пустой candidates при обоих полях. `core/store/inventoryInputs.ts:50–51` проверяет OR-совпадение; `DataClient.slice` при наличии имени предпочитает именно имя, даже если есть ключ. Поэтому запрос может совпасть по ключу, тогда как наблюдаемое имя отличается от `change.name`: DTO не содержит его проекции. Если в таком случае просто вернуть [] и сравнить с [] в основании, получится ложное сохранение пары.

Добавить лишь внутренний необязательный метод в `contracts/inputs.ts`:
```ts
interface InventorySlice {
    // существующие version/complete/list/lookup без изменения
    coversLookup?(name?: string, key?: string): boolean;
}
```
Декодированный фасад на обеих границах использует `name ? dto.names.has(name) : key ? dto.keys.has(key) : true`; `lookup` сохраняет прежний приоритет name → key → пустой массив. Если источник уже содержит coverage-предикат, кодек не имеет права превращать непокрытый запрос в запись с `[]`; включать запись только при подтверждённом покрытии. Для старых локальных фасадов без предиката сохраняется прежняя семантика полной lookup-проекции. В `affectedBy` **только** внутри существующей ветви lookup:
```ts
case 'lookup':
    return (usage.name === name || usage.key === key) &&
        (!usage.complete ||
         current.coversLookup?.(usage.name, usage.key) === false ||
         !isDeepStrictEqual(usage.candidates, current.lookup(usage.name, usage.key)));
```
Не ввести fallback с имени на ключ и не менять кандидаты, порядок, полноту, нормализацию имён, источник или сравнение версий. Иное непокрытое имя отзывает только совпавшего читателя, не выставляет `uncertain` для всего корня. Для списка отсутствие проекции уже безопасно обрабатывает `compareLists`: неподтверждённый список нельзя считать равным; пустой подтверждённый ListProjection остаётся объектом с пустым objects.

## ID-129-02-0004. Корень: только запрошенные виды и восстановление методов в Store

В `StoreClient.rootConfirmation(root,key)` оставить исходный запрос kinds из `IssueStore.rootConfirmation`, передавать его в Data как раньше (`events.ts:350–354`, `dataWorker.ts:199–201`). Возвращённое Host-замыкание локально, на вызове `confirm(slice)` строит DTO по `kinds` (различные виды без дублей) с `lists`, `version`, `complete`; карты names/keys пусты, lookup не вычисляется. Не заменять сохранение доказанных списков на безусловный полный отзыв: `freshness.confirmLists` переносит основание на актуальную версию корня только для равных списков, в том числе когда отдельный вид доказан несмотря на неполноту инвентаря в целом (`freshness.ts:555–567`; сам `ListProjection` означает подтверждённый вид). Не вводить новый глобальный барьер или отменять условие подтверждения вида/поколения.

В `workers/storeWorker.ts:310–349`, в двух явных ветвях приёма:
- `invalidateDescriptor` — декодировать `current` при наличии, вызвать существующий `store.invalidateDescriptor(uri,change,mode)`; перенести его возвращённые affected pairs по тому же пути, что раньше выполнял default Reflect.apply. Сохранять default mode file, remove и dependencies.
- `confirm` — вызвать существующий `store.rootConfirmation(root,key)` уже внутри актуального Store. При наличии confirm передать `unpackInventorySlice(dto)` (доменные функции работают в Store), иначе сохранить уже действующий `store.invalidateUri(root)`. Сохранить `affected`, публикацию наблюдений, scope и пробуждения.
Доменные `IssueStore`, индекс оснований, `MetadataInventory.slice` и алгоритм сравнения остаются прежними, кроме одного условия покрытия lookup в 02-0003; в DataClient/DataWorker изменяется только описанная выборка/упаковка. Результаты и страницы из №127 через Host не пропускаются. Факты `needsInventory` и `setDirtyKind` не передают current в штатных путях; не расширяйте их до запроса всех читателей/проекций. Если типы допускают случайную отправку current, уточнить их для этих управляющих сообщений до inventory descriptor без current, доказав все существующие вызовы; не менять их поведение.

## ID-129-02-0005. Отказ отправки: один факт той же ревизии или недоступность поколения

Причину не считать файловой ошибкой. В двух методах StoreClient сначала подготовить DTO и простой запасной вариант, затем **один раз** bumpFile и **один раз** зарезервировать epoch/revision посредством существующего fact. Простой вариант дескриптора: те же uri/координаты/mode, current удалить, uncertain:true; корня: тот же root/key, команда `invalidateUri(root)` (штатный fallback текущей ветви Worker). Для ошибочного pack до reservation консервативный вариант отправить первым и единственным; записать одну отличимую диагностическую причину.

При синхронном отклонении именно отправляемого control-факта, когда Node гарантирует, что сообщение не помещено в порт (например DataCloneError), однократно отправить простой вариант на **тот же живой экземпляр Store** с теми же key, SharedArrayBuffer clock, revision, storeGeneration. Не вызывать повторно `StoreClient.invalidateDescriptor/invalidateUri/rootConfirmation/fact`, не увеличивать host file generation и Store control revision второй раз. Выделить из существующего fact малый общий helper резервирования оболочки (не дублировать код epoch/Atomic add). Специализированный send использует тот же helper, сохраняет исходный экземпляр Worker/поколение и отправляет одну из двух подготовленных форм команды; после reservation меняются только method/args. Отсутствие синхронного исключения в postMessage означает постановку отправки, а не отдельный ACK — применять штатные события exit/error/lost, если порт потерян. Существующие hold/begin/end имеют собственные обычные ревизии — их не считать двойным резервированием этого события. Счётчик увеличивается до postMessage, как в №94/127; нельзя откатывать Atomic add, сдвигать applied руками, посылать фальшивый ack или новый barrier взамен потерянного события.

Если простая замена успешно поставлена, продолжить штатную обработку и расписание. Если доставка неизвестна, simple fallback отвергнут или поколение потеряно, один раз использовать действующую `lost(generation)` только для того поколения (StoreClient:166–190): unavailable, закрытие старых запусков, существующее восстановление Store, новый пустой Store с актуальными Host facts. Не пересылать старые результаты/курсоры в новый Store; не перезапускать Data/Compute, всё расширение или проект целиком. Сохранить штатное поведение при доставке фактов до первого старта/между поколениями, когда Worker ещё нет и начальное состояние передаётся через importFacts; отсутствие порта нельзя считать успешной доставкой в старый Store. При недоступности не выдавать прежний результат как актуальный. Переход в lost не является поводом для автоматического полного скана.

Ограничить изменение двумя типами фактов. Логировать различимую ошибку транспортной инвалидации (method, проектный ключ/поколение/ревизия при необходимости, причина, исход fallback/lost); не захламлять журнал успешными вызовами и не публиковать содержимое метаданных. `core/events.ts:420–447` оставить для настоящей ошибки чтения. При входе в подлинный sourceReadFailed путь исключить сохранённый срез/`confirm` (обнулить `slice`, не переносить `current`, `uncertain:true` для descriptor), чтобы повторный безопасный отзыв не использовал непроверенные данные. Разделить границы source-read и факт-доставки (или явно отследить, что конкретная инвалидация уже доставлена/компенсирована/поколение потеряно); не использовать широкий catch для повторного выполнения всей транзакции. Настоящая диагностика sourceReadFailed и покрытие существующей модели сохраняются; отказ доставки диагностируется отдельно. Сохранить один цикл файловой работы и release в finally, даже если простой запасной факт не удалось отправить. Для удаления (`applyDeletion`) применять ту же защиту в StoreClient, а не добавлять второй обработчик повторной отправки в events.

## ID-129-02-0006. Ограниченный объём по файлам

Разрешённые продуктовые изменения для подтверждённого дефекта: `workers/storeProtocol.ts`, общий небольшой codec `workers/inventorySlice.ts`, `workers/storeClient.ts`, `workers/storeWorker.ts`, `workers/dataProtocol.ts`, `workers/dataClient.ts`, `workers/dataWorker.ts`, `contracts/inputs.ts`, `core/store/inventoryInputs.ts`, `core/events.ts` (выборка и ветвь исключения), `service.ts` (передача селектора). Для диагностики/доказанного второго дефекта см. 03. Не копировать логику индекса, не строить отдельный store, не переносить исполнение правил на Host.