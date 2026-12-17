// Only the diagnostic bundles see these edits. Fail closed on source drift.
const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');
const dispatchProbes = require('./dispatchProbes.cjs');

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
		before('prepared.add(', 'readyAt.set(msg.operationId, P.time());');
		before('slot.current = assignment;', "P.span('queue.ready', readyAt.get(operationId)); readyAt.delete(operationId); P.msg('assign', assignment, task.target.sourceKind);");
		before('slot.port.postMessage(', "P.msg('send', assignment);");
		before('waiting.add(msg.kind', 'requestedAt.set(msg.operationId, P.time());');
		before("reply({ type: 'admit'", "P.span('queue.run', requestedAt.get(operationId)); requestedAt.delete(operationId);");
		before('scan.waiting.set(', "P.peak('bsl.backlog', scan.waiting.size + 1);");
	},
	'workers/workerPool': ({ before }) => {
		before('const worker = new Worker', "P.msg('spawn', identity);");
		before('didStart = instance.ready', "P.msg('ready', identity);");
		before("clearTimeout(timer);\n\t\t\t\tconst reason = stopping", 'P.workerExit(identity);');
		before('if (instance.active?.id === msg.taskId)', "P.msg(msg.type === 'sourceRequest' ? 'receive' : 'result', msg);");
		before('post(response);', `P.msg('reply', response, response.ok ?
			(response.value?.kind === 'knownBatchResult' ? response.value.items.filter(item => !item.ok).map(item => item.code === 'cancelled') : []) :
			response.error.code === 'cancelled');`);
		before('finish(undefined, result);', "P.msg('done', msg);");
	},
	'workers/workerTransport': ({ before }) => {
		before('const { task, taskId } = msg;', "P.msg('begin', msg);");
		before("post({ ...assignment, type: 'sourceRequest'", "P.msg('ask', assignment, ruleId, request.kind === 'readKnownBatch' ? [request.items[0].kind, request.items.length] : request.kind, requestId);");
		before('const read = pending.get(response.requestId);', "P.msg('answer', response);");
		before("post({ ...assignment, type: 'result'", "P.msg('return', assignment);");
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
		promise('vscode.workspace.decode', 'bsl.decodeHost');
	},
	'sources/metadata/metadataObjectSource': ({ before, promise, replace }) => {
		before('const combined = await this.metadata.composition.readGroup', 'const groupStart = P.time();');
		before("if (typeof ref === 'string' && combined.ownerStatus", "P.span('members.readGroup', groupStart);");
		before('const { object: owner, layers } = combined;', 'const fieldsStart = P.time();');
		before('let complete = combined.complete', "P.span('members.fieldsAndConflicts', fieldsStart);");
		promise('this.commonMembers', 'members.common');
		before('const result = await projectMembers', 'const projecting = P.time();');
		replace('}), ambiguous);', `}), ambiguous);
			P.span('members.projectMembers', projecting);
			P.group(version, section, declared.length, result.members?.length ?? result.fields?.length ?? result.names?.length ?? 0);`);
	},
	'sources/metadata/metadataSource': ({ promise }) => promise('runMdSparrowParamsRead', 'external.metadata'),
	'sources/metadata/queries/queryMetadataComposition': ({ method, before }) => {
		method('composeQueryTables', "'query.composeQueryTables'");
		before('const layers = group ? await', 'P.layers(item, group, used);');
	},
	'sources/metadata/queries/queryMetadataSource': ({ method, before, promise }) => {
		method('readLayer', "'query.readLayer'");
		method('fieldType', "'query.fieldType'");
		promise('runMdSparrowParamsRead', 'external.query');
		promise('ready.withTypes', 'query.withTypes');
		promise('withTypes', 'query.resolveTypes');
		before('if (forMember) { return (await read(token))', "if (forMember || !survey || common === undefined || chart === undefined) P.count('query.bypass');");
		before('let cold = false;', 'const cachedAt = P.time();');
		before('const previous = entry.current;\n\t\t\tif (cold', "P.span(cold ? 'query.loader' : 'query.cached', cachedAt);");
		before('return replace(entry, previous, prepare(await read(active)', "P.count('query.reread');");
		before('const result = prepare(local ? layer', "P.count(local ? 'query.localTypes' : 'query.rereadTypes');");

	},
	'sources/metadata/rights/roleRightsSource': ({ method, before, replace, promise }) => {
		for (const name of ['read', 'compose', 'extensionObjects']) method(name, "'rights." + name + "'");
		promise('runMdSparrowParamsRead', 'external.rights');
		replace('token =>\n\t\t\tcachedByFiles(key, [], [rightsVersion], async () => {', `async token => {
			let loaded = false;
			const cachedAt = P.time();
			const value = await cachedByFiles(key, [], [rightsVersion], async () => {
				loaded = true;`);
		replace('}));\n\t\tcheck();', `});
			P.span(loaded ? 'rights.loader' : 'rights.cached', cachedAt);
			return value;
		});
		check();`);
		before('const owners = composition.owners', 'const filterAt = P.time(); P.owner(composition.owners);');
		before('const reason = !inventoryComplete', "P.span('rights.filter', filterAt);");
	},
	'cache/hostCache': ({ before }) => {
		before('pending.consumers++;', `if (pending.consumers && typeof key === 'string') {
			if (key.startsWith('["code-style-role-rights-dto"')) P.count('rights.shared');
			if (key.startsWith('["code-style-query-tables"')) P.count('query.shared');
			if (key.startsWith('types:["code-style-query-tables"')) P.count('query.sharedTypes');
		}`);
	},
	'core/issueStore': ({ method, before }) => {
		for (const name of ['commitTarget', 'commitMetadata', 'assessInputs', 'reconcileFull']) method(name, "'store." + name + "'");
		before('const before = this.resultRevision(first.projectKey);', 'const applying = P.time();');
		before("if (!bsl && invalidated.rules.size)", "P.span('store.apply', applying); const publishing = P.time();");
		before('const affected = retry.flatMap', "P.span('store.publish', publishing);");
	}
};

function transform(file, source) {
	let code = source.replaceAll('\r\n', '\n');
	const replace = (needle, next) => {
		if (code.split(needle).length !== 2) throw Error(file + ': missing or ambiguous: ' + needle);
		code = code.replace(needle, () => next);
	};
	const before = (needle, insert) => replace(needle, insert + ' ' + needle);
	function unique(predicate, name) {
		const tree = ts.createSourceFile(file + '.ts', code, ts.ScriptTarget.Latest, true);
		const found = [];
		function visit(node) {
			if (predicate(node)) found.push(node);
			ts.forEachChild(node, visit);
		}
		visit(tree);
		if (found.length !== 1) throw Error(file + ': ' + name + ' matched ' + found.length);
		return found[0];
	}
	function method(name, label) {
		const { body } = unique(n => (ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.getText() === name, name);
		code = code.slice(0, body.getStart() + 1) + 'const profileAt = P.time(); try {' +
			code.slice(body.getStart() + 1, body.end - 1) + '} finally { P.span(' + label + ', profileAt); }' + code.slice(body.end - 1);
	}
	function promise(name, label) {
		const call = unique(n => ts.isCallExpression(n) && n.expression.getText() === name, name);
		code = code.slice(0, call.getStart()) + `P.wait('${label}', P.time(), ${call.getText()})` + code.slice(call.end);
	}
	const edits = { replace, before, method, promise };
	files[file]?.(edits);
	dispatchProbes[file]?.(edits);
	return 'const P = globalThis.profile75;\n' + code;
}

function probes() {
	const required = new Set([...Object.keys(files), ...Object.keys(dispatchProbes)]);
	const missing = new Set(required);
	const plugin = { name: 'profile', setup(build) {
		build.onLoad({ filter: /[\\/]features[\\/]codeStyle[\\/].*\.ts$/ }, ({ path: filename }) => {
			const key = path.relative(path.resolve(__dirname, '../../../features/codeStyle'), filename).replaceAll('\\', '/').slice(0, -3);
			if (!required.has(key)) return;
			const contents = transform(key, fs.readFileSync(filename, 'utf8'));
			missing.delete(key);
			return { contents, loader: 'ts' };
		});
	} };
	return { plugin, verify() { if (missing.size) throw Error('Missing probes: ' + [...missing]); } };
}

module.exports = { probes, transform };
