'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const assert = require('node:assert/strict');
const { correlate, dispatchAnalysis } = require('./dispatchAnalysis.cjs');
const { merge, sum, overlap, stats } = require('./intervals.cjs');
const { cpuSummary, intersect } = require('./comparison.cjs');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const json = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
const format = ms => (ms ?? null) === null ? 'нет данных' : (ms / 1000).toFixed(3) + ' с';

function stateCoverage(life, states) {
	const covered = [];
	const result = {};
	for (const [name, ranges] of states) {
		const intervals = intersect([life], merge(ranges));
		result[name] = sum(intervals) - overlap(intervals, covered);
		covered.push(...merge([...covered.splice(0), ...intervals]));
	}
	result.unclassified = Math.max(0, life[1] - life[0] - sum(covered));
	return result;
}

function cpuProfile(raw, start, end, dataOpen) {
	const { profile, pair } = raw;
	const clock = pair.v8Clock;
	if (!clock || !profile.samples?.length) { return { clock, coverageMs: null, weights: null, functions: null }; }
	const table = new Map(profile.nodes.map(node => [node.id, node.callFrame]));
	const parents = new Map();
	for (const node of profile.nodes) { for (const child of node.children ?? []) { parents.set(child, node.id); } }
	const weights = {}, functions = new Map(), stackWeights = {}, idle = [];
	const ruleWindows = raw.spans.filter(([name]) => name.startsWith('rule.')).sort((a, b) => a[1] - b[1]);
	let index = 0;
	let at = profile.startTime / 1000 + clock.offsetMs;
	let coverageMs = 0;
	for (const [i, id] of profile.samples.entries()) {
		const from = at;
		at += profile.timeDeltas[i] / 1000;
		const duration = Math.min(end, at) - Math.max(start, from);
		if (duration <= 0) { continue; }
		coverageMs += duration;
		const frame = table.get(id);
		for (let node = id; node; node = parents.get(node)) {
			const site = table.get(node);
			if (site.source?.endsWith('/treeDisk.ts')) {
				stackWeights.treeDisk = (stackWeights.treeDisk ?? 0) + duration;
				break;
			}
		}
		while (ruleWindows[index]?.[2] < at) { index++; }
		const rule = ruleWindows[index]?.[1] <= at ? ruleWindows[index][0].slice(5) : undefined;
		const file = frame.source ?? frame.url;
		const name = frame.functionName;
		const category = !file && name === '(idle)' ? 'idle' :
			name === '(garbage collector)' ? 'gc' : file.startsWith('profile/') ? 'tracer' :
			/analysis\/bsl/.test(file) ? 'bsl' : /analysis\/sdbl\/syntax/.test(file) ? 'sdblSyntax' :
			/analysis\/sdbl|targetQuerySemantics/.test(file) ? 'sdblSemantics' :
			/issueStore|core\/store/.test(file) ? 'store' :
			/metadata|dataWorker/.test(file) ? 'metadata' : name === '<unmapped>' && rule ? 'rule.' + rule :
			/node_modules|node:/.test(file) ? 'library' : 'other';
		weights[category] = (weights[category] ?? 0) + duration;
		if (category === 'idle' && dataOpen) { idle.push([Math.max(start, from), Math.min(end, at)]); }
		const key = [category, file, name, frame.sourceLine ?? frame.lineNumber + 1].join(':');
		const current = functions.get(key) ?? { category, file, function: name, line: frame.sourceLine ?? null,
			generatedLine: frame.lineNumber + 1, generatedFile: frame.url, rule: category.startsWith('rule.') ? rule : undefined,
			weightMs: 0, exampleMs: at - start };
		current.weightMs += duration;
		functions.set(key, current);
	}
	return { clock, coverageMs, weights, stackWeights,
		idleWithDataOpenMs: dataOpen && overlap(merge(idle), merge(dataOpen)),
		functions: [...functions.values()].sort((a, b) => b.weightMs - a.weightMs).slice(0, 35) };
}

function analyze(pass, rawThreads, parameters) {
	const start = Number(pass.start) / 1e6, end = Number(pass.end) / 1e6;
	const events = [], rows = [], threads = {}, counters = {}, queues = {};
	const inPhase = at => at >= start && at <= end;
	for (const [id, raw] of rawThreads) {
		const lifeStart = Math.max(start, raw.pair.born);
		const cpu = cpuSummary(raw.threadCpu, lifeStart, end);
		const observed = [];
		for (const mark of raw.dispatch) {
			if (mark[1] <= end + 100) { events.push(mark); }
			if (inPhase(mark[1])) { observed.push(mark); }
		}
		for (const row of raw.pair.rows) { if (inPhase(row[1])) { rows.push(row); } }
		const local = correlate(observed);
		const executing = [...local.tasks.values()].flatMap(task => (task.execute ?? null) !== null && task.executionExit >= task.execute ?
			[[task.execute, task.executionExit]] : []);
		const waiting = [...local.requests.values()].flatMap(request => (request.request?.send ?? null) !== null && request.settle >= request.request.send ?
			[[request.request.send, request.settle]] : []);
		const dataOpen = id > 0 ? [...local.requests.values()].flatMap(request =>
			request.request?.sendDetail === 'data' && request.settle >= request.request.send ? [[request.request.send, request.settle]] : []) : undefined;
		const accepted = [...local.operations.values()].flatMap(op =>
			(op.acceptStart ?? null) !== null && op.acceptEnd >= op.acceptStart ? [[op.acceptStart, op.acceptEnd]] : []);
		const dataRequests = [...local.requests.values()].flatMap(request =>
			(request.sourceCall ?? null) !== null && request.sourceOutcome >= request.sourceCall ? [[request.sourceCall, request.sourceOutcome]] : []);
		for (const [name, a, b] of raw.spans) {
			if (inPhase(a) && inPhase(b) && b >= a) {
				if (name.startsWith('queue.java.')) { (queues[name] ??= []).push([a, b]); }
				const aggregate = counters[name] ??= { executions: 0, wallSumMs: 0 };
				aggregate.executions++;
				aggregate.wallSumMs += b - a;
			}
		}
		const timeline = raw.pair.timeline;
		const gc = timeline.gc?.map(([at, duration]) => [at + timeline.clock.offsetMs, at + timeline.clock.offsetMs + duration]);
		const ranges = [[lifeStart, end]];
		threads[id] = {
			birthMs: raw.pair.born - start, lifetimeMs: Math.max(0, end - lifeStart), cpu: {
				...cpu,
				// The phase bins can start/end between real samples.
				userMs: undefined, systemMs: undefined,
				insideSamples: cpuInside(raw.threadCpu?.samples ?? [], lifeStart, end)
			},
			...cpuProfile(raw, lifeStart, end, dataOpen),
			gcObserved: gc ? sum(intersect(ranges, merge(gc))) : null,
			stateMs: stateCoverage(ranges[0], [['gc', gc ?? []], ['acceptance', accepted], ['servicingSource', dataRequests],
				['requestOpen', waiting], ['executionOutsideOpenRequest', executing]])
		};
	}
	const before = events.filter(([name, at]) => name.startsWith('life.') && at < start).sort((a, b) => a[1] - b[1]);
	const live = new Map();
	for (const [name, , generation, id] of before) {
		if (name === 'life.registered') { live.set(id, generation); }
		else { live.delete(id); }
	}
	const phaseEvents = events.filter(([, at]) => inPhase(at));
	for (const [id, generation] of live) { phaseEvents.push(['life.initial', start, generation, id]); }
	for (const mark of events) { if (mark[0] === 'op.release' && mark[1] > end) { phaseEvents.push(mark); } }
	const dispatch = dispatchAnalysis(phaseEvents, { start, end, window: parameters.window }, rawThreads.get(0)?.pair.timeline);
	const linked = correlate(phaseEvents.filter(([, at]) => at <= end));
	const known = new Set([-2, -1, 0, ...live.keys()]);
	if (dispatch.route.resultData?.includes('Worker→Store')) { known.add(-3); }
	for (const [name, , , id] of phaseEvents) { if (name === 'life.registered') { known.add(id); } }
	const missingThreads = [...known].filter(id => !rawThreads.has(id));
	const exits = phaseEvents.filter(([name]) => name === 'life.exit' || name === 'life.disconnected');
	const startup = Math.min(end, ...[...linked.tasks.values()].flatMap(task => (task.execute ?? null) === null ? [] : [task.execute]));
	const last = dispatch.marks.release ?? dispatch.marks.resultCallback;
	const tailStart = (last ?? null) === null ? null : start + last;
	const causal = dependencies(linked, rows, start, end);
	for (const example of causal.stages.resultDelivery?.examples ?? []) {
		const receiver = dispatch.route.resultData === 'Worker→Store' ? -3 : 0;
		const thread = rawThreads.get(receiver);
		if (thread) { example[receiver ? 'storeSamples' : 'hostSamples'] = cpuProfile(thread, start + example.fromMs, start + example.toMs); }
	}
	for (const name of ['readQueryTable', 'readQueryType', 'readMetadataMembers', 'readRoleRights']) {
		for (const example of causal.stages['dataSource.' + name]?.examples ?? []) {
			const data = rawThreads.get(-2);
			if (data) { example.dataSamples = cpuProfile(data, start + example.fromMs, start + example.toMs); }
		}
	}
	const maxBatch = Math.max(0, ...phaseEvents.filter(([name]) => name === 'step.batchCallback').map(row => row[4]));
	const maxCacheSize = rows.reduce((max, [name, , , , size]) => name === 'data.cacheLookup' ? Math.max(max, size) : max, 0);
	const routeVerified = dispatch.window.peakWorkers === parameters.workers && dispatch.window.peakWindow === parameters.window &&
		dispatch.route.admissionLimits.length === 1 && dispatch.route.admissionLimits[0] === parameters.window &&
		dispatch.route.metadataViaData > 0 && dispatch.route.results > 0 && !dispatch.route.directAssignments &&
		!dispatch.route.intermediateResponses && maxBatch === parameters.batch;
	const windowStates = Object.entries(dispatch.window.states);
	const fullWithReadyAndBusy = windowStates.filter(([state]) => state.startsWith('4/0/12/true/true/'))
		.reduce((total, [, ms]) => total + ms, 0);
	const laneQueue = Object.fromEntries(Object.entries(queues).map(([name, spans]) => [name, stats(spans)]));
	return { ...pass, missingThreads, exits, threads, dispatch, causal, laneQueue, spans: counters, routeVerified, maxBatch, maxCacheSize, fullWithReadyAndBusy,
		segments: { startupMs: startup - start, mainMs: (tailStart ?? null) === null ? null : tailStart - startup,
			tailMs: (tailStart ?? null) === null ? null : end - tailStart } };
}

function cpuInside(samples, start, end) {
	const inside = samples.filter(([at]) => at >= start && at <= end);
	const first = inside[0], last = inside.at(-1);
	if (inside.length < 2) { return null; }
	return { fromMs: first[0] - start, toMs: last[0] - start,
		userMs: (last[1] - first[1]) / 1000, systemMs: (last[2] - first[2]) / 1000 };
}

function dependencies({ operations, tasks, requests }, rows, start, end) {
	const groups = new Map();
	const add = (kind, a, b, id, dependency) => {
		if (!(a >= start && b <= end && b >= a)) { return; }
		if (!groups.has(kind)) { groups.set(kind, { ranges: [], examples: [] }); }
		const group = groups.get(kind);
		group.ranges.push([a, b]);
		group.examples.push({ id, dependency, fromMs: a - start, toMs: b - start, durationMs: b - a });
	};
	for (const [id, op] of operations) {
		if (op.duplicate || op.task?.duplicate || op.task?.result?.duplicate) { continue; }
		const predecessor = operations.get(op.unblockedDetail);
		if ((op.unblocked ?? null) !== null && !predecessor?.duplicate && predecessor?.release <= op.admit) {
			add('admission', Math.max(op.incoming, predecessor.admit), op.admit, id, op.unblockedDetail);
			const blockedFrom = Math.max(op.incoming, predecessor.admit);
			const blockerTask = predecessor.task;
			const result = blockerTask?.result;
			const stages = [
				['prepare', predecessor.prepareStart, predecessor.ready],
				['ready', predecessor.ready, predecessor.assigned],
				['compute', blockerTask?.execute, blockerTask?.executionEnd],
				['delivery', result?.sent, result?.callback],
				['acceptance', predecessor.acceptStart, predecessor.acceptEnd],
				['releaseTransit', predecessor.releaseSignal, predecessor.release]
			];
			for (const [name, from, to] of stages) {
				add('releasedBlocker.' + name, Math.max(blockedFrom, from), Math.min(op.admit, to), id, op.unblockedDetail);
			}
		}
		add('resultDelivery', op.task?.result?.sent, op.task?.result?.callback, id, op.task?.taskId);
		add('acceptance', op.acceptStart, op.acceptEnd, id, op.acceptEndDetail);
	}
	const jobs = new Map(), javaCalls = new Map(), resume = new Map(), sourceSteps = {};
	for (const [name, at, id, detail, extra, previous] of rows.sort((a, b) => a[1] - b[1])) {
		if (name === 'worker.unblocked') {
			const op = operations.get(id), prior = tasks.get(extra);
			if (op && prior?.free <= at) { add('waitingForWorker', Math.max(op.ready, prior.assigned), prior.free, id, extra); }
		}
		if (name === 'resume') {
			if (!resume.has(id)) { resume.set(id, []); }
			resume.get(id).push([at, detail, extra]);
		}
		if (name.startsWith('data.')) { sourceSteps[name] = (sourceSteps[name] ?? 0) + 1; }
		if (name === 'java.call') { javaCalls.set(id, detail); }
		if (name === 'java.enqueue') { jobs.set(id, { queued: at, call: detail, predecessor: previous }); }
		if (name === 'java.write' && jobs.has(id)) { jobs.get(id).sent = at; }
		if (name === 'java.response' && jobs.has(id)) { jobs.get(id).response = at; }
	}
	const javaForRequest = new Map();
	for (const [id, job] of jobs) {
		const parent = javaCalls.get(job.call);
		const blocker = jobs.get(job.predecessor);
		if (blocker?.response <= job.sent) {
			add('javaChannelBusy', Math.max(job.queued, blocker.sent), blocker.response, id, job.predecessor);
		}
		add('javaResponse', job.sent, job.response, id, parent ?? 'outsideSourceRequest');
		if (parent && job.response >= job.sent) {
			if (!javaForRequest.has(parent)) { javaForRequest.set(parent, []); }
			javaForRequest.get(parent).push([job.sent, job.response, id]);
		}
	}
	const requestKinds = {};
	for (const [id, req] of requests) {
		const label = req.kind ?? 'unknown';
		const kind = requestKinds[label] ??= { scalar: 0, batch: 0, duplicate: 0, settled: 0, consumerResume: 0, sourceOutcome: 0, linkedJava: 0 };
		kind[req.batch ? 'batch' : 'scalar']++;
		if (req.duplicate) { kind.duplicate++; }
		if ((req.settle ?? null) !== null) { kind.settled++; }
		if ((req.sourceOutcome ?? null) !== null) { kind.sourceOutcome++; }
		const continuation = resume.get(id);
		if (continuation?.length) { kind.consumerResume++; }
		if (req.duplicate) { continue; }
		const boundary = continuation?.[0];
		add('sourceRoundTrip.' + label, req.request?.send, boundary?.[0] ?? req.settle, id, boundary?.[1] ?? 'settled');
		add('dataSource.' + label, req.sourceCall, req.sourceOutcome, id, req.sourceOutcomeDetail);
		if (boundary) { add('settleToConsumer.' + label, req.settle, boundary[0], id, boundary[1]); }
		const java = javaForRequest.get(id);
		if (java?.length) {
			kind.linkedJava++;
			for (const [from, to, job] of java) {
				if (req.sourceCall <= from && to <= req.sourceOutcome) { add('sourceJava.' + label, from, to, id, job); }
			}
		}
	}
	const all = [];
	const stages = Object.fromEntries([...groups].map(([name, { ranges, examples }]) => {
		all.push(...ranges);
		const selected = examples.sort((a, b) => b.durationMs - a.durationMs).slice(0, 6);
		for (const sample of selected) {
			if (name.startsWith('releasedBlocker.') || name === 'admission') {
				const blocker = operations.get(sample.dependency);
				const task = blocker.task;
				sample.boundariesMs = Object.fromEntries(Object.entries({
					prepare: blocker.prepareStart, ready: blocker.ready, execute: task?.execute, executionEnd: task?.executionEnd,
					resultSent: task?.result?.sent, resultCallback: task?.result?.callback, acceptStart: blocker.acceptStart,
					acceptEnd: blocker.acceptEnd, releaseSignal: blocker.releaseSignal,
					release: blocker.release, nextAdmit: operations.get(sample.id).admit
				}).filter(([, at]) => (at ?? null) !== null).map(([label, at]) => [label, at - start]));
			}
		}
		return [name, { count: ranges.length, wallUnionMs: sum(merge(ranges)), examples: selected }];
	}));
	return { stages, sourceSteps, requestKinds, tracedUnionMs: sum(merge(all)),
		outsideTracedUnionMs: end - start - sum(merge(all)), javaJobs: jobs.size };
}

function render(data, findings) {
	const lines = ['# Трасса пары Code Style 4×12', '',
		'Холодный проход запущен в новой сессии VS Code с пустым хранилищем стенда. Горячий проход использовал те же сервис, пул, Data и кэши. Пользовательские кэши и файловый кэш ОС сохранены.', '',
		'| Проход | Время | Статус | Цели | Пары | Замечания | Непроверенные пары | Ошибки |',
		'| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |'];
	for (const { id, elapsedMs, result } of data.passes) {
		lines.push(`| ${id} | ${format(elapsedMs)} | ${result.status} | ${result.targets} | ${result.pairs.count} | ${result.issues.count} | ${result.unchecked} | ${result.errors} |`);
	}
	const [cold, hot] = data.passes;
	lines.push('', `Разница горячего и холодного проходов ${format(hot.elapsedMs - cold.elapsedMs)}. Канонические SHA-256 пар ${cold.result.pairs.canonicalSha256 === hot.result.pairs.canonicalSha256 ? 'совпали' : 'различаются'}, замечаний ${cold.result.issues.canonicalSha256 === hot.result.issues.canonicalSha256 ? 'совпали' : 'различаются'}.`);
	if (data.recordingIssues.length) { lines.push('', 'Проблемы записи', '', ...data.recordingIssues.map(issue => '- ' + issue)); }
	if (findings) { lines.push('', findings.trimEnd()); }
	for (const phase of data.passes) {
		const { startupMs, mainMs, tailMs } = phase.segments;
		lines.push('', '## ' + phase.id, '',
			`От запуска до входа первого задания в Compute ${format(startupMs)}. От первого задания до последнего наблюдаемого освобождения окна ${format(mainMs)}. От освобождения до возврата scanProject ${format(tailMs)}.`,
			`Параметры маршрута ${phase.routeVerified ? 'подтверждены' : 'покрыты частично'}. Макс. наблюдаемая порция ${phase.maxBatch}, максимальный отсчёт размера кэша ${phase.maxCacheSize}. Изоляты без файла ${phase.missingThreads.join(', ') || 'отсутствуют'}. События отключения или выхода ${phase.exits.length}.`,
			'', '| Цепочка | Объединение интервалов | Пример ID | От старта | Длительность |',
			'| --- | ---: | --- | ---: | ---: |');
		for (const [name, stage] of Object.entries(phase.causal.stages).sort((a, b) => b[1].wallUnionMs - a[1].wallUnionMs).slice(0, 12)) {
			const sample = stage.examples[0];
			lines.push(`| ${name} | ${format(stage.wallUnionMs)} | ${sample.id} → ${sample.dependency} | ${format(sample.fromMs)} – ${format(sample.toMs)} | ${format(sample.durationMs)} |`);
		}
		lines.push('', `Вне объединения приведённых в агрегате цепочек осталось ${format(phase.causal.outsideTracedUnionMs)}. Пересекающиеся интервалы разных ресурсов входят в объединение один раз. Покрытие отражает наличие границ этапа, а вывод о причине требует связи с продолжением работы.`,
			'', '| Изолят | CPU между отсчётами | Интервал отсчётов от начала жизни в проходе | V8 покрытие | GC |',
			'| --- | ---: | --- | ---: | ---: |');
		for (const [id, thread] of Object.entries(phase.threads)) {
			const cpu = thread.cpu.insideSamples;
			lines.push(`| ${id} | ${format(cpu && cpu.userMs + cpu.systemMs)} | ${format(cpu?.fromMs)} – ${format(cpu?.toMs)} | ${format(thread.coverageMs)} | ${format(thread.gcObserved)} |`);
		}
	}
	lines.push('', 'V8-выборка даёт оценку распределения по стекам. Поле v8Clock хранит смещение и неопределённость по скобкам команд старта и остановки. Абсолютная шкала событий — монотонный process.hrtime в миллисекундах.',
		'Диагностическая работа видна в профиле V8 и задержках таймера. Из этой пары полная добавка трассера ко времени прохода не определялась.', '',
		`Продуктовая база \`${data.productRevision}\`, исходный коммит \`${data.revision}\`. SHA-256 диагностики \`${data.bench}\`, сборки \`${data.bundleSha256}\`.`, '',
		'[Агрегаты](profile.json) · [Суммы файлов](sha256.json) · [Границы проходов и параметры](pair.json)', '');
	return lines.join('\n');
}

function replay(dir) {
	const checksums = read(path.join(dir, 'sha256.json'));
	const raw = new Map();
	for (const [file, expected] of Object.entries(checksums)) {
		assert(/^(pair\.json|findings\.md|thread--?\d+\.json\.gz)$/.test(file), file);
		const bytes = fs.readFileSync(path.join(dir, file));
		assert.equal(sha(bytes), expected, file);
		const thread = /^thread-(-?\d+)\.json\.gz$/.exec(file);
		if (thread) { raw.set(Number(thread[1]), JSON.parse(gunzipSync(bytes))); }
	}
	const data = read(path.join(dir, 'pair.json'));
	data.passes = data.passes.map(pass => analyze(pass, raw, data.parameters));
	data.recordingIssues = [
		...(data.diagnostics.collectionErrors ?? []),
		...data.passes.flatMap(pass => [
			...(!pass.routeVerified ? [pass.id + ': route coverage'] : []),
			...pass.missingThreads.map(id => pass.id + ': missing thread ' + id),
			...Object.entries(pass.threads).filter(([, thread]) => !thread.clock || !thread.cpu.insideSamples)
				.map(([id]) => pass.id + ': missing CPU coverage for ' + id),
			...(pass.result.errors ? [pass.id + ': scan errors ' + pass.result.errors] : []),
			...(pass.result.rules !== data.parameters.rules || pass.result.sources !== data.parameters.sources ||
				pass.result.checkMode !== data.parameters.checkMode ? [pass.id + ': observed settings differ'] : [])
		])
	];
	data.analysisSha256 = sha(JSON.stringify(['pairReport.cjs', 'dispatchAnalysis.cjs', 'delivery.cjs', 'diagnostics.cjs', 'intervals.cjs', 'comparison.cjs']
		.map(file => sha(fs.readFileSync(path.join(__dirname, file), 'utf8').replaceAll('\r\n', '\n')))));
	json(path.join(dir, 'profile.json'), data);
	const findings = checksums['findings.md'] && fs.readFileSync(path.join(dir, 'findings.md'), 'utf8').replace(/^\uFEFF/, '');
	fs.writeFileSync(path.join(dir, 'report.md'), render(data, findings));
	console.log(path.join(dir, 'report.md'));
	return data;
}

function report(dir) {
	const evidence = path.join(dir, 'evidence');
	fs.mkdirSync(evidence, { recursive: true });
	const files = fs.readdirSync(dir).filter(name => /^thread--?\d+\.json$/.test(name));
	const checksums = {};
	const metadata = fs.readFileSync(path.join(dir, 'pair.json'));
	fs.writeFileSync(path.join(evidence, 'pair.json'), metadata);
	checksums['pair.json'] = sha(metadata);
	for (const file of files) {
		const thread = read(path.join(dir, file));
		require('./pairTrace.cjs').locations(thread.profile, path.join(dir, 'out'));
		const bytes = gzipSync(JSON.stringify(thread));
		const name = file + '.gz';
		fs.writeFileSync(path.join(evidence, name), bytes);
		checksums[name] = sha(bytes);
	}
	json(path.join(evidence, 'sha256.json'), checksums);
	return replay(evidence);
}

module.exports = { report, replay };
if (require.main === module) { replay(path.resolve(process.argv[2])); }
