# Единый API и примеры перехода

[К заданию](00-index.md) · [Выбор компонента и внутренние операции](01-architecture.md)

## Форма вызова

1. Один раз создать экземпляр в поле владельца или в начале операции. Выбрать политику фабрикой. Для неизменного вычисления обычного или слабого кэша передать функцию при создании.
2. Получить значение через `getOrCompute`. Если вычисление зависит от контекста обращения, передать его последним аргументом переносимого вызова. При привязанной фабрике передавать только ключ. Тип экземпляра разрешает ровно одну форму.
3. Для Host обязательны метка и токен читателя. Условие удержания задаёт создатель записи. При совпадении экземпляра, ключа и метки все читатели обязаны быть [совместимы](01-architecture.md). Не требовать у обычных потребителей фиктивных меток, токенов или набора флагов.

Ниже контракт для реализации. Вспомогательные типы показывают поверхность объектов. Их не требуется экспортировать по отдельности.

## Переносимый вход `cache/cache.ts`

```ts
type Lazy<K, V> = { getOrCompute(key: K, compute: (key: K) => V): V };
type Bound<K, V> = { getOrCompute(key: K): V };
type Reset<K> = { delete(key: K): void; clear(): void };
type Inspect<K, V> = { peek(key: K): V | undefined; values(): IterableIterator<V> };
type Strong<K, V> = Reset<K> & Inspect<K, V> & {
    entries(): IterableIterator<[K, V]>;
};

declare function createCache<K, V>(): Lazy<K, V> & Strong<K, V>;
declare function createCache<K, V>(compute: (key: K) => V): Bound<K, V> & Strong<K, V>;
declare function createWeakCache<K extends object, V>(): Lazy<K, V> & Reset<K>;
declare function createWeakCache<K extends object, V>(
    compute: (key: K) => V
): Bound<K, V> & Reset<K>;

type SourceEntry = Promise<unknown> | { readonly result: Promise<unknown> };
declare function createSourceCache<K extends string, V extends SourceEntry>():
    Lazy<K, V> & Inspect<K, V> & {
        seedIfAbsent(key: K, create: () => V): void;
    };
```

`peek` не вычисляет значение. Итерирование нужно для адресной очистки дерева, освобождения ресурсов и подбора проекций. Слабый кэш не перечисляет ключи. Удаление и сброс не вызывают `dispose` предметных объектов вместо владельца.

При создании записи Source один раз наблюдать исходный Promise либо `entry.result`. Вернуть исходный объект с живыми зависимостями. Ошибку проверять существующим распознаванием `staleSource`. Для Q2 `seedIfAbsent` вызывает фабрику только при отсутствии записи и вставляет уже подготовленную проекцию без наблюдения за `result`. Ленивый getter при вставке читать нельзя. Общедоступный произвольный `set` не нужен.

## Вход Host `cache/hostCache.ts`

`Token` обозначает существующий `vscode.CancellationToken`. Тип `T` определяет созданный экземпляр. Оба метода чтения сразу реализуют F3.

```ts
type Read<T> = (active: Token) => Promise<NoInfer<T>>;
type Args<K, T> = [key: K, stamp: string, token: Token, read: Read<T>];
type Host<K, T> = {
    readonly getOrCompute: (...args: [...Args<K, T>, reusable: (value: T) => boolean]) => Promise<T>;
    peekReady(key: K): Promise<T> | undefined;
    copyReadyFrom(prior: Host<K, T>, token: Token, include: (key: K) => boolean): void;
};
declare function createHostCache<K extends string, T>(): Host<K, T>;
declare function createPendingHostCache<K extends string, T>(): {
    readonly getOrCompute: (...args: Args<K, T>) => Promise<T>;
};
```

В обеих поверхностях Host объявить `getOrCompute` как свойство с типом функции. Тогда `strictFunctionTypes` проверяет и присваивание экземпляров с разной шириной `T`. Метод с теми же параметрами допускает опасное расширение. `NoInfer` сохраняется для проверки самого чтения. Форма вызова у потребителя не меняется.

- Опубликовать запись до запуска чтения. Читатели одного ключа и метки делят работу. У каждого собственный токен, у чтения общий. Отмена одного завершает только его ожидание. Последний ушедший снимает свою незавершённую запись и отменяет общую работу. Освобождать подписки при выходе и источник токена при завершении.
- При смене метки защитить новую запись от позднего завершения старой. Существующие читатели старой работы сохраняют своё ожидание. Каждый отказ и непригодный успех освобождают только соответствующую запись.
- `peekReady` возвращает Promise готового результата без запуска чтения. `copyReadyFrom` проверяет отмену перед фильтром каждого ключа и переносит только готовые подходящие записи вместе с меткой и Promise. Не переносить выполняющиеся операции и чужих читателей. Карты и внутренний тип записи не выдавать наружу.
- В S7 разделить области по `ProjectRef` и затем по ссылке на неизменяемый каталог, возвращённый S6. Для каждого уровня применять `createWeakCache`. Внутри оставить `createHostCache` с ключом `source.key` и меткой из ревизии, версии конфигурации и метки среды. Например, после настройки владельцем выбирать `byProject.getOrCompute(project).getOrCompute(catalog)`. Один каталог продолжает делить работу. Разные каталоги не объединять даже при одинаковом `valid`. При изменении данных каталога нужен новый объект.
- Для S7 удерживать результат только при `value.complete && catalog.valid`. Условие относится к каталогу создателя. В S8/S9 политика снятия задана самим компонентом.

## До и после на действующих потребителях

Фрагменты показывают замену операций. Названия локальных переменных в примерах сокращены. Условия доступа, зависимости и проверки снимка сохраняются.

### Панель и планировщик

В `issuesTreeProvider` вместо `getOrCreate(rules, group, buildRules)` привязать построение один раз и использовать `rules.getOrCompute(group)`. Удаление листьев выполняется обходом `entries()`. В планировщике вместо локального метода `ruleSource(job, id)` с картой и вызовом `getOrCreate` создать поле задания и получать токен напрямую.

```ts
ruleSources: createCache<string, vscode.CancellationTokenSource>(() => new vscode.CancellationTokenSource())
```

```ts
const token = job.ruleSources.getOrCompute(id).token;
job.ruleSources.getOrCompute(id).cancel();
```

Это два разных места использования. Отмена и освобождение всех источников остаются ответственностью задания.

### Исполнение и API правил

```ts
// До
private readonly ruleProjects = new WeakMap<ProjectRef, ProjectRef>();
const ruleProject = getOrCreate(this.ruleProjects, project, key => freezeSnapshot(structuredClone(key)));

// После
private readonly ruleProjects = createWeakCache((p: ProjectRef) => freezeSnapshot(structuredClone(p)));
const ruleProject = this.ruleProjects.getOrCompute(project);
```

В M1 заменить карту с `getOrCreateSource` на `createSourceCache<string, Promise<SourceValue>>()`. Регистрацию не прятать внутрь фабрики промаха.

```ts
usedMetadataReads.add(key);
return metadataReads.getOrCompute(key, () => metadataTransport(id, request).then(freezeSnapshot));
```

### Источники и перенос результатов

```ts
// До
private readonly pending = new Map<string, Entry<readonly QueryTableSchema[] | undefined>>();
await shared(this.pending, key, fingerprint, token, readCached, () => false);

// После
private readonly pending = createPendingHostCache<string, readonly QueryTableSchema[] | undefined>();
await this.pending.getOrCompute(key, fingerprint, token, readCached);
```

Ветка `forMember` по-прежнему обходит это чтение. Для S2–S4 вместо вложенной карты с `Entry` и `readyEntry(cache.get(key))?.value` использовать готовый объект.

```ts
const inventories = createWeakCache((_: ProjectRef) => createHostCache<string, Composition>());
const cache = inventories.getOrCompute(project);
const previous = cache.peekReady(key);
```

Вместо ручного цикла с проверкой отмены, проверкой состояния и `set` остаётся предметный отбор.

```ts
if (prior?.stamp === stamp) {
    current.properties.copyReadyFrom(prior.properties, token, key => current.byKey.has(key));
}
```

Простое подключение оценивается вместе с созданием экземпляра. Сложное чтение сохраняет параметры, которые реально определяют результат. Не сжимать предметную логику в одну строку ради метрики.
