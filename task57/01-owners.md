# 01 — Владельцы и границы совместного чтения

[#57](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/57) · [Содержание](00-index.md) · [Библиотека #55](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task55/03-design.md) · [Контракт #56](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/Tasks/task56/02-contract.md)

## Восемь существующих вызовов

У каждого владельца собственное хранилище. Ключ находит запись, метка версии (stamp) разрешает её повторное использование. В таблице указаны составляющие ключей. Сохранить существующие выражения, порядок, нормализацию и способ сериализации.

| Место | Владелец и ключ | Метка версии | После успеха |
|---|---|---|---|
| S1 [metadataInventory.get](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/metadataInventory.ts#L111-L155) | Снимок ProjectRef, source.key | revision, двоеточие, версия входного файла | Только complete. Не подменять на objectsComplete |
| S2 [metadataComposition.prepare](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/composition/metadataComposition.ts#L154-L183) | ProjectRef, ключ первого корня или local с ключом источника | revision плюс stamp композиции из ключей корней, неподтверждённых источников, версий входов, jarPath и runtimeSalt | Только inventoryComplete |
| S3 [readGroup](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/composition/metadataComposition.ts#L215-L234) | Композиция, пара view и targetKey | Версии всех кандидатов по порядку | Сохранить |
| S4 [read](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/composition/metadataComposition.ts#L237-L249) | Композиция, targetKey объекта | Версия объекта | Сохранить после проверки имени и вида DTO |
| S5 [metadataConsumers](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/composition/metadataConsumers.ts#L121-L162) | Композиция, documentPostingRegisters | Версии документов в существующем порядке | Сохранить индекс |
| S6 [roleRightsSource, каталог](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/rights/roleRightsSource.ts#L65-L72) | Экземпляр поставщика, labels | jarPath и runtimeSalt | Только valid |
| S7 [состав прав](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/rights/roleRightsSource.ts#L71-L78) | ProjectRef, source.key | revision, configurationVersion и метка каталога | complete и catalog.valid одновременно |
| S8 [данные прав](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/rights/roleRightsSource.ts#L94-L115) | Экземпляр поставщика, прежний префикс и targetKey | К прежнему salt из метки каталога, schemaVersion, rightsVersion, targetVersion добавить revision и configurationVersion только для S8 по ID-057-06 | Делить лишь выполняющееся чтение. Внутренний cachedByFiles сохраняет собственные правила |

Условия последнего столбца определяют, можно ли оставить значение для следующего вызова. Не отбрасывать неполный успешный результат для уже присоединившихся потребителей. При несовпадении метки начинать новую работу по ключу. При любом отказе освобождать **свою** запись, в том числе при staleSource. Старое завершение не вправе менять новую запись.

## Девятое место — схемы таблиц

В [queryMetadataSource.readLayer](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/queries/queryMetadataSource.ts#L131-L159) сохраняется полный ключ одновременного чтения `${cacheKey}:${revision}:${fingerprint}`. Он включает проект, источник, файл объекта, корни, ревизию и отпечаток. Как и при [прежнем readTables](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/sources/metadata/queries/queryMetadataSource.ts#L191-L207), две версии могут исполняться одновременно. Для A → B → A последнее обращение к ещё выполняющейся A должно присоединиться к A. Если вынести версию в перезаписываемую метку одного слота, A запустится второй раз.

**S9** разделяет только ожидание. После завершения новый запрос снова проходит проверку cachedByFiles. Не удерживать схему на уровне общего чтения. Сохранить отдельный путь forMember и правила словаря имён, у которого при смене версии используется один заменяемый слот.

## Почему версии проверяет каждый читатель

Метка отвечает за выбор выполняемой операции. Проверки владельца подтверждают, что конкретный потребитель может использовать результат. Сохранить контроль принадлежности проекту, вида и имени объекта, схемы, полей, файлов и источников, учёт зависимостей через fileVersion, проверки persistedVersion, verifyDescriptorVersion и ревизий до и после чтения по прежним правилам. Не заменять их попаданием в кэш. Не передавать между проектами изменяемое состояние, наборы зависимостей или личные токены.
