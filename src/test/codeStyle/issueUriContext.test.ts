import { TargetInputs } from '../../features/codeStyle/sources/freshness/inputs';
import * as assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { sourceCalls } from './sourceCalls';
import { canonicalFileUri } from '../../features/codeStyle/core/identity';
import { IssueStore } from '../../features/codeStyle/core/issueStore';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import type { Issue } from '../../features/codeStyle/contracts/diagnostics';
import type { StoreChange } from '../../features/codeStyle/core/types';
import { withFacts, issuedTicket, deferred, environment, type Environment } from './helpers';

suite('Code Style: URI-контекст хранилища', () => {
	let e: Environment;
	setup(async () => { e = await environment(); });
	teardown(async () => { await e.cleanup(); });

	test('#69: приём BSL не перепроверяет URI обоих правил', async () => {
		const files = ['A.xml', 'B.xml', 'C.xml'].map(name => path.join(e.dir, name));
		const shared = await e.write('Shared.xml');
		const version = await persistedVersion(fileUri(shared));
		const entries = await Promise.all(['test-a', 'test-b'].map(async (id, i) => ({
			status: 'completed' as const, issues: [], ticket: withFacts({ ...await e.ticket(1, id), dependencies: [
				...files.slice(i, i + 2).map(file => ({ uri: fileUri(file), version: null, generation: 0 })),
				{ uri: fileUri(shared), version, generation: 0 },
			] }),
		})));
		const calls = sourceCalls();
		try {
			assert.deepEqual((await e.store.commitTarget(entries)).map(r => r.applied), [true, true]);
			assert.equal(calls.roots(), 0);
			assert.deepEqual(files.map(calls.real), [0, 0, 0]);
			assert.deepEqual(files.map(calls.last), [0, 0, 0]);
			assert.deepEqual(calls.stats(e.root), []);
		} finally { calls.restore(); }
	});

	test('#53: подтверждённое отсутствие не перепроверяется при приёме', async () => {
		const dir = path.join(e.dir, 'Ext');
		e.project.layout.extensions.push({ dir, name: 'Ext', format: 'designer', isExtension: true });
		const uri = fileUri(path.join(dir, 'DefinedTypes', 'Missing.xml'));
		const verify = async (expected: boolean) => {
			const ticket = withFacts({ ...await e.ticket(), dependencies: [{ uri, version: null, generation: 0 }] });
			assert.equal(await e.store.commit(ticket, []), expected);
			const [pair] = await e.store.commitTarget([{ ticket, status: 'completed', issues: [] }]);
			assert.equal(pair.applied, expected);
		};
		await fs.mkdir(dir);
		await verify(true);
		await fs.rmdir(dir);
		await verify(true);
	});

	test('#53: чужой адрес не получает допуск и не публикуется', async () => {
		const uri = fileUri(path.join(e.root, 'outside/Missing.xml'));
		const ticket = { ...await e.ticket(), dependencies: [{ uri, version: null, generation: 0 }] };
		assert.throws(() => withFacts(ticket));
		assert.equal(await e.store.commit(ticket, []), false);
		const [pair] = await e.store.commitTarget([{ ticket, status: 'completed', issues: [] }]);
		assert.equal(pair.applied, false);
	});

	for (const code of ['EACCES', 'ENOTDIR']) {
		test('042-09-0005: ' + code + ' при получении версии не подтверждает отсутствие', async () => {
			const uri = fileUri(path.join(e.dir, 'Missing.xml'));
			const ticket = await e.ticket();
			const inputs = new TargetInputs(e.project, ticket.target, () => 0);
			inputs.initialFacts();
			const stat = mock.method(fs, 'stat', new Proxy(fs.stat, { apply(method, receiver, args) {
				if (fileUri(args[0]) === uri) { return Promise.reject(Object.assign(new Error(code), { code })); }
				return Reflect.apply(method, receiver, args);
			} }));
			try {
				await assert.rejects(inputs.file(inputs.resolve(uri)).version, { code });
				assert.equal(await e.store.commit({ ...ticket, inputProof: inputs.proof(ticket),
					dependencies: [{ uri, version: null, generation: 0 }] }, []), false);
			} finally { stat.mock.restore(); inputs.dispose(); }
		});
	}

	test('042-09-0005: commit и пропуск по описанию различают канонизацию и строгую проверку сохранённого URI', async () => {
		const configurationFile = vscode.Uri.joinPath(vscode.Uri.file(e.dir), 'Configuration.xml').fsPath;
		const objectFile = await e.write('CommonModules/Test.xml');
		const uri = fileUri(objectFile), config = fileUri(configurationFile);
		const configurationVersion = await persistedVersion(config), targetVersion = await persistedVersion(uri);
		const target = { ...e.target, uri, sourceKind: 'metadata' as const,
			metadata: { configurationFile, objectFile, configurationVersion, targetVersion } };
		const ticket = issuedTicket(e.store, { ...await e.ticket(), target, sourceVersion: targetVersion,
			dependencies: [{ uri: config, version: configurationVersion, generation: 0 }] });
		const parse = mock.method(vscode.Uri, 'parse');
		const count = (key: string) => parse.mock.calls.filter(call => call.arguments[1] === true && call.arguments[0] === key).length;
		try {
			assert.ok(await e.store.commit(ticket, []));
			assert.deepEqual([count(uri), count(config)], [1, 1]);
			e.store.invalidateUri(config);
			const descriptor = issuedTicket(e.store, { ...ticket, sequence: 2, dependencies: [], sourceVersion: '' });
			parse.mock.resetCalls();
			assert.ok(await e.store.deactivatePair(descriptor));
			assert.deepEqual([count(uri), count(config)], [1, 1]);
			const pending = issuedTicket(e.store, { ...descriptor, sequence: 3 });
			e.store.removeUri(config);
			assert.equal(await e.store.deactivatePair(pending), false);
			await e.write('Configuration.xml', '<changed/>');
			assert.equal(await e.store.deactivatePair(descriptor), false);
		} finally { parse.mock.restore(); }
	});

	for (const scenario of ['group', 'previous', 'completed', 'failed', 'cancelled', 'configuration']) {
		test('066 A3: подтверждение пропусков по описанию — ' + scenario, async () => {
			const { store, dir } = e, base = await e.ticket();
			const configurationFile = path.join(dir, 'Configuration.xml'), objectFile = await e.write('CommonModules/Test.xml');
			const uri = fileUri(objectFile), config = fileUri(configurationFile);
			const targetVersion = await persistedVersion(uri), configurationVersion = await persistedVersion(config);
			const target = { ...e.target, sourceKind: 'metadata' as const, uri,
				metadata: { configurationFile, objectFile, targetVersion, configurationVersion } };
			const cancel = new vscode.CancellationTokenSource();
			const ids = ['test-a', 'test-b', 'test-c', 'test-d'];
			store.setRuleRevisions(e.project.key, { 'test-c': 'r1', 'test-d': 'r1' });
			const entries = ids.map((ruleId, i) => {
				const completed = i === 1 && scenario === 'completed';
				const ticket = issuedTicket(store, { ...base, ruleId, target, sequence: 2,
					cancellation: i === 1 ? cancel.token : base.cancellation, sourceVersion: completed ? targetVersion : '',
					dependencies: completed ? [{ uri: config, version: configurationVersion, generation: 0 }] : [] });
				return { ticket, status: completed ? 'completed' as const : 'skipped' as const, issues: [] };
			});
			if (scenario === 'previous') {
				assert.ok(await store.commit(withFacts({ ...entries[1].ticket, sequence: 1, sourceVersion: targetVersion,
					dependencies: [{ uri: config, version: configurationVersion, generation: 0 }] }), []));
			}
			if (scenario === 'configuration') { await e.write('Configuration.xml', 'Другая версия'); }
			const signals: number[] = [];
			store.onDidChangeCoverage(() => signals.push(store['freshness']['skipped'].size));
			if (scenario === 'configuration') { store.invalidateUri(config); }
			if (scenario === 'cancelled') { cancel.cancel(); }
			if (scenario === 'failed') { entries[0].ticket = { ...entries[0].ticket, sourceVersion: 'wrong' }; }
			try {
				const results = await store.commitMetadata(entries);
				assert.deepEqual(results.map(item => item.ruleId), ids);
				assert.deepEqual(results.map(item => item.applied), ids.map((_, i) => scenario !== 'configuration' &&
					!(scenario === 'failed' && !i) && !(scenario === 'cancelled' && i === 1)));
				if (scenario === 'group') {
					assert.deepEqual(signals, [4]);
					assert.deepEqual(store.getPairStates(), []);
				}
				if (scenario === 'cancelled') { assert.equal(signals.at(-1), 3); }
				if (scenario === 'completed' || scenario === 'previous') {
					assert.equal(store.getPairStates().length, 1);
				}
				assert.equal(store['freshness']['skipped'].size, results.filter(result => result.applied && result.status === 'skipped').length);
			} finally { cancel.dispose(); }
		});
	}

	test('066 A1: кратности ролей и версий в двух проектах после каждого перехода', async () => {
		const other = await environment();
		const { store, project } = e, { inputs } = store['freshness'];
		const shared = fileUri(await e.write('Shared.xml')), alias = shared.replace('Shared', '%53hared');
		const key = canonicalFileUri(shared), version = await persistedVersion(shared);
		const rows = new Map<string, { project: string; refs: number; current: boolean; stale: boolean }>();
		const check = () => {
			assert.deepEqual(new Set(inputs['byUri'].get(key)), new Set(rows.keys()));
			const current = [...rows.values()].filter(row => row.current).length;
			assert.equal(store.knownSourceVersion(shared), current ? version : undefined);
			const known = inputs['known'].get(key);
			assert.equal(known?.current ?? 0, current);
			assert.equal(known?.counts.get(version) ?? 0, rows.size);
			for (const owner of [project, other.project]) {
				const active = [...rows].filter(([, row]) => row.project === owner.key && !row.stale);
				const index = inputs['versions'].get(owner.key)?.get(key);
				assert.equal(index?.all.get(version) ?? 0, active.reduce((sum, [, row]) => sum + row.refs, 0));
				assert.deepEqual(index?.groups.get(version) ?? new Set(), new Set(active.map(([id]) => id)));
				if (!active.length) { assert.equal(index, undefined); }
			}
		};
		try {
			store.setRuleRevisions(other.project.key, { 'test-a': 'r1' });
			const dependency = (uri: string) => ({ uri, version, generation: 0 });
			for (const [owner, id] of [[e, 'test-a'], [e, 'test-b'], [other, 'test-a']] as const) {
				const ticket = await owner.ticket(1, id);
				const issue = owner.issue(id, id);
				const dependencies = [dependency(shared), dependency(alias)];
				const [result] = await store.commitTarget([{ ticket: withFacts({ ...ticket, dependencies, project: owner === e ? e.project : {
					...other.project, root: path.dirname(other.root), layout: { ...other.project.layout, others: [e.project.layout.configuration!] },
				} }), status: 'completed',
					issues: [{ ...issue, relatedLocations: [{ ...issue.location, uri: alias }, issue.location] }] }]);
				assert.ok(result.applied);
				rows.set(IssueStore.pairId(owner.project.key, id, ticket.target.targetKey),
					{ project: owner.project.key, refs: 2, current: true, stale: false });
				check();
			}
			assert.ok(store.fail(await e.ticket(2), 'error'));
			rows.get(IssueStore.pairId(project.key, 'test-a', e.target.targetKey))!.current = false;
			check();
			await e.write('Shared.xml', 'Версия после изменения');
			assert.deepEqual(await store.changedVersionUris(project.key, () => true), [key]);
			const ticket = await e.ticket(3);
			store.invalidateUri(shared);
			const [result] = await store.commitTarget([{ ticket: withFacts({ ...ticket, dependencies: [dependency(shared)] }),
				status: 'completed', issues: [] }]);
			assert.equal(result.status, 'stale');
			for (const row of rows.values()) {
				row.stale = true; row.current = false;
			}
			check();
			assert.deepEqual(await store.changedVersionUris(project.key, () => true), []);
			assert.deepEqual(await store.changedVersionUris(other.project.key, () => true), []);
			for (let i = 0; i < 2; i++) {
				assert.equal(store.invalidateUri(alias).length, 3);
				for (const row of rows.values()) { row.current = false; row.stale = true; }
				check();
			}
			for (const ruleId of ['test-a', 'test-b']) {
				store.removeRule(ruleId, true);
				for (const id of rows.keys()) { if (id.includes(ruleId)) { rows.delete(id); } }
				check();
			}
			assert.ok(!inputs['known'].has(key) && !inputs['byUri'].has(key));
		} finally { await other.cleanup(); }
	});

	test('066 A5: замена основания во время сверки Git не порождает второе чтение или ложное изменение', async () => {
		const { store, project, target } = e;
		const first = await e.ticket(), uri = fileUri(await e.write('Other.bsl'));
		const other = { ...target, targetKey: 'other', uri };
		assert.ok(await store.commit(first, []));
		assert.ok(await store.commit(withFacts({ ...first, target: other, sourceVersion: await persistedVersion(uri) }), []));
		const entered = deferred<void>(), release = deferred<void>();
		const reads: string[] = [];
		let writing = false;
		const stat = mock.method(fs, 'stat', new Proxy(fs.stat, { async apply(method, receiver, args) {
			if (!writing && args[1]?.bigint) {
				const input = canonicalFileUri(fileUri(args[0]));
				reads.push(input);
				if (input === canonicalFileUri(target.uri)) { entered.resolve(); await release.promise; }
			}
			return Reflect.apply(method, receiver, args);
		} }));
		try {
			const check = store.changedVersionUris(project.key, () => true);
			await entered.promise;
			writing = true;
			store.invalidateUri(target.uri);
			assert.ok(await store.commit(await e.ticket(2), []));
			writing = false;
			release.resolve();
			assert.deepEqual(await check, []);
			assert.deepEqual(reads, [target.uri, uri].map(canonicalFileUri));
		} finally { release.resolve(); stat.mock.restore(); }
	});

	test('015-05-0013: канонизации зависят от числа URI, а не числа замечаний', async () => {
		const primary = fileUri(await e.write('Основное место.bsl'));
		const related = fileUri(await e.write('Связанное место.bsl'));
		const template = e.issue();
		const location = { ...template.location, uri: primary };
		const relatedLocations = [{ ...location, uri: related }];
		const observed = new Set([primary, related]);
		const parse = mock.method(vscode.Uri, 'parse');
		const canonicalizations = () => parse.mock.calls.filter(call => call.arguments[1] === true && observed.has(call.arguments[0]))
			.map(call => call.arguments[0]);
		try {
			let previousContext: unknown;
			for (const count of [1, 1_000]) {
				const ticket = await e.ticket(count);
				const issues = Array.from({ length: count }, (_, i) => ({ ...template, id: String(i), location, relatedLocations }));
				parse.mock.resetCalls();
				const [result] = await e.store.commitTarget([{ ticket, status: 'completed', issues }]);
				assert.ok(result.applied);
				// New addresses require one canonicalization; equal owned address tables require none.
				assert.deepEqual(canonicalizations(), count === 1 ? [primary, related] : []);
				const context = e.store['freshness']['bases'].values().next().value!.uris;
				if (previousContext) { assert.strictEqual(context, previousContext); }
				previousContext = context;
				assert.deepEqual([context.keys.size, context.indexed.size, context.presentation.size], [3, 3, 2]);
				parse.mock.resetCalls();
				assert.equal(e.store.getIssues({ uri: primary }).length, count);
				assert.equal(e.store.getPairStates({ uri: related }).length, 1);
				assert.deepEqual(canonicalizations(), [primary, related]);
				const byRelated={projectKey:e.project.key,uri:related,status:'current'} as const;
				const states=e.store.read({kind:'pairs',filter:byRelated,fields:['ruleId'],include:{target:true}});
				assert.deepEqual(states.rows.map(r=>[r.ruleId,r.target.uri]),[[ticket.ruleId,ticket.target.uri]]);
				assert.equal(e.store.read({kind:'issues',filter:byRelated,at:states.stamp}).total,0);
				assert.equal(e.store.read({kind:'pairs',filter:{...byRelated,projectKey:'other-project'}}).total,0);
				parse.mock.resetCalls();
				const query = e.store.query({ uri: primary });
				assert.equal(query.issues.length, count);
				assert.equal(query.pairStates.length, 1);
				assert.deepEqual(canonicalizations(), [primary]);
			}
			const changed = fileUri(await e.write('Другое место.bsl'));
			observed.add(changed);
			parse.mock.resetCalls();
			assert.ok(await e.store.commit(await e.ticket(1_001), [{ ...template, location: { ...location, uri: changed }, relatedLocations }]));
			assert.deepEqual(canonicalizations(), [changed, related]);
			assert.equal(e.store.tracksUri(primary), false);
			assert.equal(e.store.getIssues({ uri: changed }).length, 1);
			parse.mock.resetCalls();
			assert.ok(await e.store.commit(await e.ticket(1_002), []));
			assert.deepEqual(canonicalizations(), []);
			assert.equal(e.store.tracksUri(primary), false);
			assert.equal(e.store.tracksUri(related), false);
			const context = e.store['freshness']['bases'].values().next().value!.uris;
			assert.deepEqual([context.keys.size, context.indexed.size, context.presentation.size], [1, 1, 1]);
		} finally { parse.mock.restore(); }
	});

	test('015-08-0012: разные написания, регистр и UNC в индексах и событиях', async () => {
		const uri = fileUri(await e.write('Case Модуль #100%.bsl'));
		const alias = uri.replace('Case', '%43ase');
		const caseVariant = uri.replace('Case', 'case');
		const unc = 'file://Server/Share/Related%20%23%25.bsl';
		const uncAlias = unc.replace('Related', '%52elated');
		const targetKey = canonicalFileUri(e.target.uri), fileKey = canonicalFileUri(uri);
		const template = e.issue();
		const relatedLocations = [unc, e.target.uri].map(uri => ({ ...template.location, uri }));
		const issues = [uri, alias, caseVariant].map((uri, i) => ({ ...template, id: String(i),
			location: { ...template.location, uri }, relatedLocations }));
		const events: StoreChange[] = [];
		e.store.onDidChange(change => events.push(change));
		const ticket = await e.ticket();
		assert.ok(await e.store.commit(ticket, issues));
		const matching = process.platform === 'win32' ? 3 : 2;
		assert.equal(e.store.getIssues({ uri: alias }).length, matching);
		assert.equal(e.store.getIssues({ uri: caseVariant }).length, process.platform === 'win32' ? 3 : 1);
		assert.equal(e.store.getPairStates({ uri: uncAlias }).length, 1);
		assert.deepEqual(e.store.getIssues({ uri: uncAlias }), []);
		assert.equal(e.store.knownSourceVersion(e.target.uri), ticket.sourceVersion);
		assert.equal(e.store.knownSourceVersion(uncAlias), undefined);
		const files = e.store.getIssueTreeFiles({ grouping: 'severity', groupKey: 'warning', ruleId: 'test-a' });
		assert.equal(files.find(file => file.uri === fileKey)?.count, matching);
		assert.equal(files.some(file => file.uri === canonicalFileUri(unc)), false);
		assert.deepEqual(events[0].uris, [...new Set([targetKey, fileKey, canonicalFileUri(caseVariant)])]);
		assert.equal(e.store.invalidateUri(uncAlias).length, 1);
		assert.equal(e.store.getIssueTreeSummary('severity').total, 0);
	});

	test('015-08-0013: замена удаляет старые ключи пары и сохраняет соседние вклады', async () => {
		const oldUri = fileUri(await e.write('Старая локация.bsl'));
		const newUri = fileUri(await e.write('Новая локация.bsl'));
		const oldDependency = fileUri(await e.write('Старая зависимость.bsl'));
		const newDependency = fileUri(await e.write('Новая зависимость.bsl'));
		const withDependency = async (sequence: number, uri: string) => (withFacts({ ...await e.ticket(sequence),
			dependencies: [{ uri, version: await persistedVersion(uri), generation: e.store.fileGeneration(uri) }] }));
		const located = (id: string, uri: string): Issue => ({ ...e.issue(id), location: { ...e.issue().location, uri } });
		const changes: StoreChange[] = [];
		e.store.onDidChange(change => changes.push(change));
		const first = await withDependency(1, oldDependency);
		assert.ok(await e.store.commit(first, [located('first', oldUri)]));
		assert.ok(await e.store.commit(await e.ticket(1, 'test-b'), [e.issue('neighbor', 'test-b')]));
		const order = [...e.store['results']['pairs'].keys()];
		assert.ok(await e.store.commit(await withDependency(2, newDependency), [located('second', newUri)]));
		assert.deepEqual([...e.store['results']['pairs'].keys()], order);
		assert.deepEqual(changes.at(-1)?.uris, [e.target.uri, oldUri, newUri].map(canonicalFileUri));
		assert.equal(e.store.tracksUri(oldUri), false);
		assert.equal(e.store.tracksUri(oldDependency), false);
		assert.equal(e.store.knownSourceVersion(newDependency), await persistedVersion(newDependency));
		assert.equal(e.store.getIssueTreeSummary('severity').total, 2);
		const exposed = e.store.getIssues({ uri: newUri })[0];
		(exposed.location as { uri: string }).uri = oldUri;
		assert.equal(e.store.getIssues({ uri: newUri })[0].location.uri, newUri);
		assert.ok(e.store.fail(await e.ticket(3), 'error'));
		assert.ok(await e.store.deactivatePair(await e.ticket(4)));
		for (let i = 0; i < 2; i++) {
			assert.equal(e.store.invalidateUri(newDependency).length, 0, 'Исторический вход не отменяет живой пропуск');
			assert.equal(e.store.getIssueTreeSummary('severity').total, 1);
		}
		e.store.removeRule('test-a', true);
		assert.equal(e.store.tracksUri(newUri), false);
		assert.equal(e.store.tracksUri(newDependency), false);
		assert.deepEqual(e.store.getIssues().map(issue => issue.id), ['neighbor']);
		e.store.setRuleRevisions(e.project.key, { 'test-a': 'r1' });
		assert.ok(e.store.fail(await withDependency(5, newDependency), 'error'));
		assert.deepEqual(e.store.getPairStates({ uri: newDependency }).map(pair => pair.status), ['error']);
		assert.equal(e.store.invalidateUri(newDependency).length, 1);
		e.store.dispose();
		assert.equal(e.store.tracksUri(e.target.uri), false);
	});

	test('ID-042-10-0003: все причины публикации передают канонические URI, включая обновление индикатора', async () => {
		const store = new IssueStore(() => true);
		const events: StoreChange[] = [];
		store.onDidChange(event => events.push(event));
		try {
			const { key } = e.project;
			store.setRuleRevisions(key, { 'test-a': 'r1', 'test-b': 'r1' });
			const uri = fileUri(await e.write('Roles/Test.xml', '<Role/>')).replace('Test.xml', '%54est.xml');
			const target = { ...e.target, sourceKind: 'metadata' as const, uri };
			const ticket = issuedTicket(store, { ...await e.ticket(), target, sourceVersion: await persistedVersion(uri) });
			const unc = 'file://Server/Share/%52elated%20File.xml';
			const issue = { ...e.issue(), sourceKind: target.sourceKind, location: { ...e.issue().location, uri: unc } };
			assert.ok(await store.commit(ticket, [issue]));
			store.setRuleRevisions(key, { 'test-b': 'r2' });
			store.removeProject(key);
			const files = [target.uri, unc].map(canonicalFileUri);
			assert.deepEqual(events.map(({ reason, uris }) => [reason, uris]), [
				['commit', files], ['settings', [files[0]]], ['invalidate', files], ['remove', files],
			]);
			assert.deepEqual(events[1].issueBuckets, []);
		} finally { store.dispose(); }
	});
});
