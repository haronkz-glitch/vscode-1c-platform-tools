import { callbackEngine } from './callbackEngine';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { createIssueReader } from '../../features/codeStyle/actions/issuesOperations';
import type { ActionContext } from '../../features/codeStyle/actions/types';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { issuesTreeItem } from '../../features/codeStyle/presentation/issuesTreeItem';
import { CodeStyleProblemsPublisher } from '../../features/codeStyle/presentation/problemsPublisher';
import { createConfigurationCache } from '../../features/codeStyle/execution/engine';
import { canonicalFileUri, targetKeyOf } from '../../features/codeStyle/core/identity';
import type { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import type { ScanPlanner } from '../../features/codeStyle/core/scanPlanner';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { ScanPair } from '../../features/codeStyle/core/types';
import { MetadataSourceProvider } from '../../features/codeStyle/sources/metadata/metadataSource';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import type { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { fingerprint } from '../../features/codeStyle/userRules/ruleModule';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { forgetCachedReads } from '../../features/metadata/mdSparrowCache';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { effective, token, type Environment } from './helpers';
import { metadataRuntime, rights, roleFixture, roleGit } from './roleRightsFormats';

export async function checkRelatedRoles(e: Environment, format: 'designer' | 'edt', jar: string,
	rules: RuleRegistry, sources: SourceRegistry, planner: ScanPlanner) {
	const { root, project, store } = e;
	const names = ['ReadGoods', 'EditGoods', 'AddEditGoods'];
	const entries = names.map(name => ['Role', name]);
	const { object, configure } = await roleFixture(e, format, entries);
	const paths = await Promise.all(names.map((name, i) => object('Role', name, i + 5)));
	const source = sourceRoots(project)[0];
	const keys = paths.map(file => targetKeyOf(source, 'metadata', file));
	const xml = [rights(false, true), rights(false), rights(false, false, { Delete: false })];
	const files = await Promise.all(names.map((name, i) => e.write(format === 'designer'
		? 'Roles/' + name + '/Ext/Rights.xml' : 'src/Roles/' + name + '/Rights.rights', xml[i])));
	const ids = ['right-interactive-delete', 'right-delete', 'right-predefined-data-deletion',
		'right-subordinate-register-update', 'right-related-role-consistency'];
	const path = (id: string) => fixturePath('..', '..', '..', 'user-rules', id + '.js');
	const scripts = ids.map(id => createRequire(__filename)(path(id)) as RuleDefinition);
	const script = scripts[4];
	rules.addUserRules(scripts);
	const provider = new MetadataSourceProvider(createMockExtensionContext(root, root), key => store.inventoryRevision(key));
	sources.register(provider);
	const lists = mock.method(provider, 'listMetadata');
	const config = metadataRuntime(root, jar);
	const publisher = new CodeStyleProblemsPublisher(store);
	const { status, git, commit, changes } = roleGit(e);
	const pool = new WorkerPool(fixturePath('..', '..', '..', 'out/codeStyle/worker.js'), 1);
	let sequence = 0;
	const scan = async (scope?: string | readonly ScanPair[], ruleIds = [script.id]) => {
		const result = await planner.scan({ projectRoot: root, ruleIds, ...scope === undefined ? { mode: 'full' } :
			typeof scope === 'string' ? { mode: 'partial', files: [fileUri(scope)] } : { mode: 'partial', pairs: scope } },
		'roles-' + ++sequence, sequence, token);
		if (result.pairs.some(pair => pair.unchecked?.length)) { assert.ok(!result.complete, JSON.stringify(result)); }
		assert.deepEqual(result.errors, []);
		return store.getIssues({ ruleId: script.id });
	};
	try {
		const partial = await scan(files[1]);
		assert.deepEqual(partial.map(issue => issue.targetKey), [keys[1]]);
		const full = await scan();
		assert.deepEqual(full.filter(issue => issue.targetKey === keys[1]), partial);
		assert.deepEqual(full.map(issue => issue.targetKey).sort(), keys.slice(1).sort());
		const rule = { ...script, origin: 'user' as const };
		const inventory = await provider.enumerate(project, {}, token);
		const targets = new Map(inventory.targets.map(target => [target.targetKey, target]));
		const readIssueSnapshot: ActionContext['readIssueSnapshot'] = async () => ({
			status: 'ready', snapshot: { revision: '1', project, checkMode: 'all', settings: new SettingsProvider(rules).read(root),
				issues: full, rules: [rule], sourceKeys: [source.key], targets },
		});
		const page = await createIssueReader()({ projectKey: project.key, projectRoot: root, readIssueSnapshot } as ActionContext,
			{ action: 'listIssues', detail: 'full', filters: {}, limit: 10 });
		assert.ok(page.success, JSON.stringify(page.error));
		const { items } = page.data as { items: { issueId: string; file: string; metadata: { name: string } }[] };
		assert.equal(items.length, full.length);
		for (const issue of full) {
			const index = keys.indexOf(issue.targetKey);
			assert.equal(canonicalFileUri(issue.location.uri), canonicalFileUri(fileUri(files[index])));
			assert.ok(issue.message.includes(names[index - 1]) && issue.message.includes(names[index]));
			const item = items.find(row => row.issueId === issue.id);
			assert.equal(item?.metadata.name, names[index]);
			assert.equal(canonicalFileUri(vscode.Uri.joinPath(vscode.Uri.file(root), item!.file).toString()), canonicalFileUri(issue.location.uri));
			const leaf = issuesTreeItem({ kind: 'issue', id: issue.id, issue, rule }, vscode.Uri.file(root));
			assert.equal(leaf.command?.command, 'vscode.open');
			assert.equal(leaf.command?.arguments?.[0].toString(), issue.location.uri);
			const diagnostics = vscode.languages.getDiagnostics(vscode.Uri.parse(issue.location.uri));
			assert.ok(diagnostics.some(d => d.code === script.id && d.message === issue.message && d.severity === vscode.DiagnosticSeverity.Error));
		}
		lists.mock.resetCalls();
		await scan(undefined, ids.slice(0, 4));
		assert.equal(lists.mock.callCount(), 0);
		assert.deepEqual(await scan(undefined, ids), full);
		assert.ok(lists.mock.callCount() > 0);
		await pool.start();
		const engine = callbackEngine();
		const bindings = new Map([[script.id, { id: script.id, kind: 'module' as const, definitionRevision: 1,
			path: path(script.id), fingerprint: fingerprint(path(script.id)) }]]);
		for (const target of inventory.targets.filter(item => keys.slice(1).includes(item.targetKey))) {
			const run = (worker: boolean) => engine.checkTarget(project, target, provider, [script], { [script.id]: effective },
				token, () => 0, () => token, createConfigurationCache(), worker ? { runId: 'worker-' + ++sequence, pool, bindings,
					dispatch: <T>(_token: vscode.CancellationToken, start: () => Promise<T>) => start() } : undefined);
			const host = await run(false);
			assert.equal(host.pairs[0].issues.length, 1);
			assert.deepEqual(host.pairs[0].unchecked ?? [], []);
			assert.deepEqual(await run(true), host);
		}
		await fs.writeFile(files[0], xml[1]);
		const affected = store.invalidateUri(fileUri(files[0])).filter(pair => pair.ruleId === script.id);
		assert.deepEqual(affected.map(pair => pair.targetKey), [keys[1]]);
		assert.deepEqual((await scan(affected)).map(issue => issue.targetKey), [keys[2]]);
		await fs.writeFile(files[0], xml[0]);
		assert.deepEqual(await scan(store.invalidateUri(fileUri(files[0])).filter(pair => pair.ruleId === script.id)), full);
		await git('init', '-q');
		await commit();
		for (const index of [1, 0]) {
			await fs.appendFile(files[index], '\n');
			await changes();
			forgetCachedReads();
			for (let n = 0; n < 2; n++) {
				assert.deepEqual((await scan()).map(issue => issue.targetKey), index === 1 ? [keys[1]] : []);
			}
			await commit();
			await changes();
			assert.deepEqual(store.getIssues({ ruleId: script.id }), []);
		}
		store.applyCheckScope(project.key, { mode: 'all' });
		assert.deepEqual(await scan(), full);
		const composition = async () => {
			await configure();
			store.bumpInventory(project.key);
			const pairs = store.invalidateInventory(fileUri(source.entry));
			assert.ok(pairs.some(pair => pair.targetKey === keys[2]));
			return scan();
		};
		const remove = async (index: number) => {
			await fs.unlink(paths[index]);
			await fs.unlink(files[index]);
			store.removeUri(fileUri(paths[index]));
			entries.splice(entries.findIndex(([, name]) => name === names[index]), 1);
		};
		await remove(1);
		const fallback = await composition();
		assert.equal(fallback.length, 2);
		assert.ok(fallback.every(issue => issue.targetKey === keys[2] && issue.message.includes(names[0])));
		const read = provider.readRoleRights;
		const partialRights = mock.method(provider, 'readRoleRights', async (...args: Parameters<typeof read>) => {
			const result = await read(...args);
			return result.status === 'ready' && result.roleName === names[2] ? { ...result, rightsByKind: {}, complete: false,
				incomplete: { key: 'catalog', reason: 'Нет каталога' } } : result;
		});
		try {
			assert.deepEqual(await scan(files[2]), []);
			const [state] = store.getPairStates({ ruleId: script.id, targetKey: keys[2] });
			assert.ok(state.unchecked?.some(reason => reason.code === 'catalog'));
			for (const issue of fallback) { assert.ok(state.unverifiedPropertyKeys?.includes(issue.anchor!)); }
		} finally { partialRights.mock.restore(); }
		assert.deepEqual(await scan(files[2]), fallback);
		await fs.unlink(files[0]);
		assert.deepEqual(await scan(files[2]), []);
		await fs.writeFile(files[0], xml[0]);
		const restoredPairs = store.invalidateUri(fileUri(files[0])).filter(pair => pair.ruleId === script.id);
		assert.deepEqual(restoredPairs.map(pair => pair.targetKey), [keys[2]]);
		assert.deepEqual(await scan(restoredPairs), fallback);
		entries.push(['Role', names[1]]);
		await object('Role', names[1], 6);
		await fs.writeFile(files[1], xml[1]);
		const restored = await composition();
		assert.deepEqual(restored.map(issue => issue.id), full.map(issue => issue.id));
		assert.notEqual(restored.find(issue => issue.targetKey === keys[1])!.sourceVersion, partial[0].sourceVersion);
		await remove(1);
		entries.push(['Role', 'EditOther']);
		await object('Role', 'EditOther', 6);
		assert.deepEqual(await composition(), fallback);
		await remove(0);
		assert.deepEqual(await composition(), []);

		const probes: RuleDefinition[] = ['empty-list', 'missing-ref'].map(id => ({ ...script, id,
			supportsTarget: target => target.name === names[2], requires: ['metadata.list', 'metadata.roleRights'],
			check: async ({ metadata }) => {
				if (id === 'missing-ref') {
					const result = await metadata.roleRights('Role.ReadGoods');
					if (result.status === 'skipped') { return { status: 'skipped' }; }
					assert.equal(result.roleName, names[0]);
				} else {
					const result = await metadata.list('Document');
					assert.ok(result.status === 'ready' && result.complete);
					assert.deepEqual(result.objects.map(item => item.name), entries.some(([kind]) => kind === 'Document') ? ['Sale'] : []);
				}
				return [];
			} }));
		rules.addUserRules(probes);
		const selected = probes.map(rule => rule.id);
		await scan(files[2], selected);
		entries.push(['Role', names[0]], ['Document', 'Sale']);
		await object('Role', names[0], 5);
		await object('Document', 'Sale', 9);
		await fs.writeFile(files[0], xml[0]);
		await configure();
		store.bumpInventory(project.key);
		const pending = store.invalidateInventory(fileUri(source.entry)).filter(pair => selected.includes(pair.ruleId));
		assert.deepEqual(pending.map(pair => pair.ruleId).sort(), selected);
		await scan(pending, selected);
		for (const ruleId of selected) {
			assert.equal(store.getPairStates({ ruleId })[0]?.status, 'completed');
		}
	} finally {
		publisher.dispose();
		status.dispose();
		config.mock.restore();
		await pool.dispose();
		await stopMdSparrowResidents();
	}
}
