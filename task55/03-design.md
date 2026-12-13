# 03 — Контракт и 11 мест применения

[#55](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/55) · [Содержание](00-index.md) · [Исходники 52b0645](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle)

## ID-055-01 · Общий модуль

Добавить `src/features/codeStyle/core/cache.ts`. По [границам #54](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/54) в core размещены общие операции вроде [freezeSnapshot](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/core/freezeSnapshot.ts). Две связанные операции используют один алгоритм и помещаются в одном файле. Размещение в presentation связало бы будущих потребителей с UI, а вынос в src/shared расширил бы область изменений за пределы Code Style.

Экспортировать только `getOrCreate` и `createWeakCache`. Подключать напрямую из `../core/cache`. Модуль не имеет импортов, состояния уровня модуля, доступа к VS Code, диску или часам. Не добавлять публичный API расширения, реэкспорты, отдельные настройки, зависимости, ловушки прототипов и новые точки сборки. При будущей необходимости внешняя библиотека останется деталью внутреннего модуля.

### Девять существующих карт

Когда владелец обходит коллекцию, иногда читает её без создания значения или передаёт контекст конкретного вызова, использовать getOrCreate. Ниже пример сигнатуры. Запись типов можно упростить при сохранении проверок.

```ts
interface Cache<K, V> {
    get(key: K): V | undefined;
    has(key: K): boolean;
    set(key: K, value: V): void;
}

export declare function getOrCreate<K, V>(
    cache: Cache<K, V>, key: NoInfer<K>, create: (key: NoInfer<K>) => NoInfer<V>
): V
```

- Выводить K и V из имеющейся карты. Один вызов подходит для Map и WeakMap без приведения типов у потребителя. Неверный ключ или результат фабрики должен отвергаться компилятором. Не расширять V до объединения с ошибочным типом.
- Прочитать значение один раз. При результате, отличном от undefined, сразу вернуть его. Только для undefined уточнить наличие ключа через has. Сохранённые undefined, null, false, 0 и пустая строка равноправны с объектами. При попадании не вызывать фабрику и set.
- При отсутствии вызвать фабрику ровно один раз с исходным ключом, записать и вернуть полученное значение. Если фабрика выбросила исключение, передать его без записи. Следующий вызов вправе повторить вычисление.
- Вспомогательной функции не держать ссылок на коллекции, ключи или фабрики после возврата. Коллекции и их сброс принадлежат вызывающему коду. Фабрики потребителей не меняют ту же запись во время вычисления. В контракт не входят рекурсия, координация Promise, версии и отмена.

### Два готовых объекта со слабым ключом

Если вычисление зависит от ключа и стабильного контекста владельца, а записи нужно удалять выборочно и целиком, один раз создать объект через следующую фабрику.

```ts
export declare function createWeakCache<K extends object, V>(create: (key: K) => V): {
    getOrCreate(key: K): V;
    delete(key: K): boolean;
    clear(): void;
};
```

- Один экземпляр на владельца. Приватная WeakMap и неизменная фабрика. Метод getOrCreate делегирует общей операции с текущей картой и исходной фабрикой, без второй реализации проверки попадания.
- delete возвращает результат WeakMap.delete. clear заменяет карту новой без обхода. Не сохранять старую карту в привязанном методе, не заводить реестр ключей. После clear тот же объект ключа потребует нового вычисления. Сам экземпляр кэша остаётся прежним.
- Не захватывать документы, текущий выбор палитры и отдельные узлы в долгоживущей фабрике. Ключ поступает аргументом. Реальные потребители этой формы — только items и cache ниже.

## ID-055-02 · Панель замечаний в [issuesTreeProvider.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L234-L291)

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

### Готовый объект для элементов дерева

В [getTreeItem](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L277-L291) вместо двух вложенных веток чтения и записи разместить логику построения в одном месте. Пример внутри провайдера.

```ts
private readonly items = createWeakCache((node: IssuesTreeNode) =>
    issuesTreeItem(node, this.extensionUri, name =>
        getOrCreate(this.metadataIcons, name, () => metadataSvgIcon(this.extensionUri, name))));

getTreeItem(node: IssuesTreeNode): vscode.TreeItem {
    return this.items.getOrCreate(node);
}
```

Фабрика выполняется лениво. Поля extensionUri и metadataIcons читать при вызове, когда конструктор уже отработал. При построении правил и файлов читать текущие summary и classifyFile, которые меняются при сбросе. При очистке вызвать this.items.clear(). Прежние вызовы this.items.delete(node) остаются на своих местах.

Сохранить условия видимости, проверку принадлежности группе, count, обработку dirty и порядок synchronize до ленивого создания. В [синхронизации](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L126-L207) и [освобождении веток](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L221-L232) чтение отсутствующей записи должно оставить её отсутствующей. Не применять getOrCreate при просмотре уже построенных узлов.

Оставить на местах обновление счётчиков, delete при изменении узла, освобождение листьев и их элементов при сворачивании, [очистку карт и сброс items](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issuesTreeProvider.ts#L80-L99) при сбросе. Скрытие очищает, повторный показ и видимая смена группировки перестраивают дерево. Смена режима при скрытой панели учитывается при следующем показе. Сохранить dispose, стабильные id, порядок детей, подписи, иконки и события.

## ID-055-03 · Остальные потребители и границы данных

### Классификатор файлов · [issueFileMetadata.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/issueFileMetadata.ts#L193-L220)

Сохранить WeakMap внутри каждого createIssueFileClassifier. По объекту ProjectRef один раз получить подготовленные пути и таблицу описаний источников. Проверки контекста и пути выполнить до обращения к карте. Конкретный файл, выбор источника, формат, корень и классификацию проверять при каждом вызове. Новый снимок с тем же именем проекта или новый классификатор начинает со своей записи.

### Редактор · [editorIssueDecorations.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/editorIssueDecorations.ts#L83-L106)

Обе карты создаются заново внутри refresh. Сначала проверить тип файла, affected и isDirty. Несохранённый документ должен получить очистку декораций без чтения результатов. Оставить запрос issues внутри фабрики для документа. Несколько окон одного документа разделяют результат, а разные документы одного URI могут использовать общий список замечаний.

```ts
const decorations = getOrCreate(decorationsByDocument, document, () => {
    const issues = getOrCreate(issuesByUri, uri, () => this.store.getIssues({ uri, status: 'current' }));
    return this.buildDecorations(document, issues);
});
this.apply(editor, decorations);
```

Применять результат к каждому редактору даже при попадании. Группировка byRange и выбор важности остаются частью buildDecorations.

### Дерево метаданных · [metadataPresentation.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/metadataPresentation.ts#L102-L158)

Сохранить проверку допустимости узла и регистрацию каждого отрисованного элемента в rendered, включая повторные обращения к общей цели. Заменить поле на `private readonly cache = createWeakCache(metadataPresentation)`. Вместо ручного блока get, вычисления и set использовать `const status = this.cache.getOrCreate(target)`. Включать в кэш и neutral. Ключом служит сам объект PresentationTarget. Выбор диагностики раздела или поля, подсказки и значка выполняется для конкретного элемента. Не кэшировать готовый декорированный узел по цели.

На событии изменения для каждого подходящего элемента удалить соответствующую цель **до** refresh(item). Сохранить этот порядок и при синхронной отрисовке. Не объединять удаления по цели. Сохранить отбор по URI и текущему проекту, а также существующую реакцию на смену правил и проектов. clearRenderedItems очищает и индекс rendered, и кэш статусов вызовом this.cache.clear(). Значки и файлы при этом сохраняются. Не затрагивать слабую связь targetSources или отдельную проверку версии в savedPropertyDiagnostics.

### Палитра свойств · [metadataPaletteAdapter.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/metadataPaletteAdapter.ts#L17-L37)

Сохранить слабый ключ — сам объект child. Проверки owner, допустимости коллекции и имени табличной части выполнить до чтения кэша, в том числе для ранее встречавшегося child. Создавать цель через withMetadataSource и storedFieldTypeKey только при промахе. Каждый child принадлежит своему неизменяемому владельцу. Срок жизни модульной childTargets не меняется. Сохранить проверку владельца палитры и актуальности асинхронных ответов. Не переносить в неё владельцев по строковому имени, диагностику, состояние редактора или наблюдатели файлов.

### Значки · [metadataBadge.ts](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/52b0645d234e1697c733394e5cc14cb88f7d9786/src/features/codeStyle/presentation/metadataBadge.ts#L40-L67)

Внутри variant одна операция для ключа stableHash(source, theme, state). Сохранить расчёт обеих тем и размещение файлов в прежнем подкаталоге хранилища. Чтение, преобразование и запись SVG выполняются только внутри фабрики. При успехе она возвращает URI. Сохранить существующий локальный catch с предупреждением и возвратом undefined. Это запоминаемый результат для конкретного ключа и экземпляра. Если хотя бы одна тема не получена, вернуть исходный base.

Общая библиотека не должна подавлять исключения. В данном месте сам потребитель осознанно превращает обрабатываемую ошибку в значение. Не вводить повторных попыток при перерисовке, общей очистки диска или нового формата файлов.

### Ограничения

Изменять только общий модуль Code Style, шесть перечисленных потребителей и относящиеся к ним тесты Code Style. Сохранить поведение, формат данных, сроки жизни и точки сброса. Оставить на месте индексы, группировки, подписки и файловую логику. Не менять md-sparrow, остальной Platform Tools, MCP, API 2, исполнение правил, Worker, анализаторы и источники. Не добавлять зависимостей, асинхронных механизмов, TTL, LRU или глобального менеджера.

Библиотека не должна вести собственный журнал ключей, собирать телеметрию или сохранять пути, замечания и ссылки на объекты во внешнем хранилище. Единственные записи на диск в этих сценариях — прежние действия потребителя SVG. Не добавлять общие кэши по имени проекта, пути или названию поля.
