// Only the diagnostic bundles see these edits. Fail closed on source drift.
const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');
const dispatchProbes = require('./dispatchProbes.cjs');
const pairProbes = require('./pairProbes.cjs');

const files = {
	'core/scanPlanner': ({ before, replace, promise }) => {
		promise('provider.enumerate', 'enumerate.metadata');
		replace("case 'retry':", "case 'retry': P.count('inventoryRetry');");
		before('const execution: WorkerExecution', 'const preparing = P.time();');
		replace('dispatch: (targetToken, execute) => this.work.ready(target.sourceKind, targetToken, execute)',
			"dispatch: (targetToken, execute) => { P.span('prepare', preparing); return this.work.ready(target.sourceKind, targetToken, execute); }");
	},
	'core/bslProducer': ({ before, promise }) => {
		promise('iterator.next', 'enumerate.bsl.next');
		before('inventory = step.value;', "P.mark('inventory');");
		before('const entries: Entry[]', "P.mark('batch');");
	},
	'workers/dispatcher': ({ before }) => {
		before('const attempts =', 'const readyAt = new Map(), requestedAt = new Map();');
		before("prepared.add(task.target.sourceKind, operationId, { ...permit", 'readyAt.set(operationId, P.time());');
		before('prepared.add(task.target.sourceKind, msg.operationId', 'readyAt.set(msg.operationId, P.time());');
		before('slot.current = assignment;', "P.span('queue.ready', readyAt.get(operationId)); readyAt.delete(operationId); P.msg('assign', assignment, task.target.sourceKind);");
		before("slot.port.postMessage({ ...assignment, type: 'execute'", "P.msg('send', assignment);");
		before('waiting.add(msg.kind', 'requestedAt.set(msg.operationId, P.time());');
		before("reply({ type: 'admit'", "P.span('queue.run', requestedAt.get(operationId)); requestedAt.delete(operationId);");
		before('scan.waiting.set(', "P.peak('bsl.backlog', scan.waiting.size + 1);");
	},
	'workers/workerPool': ({ before }) => {
		before('const worker = new Worker', "P.msg('spawn', identity);");
		before('didStart = true;', "P.msg('ready', identity);");
		before("clearTimeout(timer);\n\t\t\t\tconst reason = stopping", 'P.workerExit(identity);');
		before('if (instance.active?.id === msg.taskId)', "P.msg(msg.type === 'sourceRequest' ? 'receive' : 'result', msg);");
		before('post(response);', `P.msg('reply', response, response.ok ?
			(response.value?.kind === 'knownBatchResult' ? response.value.items.filter(item => !item.ok).map(item => item.code === 'cancelled') : []) :
			response.error.code === 'cancelled');`);
		before('finish(undefined, result);', "P.msg('done', msg);");
	},
	'workers/workerTransport': ({ before }) => {
		before('const { task, taskId } = msg;', "P.msg('begin', msg);");
		before('const direct = dataPort && dataRequest', "P.msg('ask', assignment, ruleId, request.kind === 'readKnownBatch' ? [request.items[0].kind, request.items.length] : request.kind, requestId);");
		before('const read = pending.get(response.requestId);', "P.msg('answer', response);");
		before("const packet = { ...assignment, type: 'result'", "P.msg('return', assignment);");
	},
	'workers/workerBslInput': ({ before, replace }) => {
		before('try { bytes = readFileSync', 'const reading = P.time();');
		before('if (timing) { timing.localReadMs', "P.span('bsl.read', reading);");
		before('let text = tryDecodeUtf8Bom', 'const decoding = P.time();');
		replace('let text = tryDecodeUtf8Bom(bytes);', "let text = tryDecodeUtf8Bom(bytes); P.span('bsl.decode', decoding);");
	},
	'analysis/sdbl/queryMetadata': ({ before }) => {
		before('for (let i = 0; i < tables.length;)', "if (readSchema.known) P.count('logical.readQueryTable', tables.length);");
	},
	'ruleApi/metadataApi': ({ before }) => {
		before('const batch = new KnownBatch();', "P.count('logical.readMetadataMembers', plans.length);");
	},
	'execution/targetRunner': ({ before, replace }) => {
		before('const cancellation = ruleToken(ruleId);', 'const checking = P.time();');

		replace('\n\t\t}\n\t}\n\treturn results;', "\n\t\t} finally { P.span('rule.' + ruleId, checking); }\n\t}\n\treturn results;");
	},
	'execution/targetSources': ({ method, promise }) => {
		method('request', "'source.' + req.kind");
		promise('sourcePlatform.decode', 'bsl.decodeHost');
	},
	'sources/metadata/metadataObjectSource': ({ before, promise, replace }) => {
		before('const combined = await this.metadata.composition.readGroup', 'const groupStart = P.time();');
		before("if (typeof ref === 'string' && combined.ownerStatus", "P.span('members.readGroup', groupStart);");
		before('const { object: owner, layers } = combined;', 'const fieldsStart = P.time();');
		before('let complete = declaredComplete', "P.span('members.fieldsAndConflicts', fieldsStart);");
		promise('this.commonMembers', 'members.common');
		before('const result = await projectMembers', 'const projecting = P.time();');
		replace('}), ambiguous, additional);', `}), ambiguous, additional);
			P.span('members.projectMembers', projecting);
			P.group(version, section, indexed.fields.length + additional.length, result.members?.length ?? result.fields?.length ?? result.names?.length ?? 0);`);
	},
	'sources/metadata/metadataProvider': ({ promise }) => promise('this.reads.read', 'external.metadata'),
	'sources/metadata/metadataReadCache': ({ before, promise }) => {
		before('const ready = this.ready.get(key);', "P.count('metadata.cache.lookup');");
		before('return ready.value as T;', "P.count('metadata.cache.hit');");
		before('const value = await this.pending.getOrCompute', 'let profileLoaded = false;');
		before('const result = await read(active);', "profileLoaded = true; P.count('metadata.cache.load');");
		before('return value as T;', "if (!profileLoaded) P.count('metadata.cache.shared');");
		promise('this.run', 'metadata.java.request');
	},
	'sources/metadata/dataReads': ({ before, replace }) => {
		before('const child = spawn(runtime.java', "P.count('data.java.oneShotLaunch');");
		replace("launch: (runtime, jar) => ({ command: runtime.java, args: [...options, '-jar', jar, 'serve'] })",
			"launch: (runtime, jar) => { P.count('data.java.residentLaunch'); return { command: runtime.java, args: [...options, '-jar', jar, 'serve'] }; }");
	},
	'sources/metadata/metadataInventory': ({ before }) => {
		before('const result = await cache.getOrCompute', "P.count('inventory.lookup');");
		before('const inventory = await this.provider.sourceInventory', "P.count('inventory.build');");
	},
	'sources/metadata/composition/metadataComposition': ({ before }) => {
		before('const result = await cache.getOrCompute', "P.count('composition.lookup');");
		before('const inventories = await Promise.all(roots.map', "P.count('composition.build');");
	},
	'sources/metadata/queries/queryMetadataComposition': ({ method, before }) => {
		method('composeQueryTables', "'query.composeQueryTables'");
		before('const layers = group ? await', 'P.layers(item, group, used);');
	},
	'sources/metadata/queries/queryMetadataSource': ({ method, before, promise, replace }) => {
		method('readLayer', "'query.readLayer'");
		method('fieldType', "'query.fieldType'");
		promise('this.reads.readQueryTables', 'external.query');
		promise('ready.withTypes', 'query.withTypes');
		promise('withTypes', 'query.resolveTypes');
		before('const raw = await read(token);', "P.count('query.bypass');");
		before('let entry = await this.reads.cached<LayerEntry>', 'const cachedAt = P.time(); let cold = false;');
		replace('async active => ({ current: prepare(await read(active), !!types) })',
			"async active => { cold = true; return { current: prepare(await read(active), !!types) }; }");
		before('const previous = entry.current;\n\t\tif (previous.common', "P.span(cold ? 'query.loader' : 'query.cached', cachedAt);");
		before('const prior = entry;', "P.count('query.reread');");
		before('const updated = replace(entry, previous, result, active);',
			"P.count(local === result ? 'query.localTypes' : 'query.rereadTypes');");

	},
	'sources/metadata/rights/roleRightsSource': ({ method, before, replace, promise }) => {
		for (const name of ['read', 'compose', 'extensionObjects']) { method(name, "'rights." + name + "'"); }
		promise('this.reads.read', 'external.rights');
		before("const data = await this.reads.cached(['rights-dto'", 'const cachedAt = P.time(); let loaded = false;');
		before('const { json } = await this.readJson(environment, params', 'loaded = true;');
		before('const { objects, adopted, unresolved }', "P.span(loaded ? 'rights.loader' : 'rights.cached', cachedAt);");
		before('const owners = composition.owners', 'const filterAt = P.time(); P.owner(composition.owners);');
		before('const reason = !inventoryComplete', "P.span('rights.filter', filterAt);");
	},
	'cache/hostCache': ({ before }) => {
		before('pending.consumers++;', `if (pending.consumers && typeof key === 'string') {
			if (key.startsWith('["rights-dto"')) P.count('rights.shared');
			if (key.startsWith('["query-tables"')) P.count('query.shared');
			if (key.startsWith('["types","query-tables"')) P.count('query.sharedTypes');
		}`);
	},
	'core/issueStore': ({ method, before }) => {
		for (const name of ['commitTarget', 'commitMetadata', 'assessInputs', 'reconcileFull']) { method(name, "'store." + name + "'"); }
		before('const before = this.resultRevision(first.projectKey);', 'const applying = P.time();');
		before("if (!bsl && invalidated.rules.size)", "P.span('store.apply', applying); const publishing = P.time();");
		before('const affected = retry.flatMap', "P.span('store.publish', publishing);");
	}
};

const light = new Set(['core/scanPlanner', 'core/bslProducer', 'workers/dispatcher', 'workers/workerPool',
	'workers/workerTransport', 'execution/targetRunner', 'execution/targetSources', 'sources/metadata/metadataProvider']);

function transform(file, source, mode = 'detailed', lineMap) {
	let code = source.replaceAll('\r\n', '\n');
	let origins;
	if (lineMap) {
		let line = 1;
		origins = code.split('').map(char => char === '\n' ? line++ : line);
	}
	function edit(start, end, next) {
		if (origins) {
			const previous = code.slice(start, end);
			let front = 0, back = 0;
			while (front < previous.length && previous[front] === next[front]) { front++; }
			while (back < previous.length - front && back < next.length - front &&
				previous[previous.length - 1 - back] === next[next.length - 1 - back]) { back++; }
			origins = origins.slice(0, start + front).concat(
				Array(next.length - front - back).fill(origins[start + front] ?? 0), origins.slice(end - back));
		}
		code = code.slice(0, start) + next + code.slice(end);
	}
	const replace = (needle, next) => {
		if (code.split(needle).length !== 2) { throw Error(file + ': missing or ambiguous: ' + needle); }
		const at = code.indexOf(needle);
		edit(at, at + needle.length, next);
	};
	const before = (needle, insert) => replace(needle, insert + ' ' + needle);
	function unique(predicate, name) {
		const tree = ts.createSourceFile(file + '.ts', code, ts.ScriptTarget.Latest, true);
		const found = [];
		function visit(node) {
			if (predicate(node)) { found.push(node); }
			ts.forEachChild(node, visit);
		}
		visit(tree);
		if (found.length !== 1) { throw Error(file + ': ' + name + ' matched ' + found.length); }
		return found[0];
	}
	function method(name, label) {
		const { body } = unique(n => (ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.getText() === name, name);
		edit(body.end - 1, body.end - 1, '} finally { P.span(' + label + ', profileAt); }');
		edit(body.getStart() + 1, body.getStart() + 1, 'const profileAt = P.time(); try {');
	}
	function promise(name, label) {
		const call = unique(n => ts.isCallExpression(n) && n.expression.getText() === name, name);
		edit(call.end, call.end, ')');
		edit(call.getStart(), call.getStart(), `P.wait('${label}', P.time(), `);
	}
	const edits = { replace, before, method, promise };
	if (mode !== 'compare' || light.has(file)) { files[file]?.(edits); }
	dispatchProbes[file]?.(edits);
	if (mode === 'compare' || mode === 'pair') { require('./comparisonProbes.cjs')[file]?.(edits); }
	if (mode === 'pair') { pairProbes[file]?.(edits); }
	if (origins) {
		lineMap.push(0, origins[0]);
		for (let i = 0; i < code.length - 1; i++) { if (code[i] === '\n') { lineMap.push(origins[i + 1]); } }
	}
	return 'const P = globalThis.profile75;\n' + code;
}

function probes(mode = 'detailed') {
	const required = new Set([...Object.keys(dispatchProbes), ...(mode === 'detailed' ? Object.keys(files) :
		[...light, ...Object.keys(require('./comparisonProbes.cjs'))])]);
	if (mode === 'pair') { for (const key of Object.keys(pairProbes)) { required.add(key); } }
	if (mode === 'pair') { for (const key of Object.keys(files)) { required.add(key); } }
	const sourceLines = {};
	const missing = new Set(required);
	const plugin = { name: 'profile', setup(build) {
		build.onLoad({ filter: /[\\/]features[\\/](codeStyle[\\/].*|metadata[\\/]mdSparrowResident)\.ts$/ }, ({ path: filename }) => {
			const key = path.relative(path.resolve(__dirname, '../../../features/codeStyle'), filename).replaceAll('\\', '/').slice(0, -3);
			if (!required.has(key)) { return; }
			const lines = mode === 'pair' ? [] : undefined;
			const contents = transform(key, fs.readFileSync(filename, 'utf8'), mode, lines);
			if (lines) { sourceLines[key] = lines; }
			missing.delete(key);
			return { contents, loader: 'ts' };
		});
	} };
	return { plugin, sourceLines, verify() { if (missing.size) { throw Error('Missing probes: ' + [...missing]); } } };
}

module.exports = { probes, transform };
