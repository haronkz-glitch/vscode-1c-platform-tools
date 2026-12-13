# 07 — Как повторить эксперименты

[#58](https://github.com/haronkz-glitch/vscode-1c-platform-tools/issues/58) · [Содержание](00-index.md) · Ревизия `50c9034`

Инструменты [probes](probes) принадлежат только исследованию. В сборку расширения, тестовый профиль и пользовательские правила они не входят. Сохранённые снимки [скорости](probes/data/speed.json), [памяти](probes/data/memory.json) и [частичных запусков](probes/data/partial.json) содержат измерения без локальных путей среды.

Использовать чистое рабочее дерево main на 50c9034 с четырьмя локальными коммитами, установленными зависимостями, собранным out/codeStyle/sdbl и Node.js 26.13.1. Для стендов памяти важны неизменённые исходники рабочей версии: из Git подставляются только отличающиеся модули. Запускать по отдельности без других нагрузок. Команды для PowerShell из корня проекта. Скопировать каталог экспериментов из ветки Tasks во временный каталог, не переключая main.

```powershell
$lab = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("audit58-" + [guid]::NewGuid()))
git archive --format=tar --output="$lab/probes.tar" Tasks task58/probes
tar -xf "$lab/probes.tar" -C $lab.FullName
$p = Join-Path $lab.FullName 'task58/probes'
node "$p/composition.cjs"
node "$p/rights.cjs"
node "$p/s1-retry.cjs" 52b0645
node "$p/s1-retry.cjs" 50c9034
node --expose-gc "$p/bench.cjs"
```

Первые два сценария запускают исходную и текущую реализации, а затем проверяют виртуальную правку. guard — опыт в памяти процесса, он не изменяет файлы репозитория. Вариант не моделирует личную отмену во время проверки версии. Последний скрипт сообщает путь к временным raw.json и summary.json. Его --smoke выполняет только проверку работоспособности. Для сопоставления #57 с #56 нужно брать пары по r и test из сырых данных. Сводка самого скрипта сравнивает каждый вариант с 52b0645.

```powershell
$m = Join-Path $p 'memory'
node "$m/build.cjs"
foreach ($rev in '52b0645','5328d9e','a506db9','50c9034') {
    foreach ($i in 1..3) {
        $json = node --expose-gc "$m/probe.cjs" $rev
        if ($LASTEXITCODE) { throw "probe $rev" }
        [IO.File]::WriteAllText("$m/$rev-$i.json", ($json -join [Environment]::NewLine))
    }
}
node "$m/summary.cjs"
foreach ($i in 1..3) {
    node --expose-gc "$m/partial.cjs" 52b0645
    node --expose-gc "$m/partial.cjs" 50c9034
    node --expose-gc "$m/partial.cjs" 50c9034 split
}
```

В partial.cjs вычесть heapUsed в warmRemoved из значения каждой последующей точки в том же процессе и разделить на 1 048 576. Взять медиану трёх разностей. split — контрольный перехват ticket только в этом процессе. Для проверки логики сравнить alive, owners, pairs и reads. Стенды создают временные данные в системном TEMP, включая каталоги audit58speed-* и task58-partial-*. Автоудаление не заложено.

Для F3 использовать примеры из [технического ревью](03-api.md) как виртуальные TypeScript-файлы с импортом shared и Entry из sources/metadata/sharedMetadataRead, типом token из vscode и флагом noEmit. Ожидание: до изменения сигнатуры несовместимая фабрика компилируется, после ограничения вывода типа должна быть отклонена. Это отдельный эксперимент с компилятором.
