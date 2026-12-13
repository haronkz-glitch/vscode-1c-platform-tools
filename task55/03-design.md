# 03 — Контракт и пять мест применения

[#55](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/55) · [Содержание](00-index.md) · [Исходники 52b0645](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle)

## ID-055-01 · Общая операция

Добавить `src/features/codeStyle/core/cache.ts`. По [границам #54](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/54) в core размещены общие операции вроде [freezeSnapshot](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/core/freezeSnapshot.ts). Для одной функции достаточно одного файла. Размещение в presentation связало бы будущих потребителей с UI, а вынос в src/shared расширил бы область изменений за пределы Code Style.

Единственный экспорт модуля — синхронная функция `getOrCreate(cache, key, create)`. Подключать напрямую из `../core/cache`. Функция не требует импортов, состояния уровня модуля, доступа к VS Code, диску или часам. Не добавлять публичный API расширения, реэкспорты, отдельные настройки, зависимости, ловушки прототипов и новые точки сборки. При будущей необходимости внешняя библиотека останется деталью внутреннего модуля.

Пример формы контракта. Конкретную запись типов можно упростить при сохранении проверок.

```ts
interface Cache<K, V> {
    get(key: K): V | undefined;
    has(key: K): boolean;
    set(key: K, value: V): void;
}

export function getOrCreate<K, V>(
    cache: Cache<K, V>, key: NoInfer<K>, create: () => NoInfer<V>
): V
```

- Выводить K и V из имеющейся карты. Один вызов подходит для Map и WeakMap без приведения типов у потребителя. Неверный ключ или результат фабрики должен отвергаться компилятором. Не расширять V до объединения с ошибочным типом.
- Прочитать значение один раз. При результате, отличном от undefined, сразу вернуть его. Только для undefined уточнить наличие ключа через has. Сохранённые undefined, null, false, 0 и пустая строка равноправны с объектами. При попадании не вызывать фабрику и set.
- При отсутствии вызвать фабрику без аргументов ровно один раз, записать и вернуть полученное значение. Если фабрика выбросила исключение, передать его без записи. Следующий вызов вправе повторить вычисление.
- Не держать ссылок на коллекции, ключи или фабрики после возврата. Коллекции и их сброс принадлежат вызывающему коду. Фабрики пилота не меняют ту же запись во время вычисления. В контракт не входят рекурсия, координация Promise, версии и отмена.

## ID-055-02 · Пилот в [issuesTreeProvider.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L234-L291)

| Место | Коллекция и ключ | Что выполнять только при промахе |
|---|---|---|
| getLeaves | leaves, FileNode | Получение замечаний и построение IssueNode[] с прежними id и правилом |
| getChildren, group | rules, GroupNode | Поиск группы в текущей сводке, создание и сортировка правил |
| getChildren, rule | files, RuleNode | Чтение файлов и создание IssueTreeRuleFiles. Возвращать его актуальное поле children |
| getTreeItem | items, объект узла в WeakMap | Формирование TreeItem с прежним callback иконки |
| Внутри callback | metadataIcons, имя | Вызов metadataSvgIcon с тем же extensionUri |

### Пример раскрытия правила

Сейчас шесть строк в [ветке rule](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L262-L267).

```ts
let files = this.files.get(node);
if (!files) {
    files = new IssueTreeRuleFiles(node, this.service!.getIssueTreeFiles(node, true), this.classifyFile);
    this.files.set(node, files);
}
return files.children;
```

Вариант замены с сохранением объекта, который обновляется при изменениях состава.

```ts
return getOrCreate(this.files, node, () =>
    new IssueTreeRuleFiles(node, this.service!.getIssueTreeFiles(node, true), this.classifyFile)).children;
```

### Пример двух вложенных чтений

В [getTreeItem](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L277-L291) внешний промах создаёт элемент, а внутренний может вернуть иконку, уже вычисленную для другого узла.

```ts
return getOrCreate(this.items, node, () =>
    issuesTreeItem(node, this.extensionUri, name =>
        getOrCreate(this.metadataIcons, name, () => metadataSvgIcon(this.extensionUri, name))));
```

Для остальных мест оставить фабрики рядом с предметной логикой. Одну-две строки должна занимать типовая работа с кэшем. Не сжимать сортировку, построение объектов и другие вычисления ради ограничения по строкам.

## ID-055-03 · Срок жизни и границы

Сохранить условия видимости, проверку принадлежности группе, count, обработку dirty и порядок synchronize до ленивого создания. В [синхронизации](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L126-L207) и [освобождении веток](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L221-L232) чтение отсутствующей записи должно оставить её отсутствующей. Не применять getOrCreate при просмотре уже построенных узлов.

Оставить на местах обновление счётчиков, delete при изменении узла, освобождение листьев и их элементов при сворачивании, [очистку карт и замену WeakMap](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L80-L99) при сбросе. Скрытие очищает, повторный показ и видимая смена группировки перестраивают дерево. Смена режима при скрытой панели учитывается при следующем показе. Сохранить dispose, стабильные id, порядок детей, подписи, иконки и события.

Других потребителей не подключать. В частности, не менять данные классификатора, обработку ошибки в MetadataBadgeCache, файлы SVG, IssueTreeRuleFiles, IssueStore, индексы, обработчики MCP или асинхронное чтение метаданных.

## Ожидаемая экономия

Четыре блока исходника (235–241, 253–259, 262–267, 278–290) занимают 33 строки и содержат пять операций. Предварительный расчёт для компактного варианта — около 12 строк в панели, одна строка импорта и примерно 13 строк модуля. Разница около семи производственных строк. Это оценка, которую нужно подтвердить по фактическому diff. Главный результат — одна реализация вместо пяти, без роста сложности в остальных компонентах.
