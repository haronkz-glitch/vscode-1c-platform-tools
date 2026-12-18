# Обезличенная трасса #81

Горячий проход УТ 8/12, 48,179965 с, ревизия [e4fef27a](https://github.com/haronkz-glitch/vscode-1c-platform-tools/tree/e4fef27a55d71447709671fc97fe9fb34dcca2cb/src/test/codeStyle/profile). [Отчёт](../report.md) · [Агрегаты и сводка CPU](../profile.json)

Каждый файл — отдельный JSON в gzip. Для анализа понадобятся все 11 файлов.

- `scan.json.gz` содержит границы измерения, параметры, задержки таймера и GC Host.
- `thread--1.json.gz` — диспетчер, `thread-0.json.gz` — Host, `thread-1.json.gz` … `thread-8.json.gz` — вычислители.
- `dispatch` содержит 912 812 записей новой трассы. В каждой строке сначала идут тип и монотонное время в мс. Состав остальных полей зависит от типа. Формат задаёт [dispatchTrace.cjs](https://github.com/haronkz-glitch/vscode-1c-platform-tools/blob/e4fef27a55d71447709671fc97fe9fb34dcca2cb/src/test/codeStyle/profile/dispatchTrace.cjs). Для связи сообщений используйте поколение, экземпляр Worker, taskId и requestId. Для жизненного цикла операции используйте operationId.
- `events` содержит 295 262 записи исходных датчиков. В `spans` хранится 403 720 интервалов вида `[имя, начало, конец]`. Значения времени даны в мс на общей шкале. Для времени от начала прохода вычтите `Number(scan.start) / 1e6`. Границы start и end хранятся строками в наносекундах.
- В `groups` и `layers` ключи, версии и имена заменены на стабильные внутри этого набора идентификаторы. Приведение имён разделов к нижнему регистру соответствует агрегатору. Таблица соответствий и индивидуальные CPU-профили исключены.

## Офлайн-проверка

Распакуйте все файлы gzip в один пустой каталог. Для агрегатора ревизии e4fef27a создайте в этом каталоге пустой файл `out/worker.cjs`. Агрегатор открывает его для сопоставления CPU-сэмплов с модулями. В этом наборе сэмплы исключены, поэтому достаточно пустого файла.

Из корня репозитория на указанной ревизии выполните в PowerShell, подставив каталог распакованных JSON и путь к опубликованному profile.json.

~~~powershell
node -e "const fs=require('fs'),path=require('path'),dir=process.argv[1],read=f=>JSON.parse(fs.readFileSync(f,'utf8')),p=read(process.argv[2]),r=require('./src/test/codeStyle/profile/aggregate.cjs').aggregate(dir,read(path.join(dir,'scan.json')));for(const k of Object.keys(r))if(k!=='cpu')require('assert/strict').deepEqual(r[k],p[k],k);console.log('OK')" "<каталог>" "<profile.json>"
~~~

При публикации все поля, возвращаемые агрегатором, кроме CPU, совпали с исходным профилем. Дополнительный прогон УТ для проверки не требуется.
