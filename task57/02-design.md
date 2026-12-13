# 02 — Контракт реализации

[#57](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/57) · [Содержание](00-index.md) · [Библиотека #55](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task55/03-design.md) · [Контракт #56](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task56/02-contract.md)

## ID-057-01 · Совместное чтение в Host

Развить [sharedMetadataRead.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/sharedMetadataRead.ts#L1-L55) на месте. Это часть библиотеки для источников с токенами VS Code. Оставить её в Host. Не добавлять импорт vscode в core/cache.ts, core/requests/sourceCache.ts или граф Worker. Внутренние контракты API 2 и протокол Worker не меняются.

Сохранить shared и Entry как единственный алгоритм совместного версионного чтения для S1–S9 из [карты владельцев](01-owners.md). Большинство гарантий уже реализовано. Не переписывать работающие участки ради единообразия.

- Сначала проверить личную отмену. По одному ключу и метке вернуть готовое значение либо присоединить потребителя к текущей работе. При промахе сначала опубликовать запись, запускать чтение с собственным общим токеном. У каждого вызова отдельное ожидание и подписка. Равенство ссылок на внешние Promise не требуется.
- Отменённый потребитель получает SourceDataError с кодом cancelled, не дожидаясь окончания работы. Пока остаётся другой потребитель, общий токен активен. При уходе последнего во время чтения удалить только соответствующую запись и отменить общую работу. Новый запрос может стартовать немедленно. Не требовать физической остановки операции, которая не поддерживает отмену.
- Смена метки у того же ключа запускает отдельное чтение. Прежние потребители сохраняют свою работу и проверки актуальности. При позднем отказе, отмене или результате, который нельзя сохранить, удалять только при совпадении записи по ссылке. Не устанавливать результат повторно после завершения. Снимать подписку каждого ожидающего, общий CancellationTokenSource освобождать при завершении операции.
- Включить в модуль небольшой способ получить только готовую запись без ожидания. Например, `readyEntry<T>(entry: Entry<T> | undefined): Entry<T> | undefined` возвращает запись из текущей карты только при отсутствии pending. Применить в двух местах ID-057-02. Условие корректно для записей, которые всё ещё находятся в карте shared: отказы и непригодные результаты удаляются до снятия pending. Не проверять таким способом произвольные ранее сохранённые ссылки на удалённые записи.

## ID-057-02 · Границы ревизий композиции

[MetadataComposition.prepare](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/composition/metadataComposition.ts#L157-L183) сохраняет ссылку на Promise прежней композиции. При смене ревизии новый снимок может ждать старый. Кроме того, копирование незавершённой записи properties переносит Promise, обработчики которого продолжают удалять ключ только в старой карте.

**Воспроизведение на a506db9.** При одном ProjectRef, прежних корнях и версии объекта остановить metadata.read в ревизии R1, построить R2, затем завершить чтение R1 ошибкой. На исходном коде у старой карты осталось ноль записей, у новой одна. Повтор в R2 вернул старую ошибку после единственного вызова metadata.read. Аналогичный результат получен при отмене последнего потребителя и позднем отказе. Проверка выполнена в памяти на реальных MetadataComposition и shared с подменой среды, инвентаря и ввода-вывода.

**Решение.** До обращения к shared брать ссылку на предыдущую композицию только из уже завершённой записи S2. При том же ключе и той же метке shared по-прежнему объединяет одновременные вызовы. При иной ревизии новый снимок не должен ждать незавершённую старую композицию ради переноса свойств. Не менять способ создания и проверки текущего inventory.

Внутри построения S2 при равном prior.stamp и новом revision просмотреть прежние свойства. Переносить только готовые записи S4, если объект остался в current.byKey. Не переносить незавершённые свойства и не ждать их. Сохранить проверку отмены при обходе, версию каждой записи и повторную проверку версии при фактическом чтении. Не переносить groups, relations или consumers. Допускается независимое чтение в разных ревизиях, если предыдущее ещё выполняется.

## ID-057-03 · Независимая отмена схем запросов

В [queryMetadataSource.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/queries/queryMetadataSource.ts#L131-L171) заменить Map с голым Promise на карту Entry для результата схем. Удалить private readTables с рекурсивным перезапуском при отмене чужого чтения и локальный дубликат checkCancellation. Использовать существующие shared и checkCancellation. Сохранить разделение между общей работой и личной проверкой.

1. Для каждого вызова получить собственные зависимости и версии через fileVersion, вычислить отпечаток и проверить снимок с личным токеном.
2. В общем пути обернуть вызов cachedByFiles целиком. Фабрика принимает токен общего чтения. Передать его в read, runMdSparrowParamsRead, проверку отмены при отказе и внутреннюю сверку снимка, включая assertCurrent. Исключить скрытый захват личного токена инициатора внутри общей цепочки.
3. Сохранить исходные cacheKey, inputFiles, salt, directories, правило полноты и проверки отпечатка. Отдельный путь forMember вызывает read с личным токеном и обходит одновременно shared и cachedByFiles. Внешние определения типов не входят в отпечаток.
4. После получения результата каждый активный потребитель повторяет прежние проверки отпечатка, ревизии, версий и отмены со своим токеном. Сохранить обёртку sourceError, приоритет личной отмены и ошибки проверки снимка. Не добавлять повтор при произвольном cancelled от поставщика.

Форма вызова после выделения read(active) и assertSnapshot(active). Выражения показаны внутри readLayer.

```ts
const readCached = (active: Token) => cachedByFiles(cacheKey, inputFiles, salt, () => read(active),
    value => value?.every(table => table.complete && table.nestedTablesComplete !== false) === true, directories);
const key = `${cacheKey}:${revision}:${fingerprint}`;
const tables = forMember ? await read(token) :
    await shared(this.pending, key, fingerprint, token, readCached, () => false);
```

Ключ S9 содержит версию, чтобы несколько версий могли сосуществовать. Последний аргумент запрещает удержание завершённого результата только в this.pending. Кэш по отпечатку файлов остаётся в памяти сеанса у существующего владельца. Не менять реализацию mdSparrowCache и не обещать управление её внутренними записями.

## ID-057-04 · Вложенные карты и факты членов

Подключить getOrCreate из #55 для четырёх мест создания вложенной Map в WeakMap. Сохранить ссылочные ключи, прежние владельцы и отбор данных.

| Участок | Ключ |
|---|---|
| [metadataInventory.sources](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/metadataInventory.ts#L111-L120) | project |
| [metadataComposition.inventories](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/composition/metadataComposition.ts#L165-L171) | project |
| [roleRightsSource.compositions](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/rights/roleRightsSource.ts#L69-L75) | project |
| [metadataObjectSource.memberFact](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/metadataObjectSource.ts#L178-L199) | target, отдельно у memberTypes и memberTables |

В memberFact использовать getOrCreateSource из #56 для записи с uris и result. Сохранить ключи [типов и таблиц](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/metadataObjectSource.ts#L115-L134), версию и представление слоёв, границу metadataTarget и новый объект при его отсутствии. Определять промах локально в фабрике, без второго поиска и признака в общей записи.

Создатель по ходу работы учитывает URI его вызовами fileVersion. При попадании, в том числе на незавершённую запись, дождаться успешного результата и повторить регистрацию URI для текущего потребителя. Не регистрировать их дважды у создателя. При повторной регистрации пропускать только ENOENT. Отказ регистрации конкретного потребителя не удаляет общий успешный результат. Удерживать настоящий staleSource для этого снимка, при прочих отказах освобождать свою запись по правилам #56. Не подменять эту политику правилами S1–S9.

## ID-057-05 · Ресурсы планировщика

В двух местах использовать getOrCreate из #55 для ленивой инициализации. Управление жизненным циклом остаётся в текущих блоках владельцев.

- [scheduler.ruleSource](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/core/scheduler.ts#L200-L204) — один CancellationTokenSource на пару job и ruleId. Сохранить отмену до первого обращения правила, отмену родителем и освобождение в finally. Один id в другом задании получает новый источник.
- [scanPlanner.targetToken](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/core/scanPlanner.ts#L369-L378) — одна подписка sourceScope.watch на sourceKey в пределах сканирования для всех видов целей. Использовать актуальные key, snapshot и token запуска. Освободить после завершения всех маршрутов. [Подписка перечисления](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/core/scanPlanner.ts#L398-L419) по-прежнему создаётся отдельно на каждую попытку и освобождается в её finally.

```ts
return getOrCreate(job.ruleSources, id, () => new vscode.CancellationTokenSource());
```

```ts
return getOrCreate(sourceTokens, sourceKey, () => sourceScope.watch(key, [sourceKey], snapshot, token)).token;
```

Не переносить в библиотеку очереди, поколения, приоритеты, повторное планирование, выбор целей и подтверждение результатов. Источники отмены не подлежат автоматическому вытеснению.

## ID-057-06 · Развести одновременные чтения прав разных ревизий

В [roleRightsSource.read](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/rights/roleRightsSource.ts#L94-L115) операция S8 проверяет ревизию и версию дескриптора, но текущая метка общего чтения учитывает лишь salt. Если при неизменных файлах роли началось чтение R2 до завершения R1, оба потребителя могут получить staleSource от проверки R1. На a506db9 это воспроизведено в памяти на реальных RoleRightsSource и shared с подменой зависимостей. Оба обращения завершились staleSource после одного запуска чтения, успешной оказалась только следующая попытка.

Сохранить существующие key и salt. Для shared(this.pending, …) заменить только метку JSON.stringify(salt) на `JSON.stringify([revision, configurationVersion, salt])`. Не менять аргументы cachedByFiles. При одинаковой новой метке по-прежнему делить одно незавершённое чтение. Разные ревизии или версии конфигурации выполняются независимо. Для этой карты сохраняется один текущий слот на ключ. Завершение старой работы не должно удалить новую запись.

Сохранить личные проверки verify до и после shared и проверку общим токеном внутри чтения. Не менять [проверку дескриптора](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/core/sourceVersion.ts#L24-L36), проверку версии Rights.xml и ревизии, правила применимости прав и получение состава объектов расширений. Не использовать путь или имя роли как замену targetKey.
