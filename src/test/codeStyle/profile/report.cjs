const fs = require('node:fs');
const path = require('node:path');
const { dispatchReport } = require('./dispatchReport.cjs');
const ms = n => (n ?? null) === null ? '—' : n.toFixed(3);
const seconds = n => ms(n / 1000) + ' с';

function markdown(data) {
	if (![1, 2].includes(data.format) || !['simple', 'detailed', 'compare'].includes(data.mode)) { throw Error('Unknown profile format or mode'); }
	const { mode, result: r, operations: op, counters: c, parameters: p, environment: env } = data;
	const compare = mode === 'compare';
	const detailed = mode === 'detailed';
	const lines = ['# ' + (data.hot ? 'Горячий' : 'Холодный') + ' профиль УТ · ' + mode, '',
		'Полный анализ — **' + seconds(data.elapsedMs) + '**. ' + ((data.firstMs ?? null) === null ?
			'События commit с непустыми issueBuckets не было.' : 'Первое замечание — ' + ms(data.firstMs) + ' мс.'),
		(data.hot ? '54,756' : '94,952') + ' с в #74 — ориентир. По этим двум запускам нельзя измерить накладные расходы датчиков.', ''];
	if (data.hot) {
		const same = ['pairs', 'issues'].every(k => data.warmup[k].sha256 === r[k].sha256);
		lines.push('Полный прогрев в том же процессе исключён из измерения. Сверка SHA-256 пар и замечаний с прогревом — ' +
			(same ? 'совпадение.' : '**расхождение**.'), '');
	}
	const table = (headers, rows) => {
		lines.push('| ' + headers.join(' | ') + ' |', '|' + '---|'.repeat(headers.length));
		for (const row of rows) { lines.push('| ' + row.join(' | ') + ' |'); }
		lines.push('');
	};
	if (detailed && !data.dispatchProfile) {
		lines.push('## Где проверить возможность ускорения', '');
		const candidates = Object.entries(op).filter(([key]) =>
			/^(members\.|query\.(readLayer|composeQueryTables|fieldType)|rights\.(filter|compose|read)|store\.commit|external\.|enumerate\.|bsl\.|worker\.(restore|result)|request\.to)/.test(key));
		const seen = new Set();
		for (const [name, stats] of candidates.sort((a, b) => b[1].union - a[1].union)) {
			const area = name.split('.')[0];
			if (seen.has(area)) { continue; }
			seen.add(area);
			const idea = ({
				members: 'Проверить повторную подготовку полей одной группы при разных выборках.',
				query: 'Проверить повторную сборку таблиц по одним слоям и достройку типов.',
				rights: 'Сопоставить фильтрацию записей с чтением прав и построением состава.',
				store: 'Сравнить проверку входов с применением и публикацией результатов.',
				external: 'Проверить, какие вызовы можно исключить повторным использованием уже полученных данных.',
				enumerate: 'Проверить влияние заполнения очереди на доступность следующих порций.',
				bsl: 'Проверить распределение задержек чтения и декодирования.',
				worker: 'Проверить размер результата и стоимость его восстановления.',
				request: 'Проверить задержку обработчика и размер передаваемых ответов.'
			})[area];
			const intersections = [];
			if (area !== 'external') { intersections.push('с внешними вызовами ' + seconds(stats.external)); }
			if (area !== 'enumerate') { intersections.push('с перечислением ' + seconds(stats.enumeration)); }
			lines.push('- **' + name + '** — ' + stats.count + ' вызовов, объединение ' + seconds(stats.union) +
				'. Пересечение ' + intersections.join(', ') + '. ' + idea);
			if (seen.size === 3) { break; }
		}
		lines.push('', 'Ранжирование по времени с хотя бы одним открытым вызовом в каждой группе. Это не CPU и не потенциальная экономия. Предложения выше — гипотезы.', '');
	}
	lines.push('## Контроль результата', '');
	const checks = { targets: [18891, r.targets], pairs: [168430, r.pairs.count], issues: [574522, r.issues.count],
		status: ['partial', r.status], unchecked: [4489, r.unchecked], errors: [0, r.errors],
		rules: [18, r.rules], sources: [3, r.sources], checkMode: ['all', r.checkMode] };
	if (detailed) { for (const k of ['groups', 'retryPairs', 'inventoryRetry', 'acceptIO']) { checks[k] = [k === 'groups' ? 18891 : 0, c[k]]; } }
	table(['Показатель', '#74', 'Сейчас', 'Сверка'], Object.entries(checks).map(([k, [a, b]]) => [k, a, b, a === b ? 'совпало' : '**расхождение**']));
	if (r.errorDetails) { lines.push('Состав ошибок и непроверенных пар сохранён в `exceptions.json`.', ''); }
	for (const [title, value] of [['Пары', r.pairs], ['Замечания', r.issues]]) {
		lines.push(title + ' — ' + (value.identical === null ? 'только счётчики, идентичность не доказана' :
			value.identical ? 'побайтное совпадение с #74' : '**расхождение с #74**') + '. SHA-256 · `' + value.sha256 + '`', '');
	}
	lines.push('## Условия', '', data.date + ' · ' + data.corpus + ' · SHA `' + data.revision + '`',
		'', 'Стенд `' + data.bench + '`', '', 'Правила `' + data.rulesSha256 + '`', '', 'Настройки `' + data.settingsSha256 + '`', '');
	table(['Параметр', 'Значение'], Object.entries({ ...p, ...env }));
	if (data.bundleSha256) { lines.push('Отпечаток диагностической сборки `' + data.bundleSha256 + '`.', ''); }
	if (data.worktreeSha256) { lines.push('Отпечаток продуктовых изменений рабочей копии `' + data.worktreeSha256 + '`.', ''); }
	if (compare) {
		dispatchReport(data, lines, table, ms);
		const { cpu, rules, analyses, heavy } = data.comparison;
		lines.push('## CPU ?? ???????', '');
		table(['?????', '????????', 'User, ??', 'System, ??', '???????', '????. ????????, ??'],
			Object.entries(cpu).map(([id, v]) => [id, ({ covered: '??????', incomplete: '????????', unavailable: 'CPU ?? ??????? ??????????' })[v.status], ms(v.userMs), ms(v.systemMs), v.samples, ms(v.maxGapMs)]));
		lines.push('## ????? ??????', '');
		table(['??????', '??????', '?????, ??', 'p50, ??', 'p95, ??', 'p99, ??'],
			Object.entries(analyses).map(([key, v]) => [key, v.count, ...[v.sum, v.p50, v.p95, v.p99].map(ms)]));
		lines.push('## ??????? ?? ???? ????', '',
			'????? ?? ?????. ???????? ??????? ? ????? ?????? ????? ?????????????.', '');
		table(['??????? / ???', '??????', 'p50, ??', 'p95, ??', 'p99, ??', '? ????????, ??',
			'??? ???????, ??', '??? ??????? ? ?????? ???????, ??'], Object.entries(rules).map(([key, v]) =>
			[key, v.count, ...[v.p50, v.p95, v.p99, v.requestMs, v.outsideRequestMs, v.outsideSharedAndRequestMs].map(ms)]));
		lines.push('## ??????? ??????????', '');
		table(['??????? / ???', '?????', '??????, ??', '?????, ??', '????????????, ??'],
			heavy.map(v => [v.label, v.thread, ...[v.startMs, v.endMs, v.durationMs].map(ms)]));
	}
	if (detailed) {
		dispatchReport(data, lines, table, ms);
		const { occupancy: o, marks: m, diagnostics: d } = data;
		lines.push('## Общая шкала', '', 'Отметки от начала scanProject в мс. tail — длительность от последнего результата до конца.', '');
		table(['Отметка', 'мс'], Object.entries(m).map(([k, v]) => [k, ms(v)]));
		table(['Назначено Worker', 'мс', 'с внешними вызовами', 'с перечислением', 'у всех открыты запросы'],
			o.times.map((t, i) => [i, ...[t.ms, t.external, t.enumeration, t.allRequest].map(ms)]));
		lines.push('Сумма интервалов — ' + ms(o.times.reduce((n, t) => n + t.ms, 0)) + ' мс. Есть свободный запущенный Worker с готовой работой — ' +
			ms(o.freeReady) + ' мс, без неё — ' + ms(o.freeEmpty) + ' мс. У всех открыты запросы к Host — ' + ms(o.allRequest) +
			' мс. Открытый запрос не доказывает простой.', '',
			'Внешние вызовы — ' + ms(data.externalMs) + ' мс, шаги перечисления — ' + ms(data.enumerationMs) +
			' мс, их пересечение — ' + ms(data.concurrentMs) + ' мс. Ожидание шага перечисления включает другую работу и не равно времени диска.', '',
			'## Операции, мс', '', 'Сумма включает параллельные вызовы. Объединение учитывает каждый момент один раз в строке. Строки и столбцы пересечений не складываются.', '');
		for (const byRule of [false, true]) {
			if (byRule) { lines.push('### Запросы по правилам и видам', ''); }
			table(['Участок', 'Вызовы', 'Сумма', 'p95', 'Макс.', 'Объединение', '∩ внешние', '∩ перечисление'],
				Object.entries(op).filter(([k]) => k.startsWith('byRule.') === byRule).map(([k, v]) =>
					[k.replace(/^byRule\./, ''), v.count, ...[v.sum, v.p95, v.max, v.union, v.external, v.enumeration].map(ms)]));
		}
		if (data.batches) {
			lines.push('## Пакетные чтения', '',
				'Логические позиции включают попадания в кэш и повторы. Промахи — позиции в отправленных пакетах. ' +
				'Ошибки и отмены считаются по позициям. Открытое ожидание суммируется по конвертам и может перекрываться с работой CPU.', '');
			table(['Вид', 'Логические', 'Попадания/повторы', 'Промахи', 'Запросы', 'Ответы', '1', '2', '3+', 'Макс.',
				'Ошибки', 'Отмены', 'Открыто, мс'], Object.entries(data.batches).map(([kind, v]) =>
				[kind, v.logical, v.hits, v.items, v.sent, v.replies, v.one, v.two, v.many, v.max, v.errors, v.cancelled, ms(v.openMs)]));
		}
		lines.push('## Повторное использование', '', 'Подготовлено полей — ' + data.members.prepared + ', отдано позиций — ' + data.members.returned +
			'. Гистограмма показывает, сколько ключей встретилось N раз.', '');
		for (const [title, v] of [['Группа, секция и представление', data.members], ['Слои composeQueryTables', data.compositions]]) {
			lines.push(title + ' · уникальных ключей ' + v.distinct, '');
			table(['N', 'Ключи'], Object.entries(v.histogram));
		}
		// В старых профилях rights.bypass всегда заполнялся нулём без датчика.
		table(['Счётчик', 'Число'], Object.entries(c).filter(([key]) => key !== 'rights.bypass').sort());
		lines.push('## CPU и память', '', 'Задержка цикла Host p95 / максимум — ' + ms(d.loopP95Ms) + ' / ' + ms(d.loopMaxMs) +
			' мс. Наблюдаемый пик heap Host / RSS процесса — ' + ms(d.heap / 1048576) + ' / ' + ms(d.rss / 1048576) + ' МиБ.', '',
			'Выборка V8 каждые 5 мс. Приведены собственные сэмплы функций Code Style, отдельно сэмплы trace.cjs. Встроенные отметки могут учитываться в вызывающей функции.', '');
		for (const [name, v] of Object.entries(data.cpu)) {
			lines.push('### ' + name + ' · всего ' + v.samples + ', Code Style ' + v.own + ', датчики ' + v.probes, '');
			table(['Функция и строка сборки', 'Сэмплы'], Object.entries(v.top));
		}
	}
	return lines.join('\n');
}

function report(file) {
	const data = JSON.parse(fs.readFileSync(file, 'utf8'));
	fs.writeFileSync(path.join(path.dirname(file), 'report.md'), markdown(data));
}
if (require.main === module) { report(process.argv[2]); }
module.exports = { report, markdown };
