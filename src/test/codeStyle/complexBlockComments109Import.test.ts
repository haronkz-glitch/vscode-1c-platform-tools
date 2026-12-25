import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { listCandidates } from '../../shared/workspaceProjects';
import * as contracts from '../../features/codeStyle/contracts/rule';
import * as diagnostics from '../../features/codeStyle/contracts/diagnostics';
import * as targets from '../../features/codeStyle/contracts/targets';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import type * as validation from '../../features/codeStyle/core/ruleCatalog/validateRule';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import { CodeStyleService } from '../../features/codeStyle/service';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { cleanupTestWorkspace, createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { saveAndObserveBsl } from './bslBatchOperations';
import { loadSubject } from './loadSubject';

const id = 'complex-block-comments';
const source = () => vscode.Uri.file(fixturePath('../../../user-rules', id + '.js'));
const defaults = { checkBlocks: true, checkQueries: true, minBlockStatements: 6, minQuerySources: 5, maxWrapperStatements: 3 };
const program = [
	'Procedure Process()', '  If True Then', '    A(); B(); C(); D(); E(); F();', '  EndIf;',
	'  Q = "SELECT 1 FROM Catalog.A AS A, Catalog.B AS B, Catalog.C AS C, Catalog.D AS D, Catalog.E AS E";', 'EndProcedure',
].join('\n');

interface PageItem {
	file: string; ruleId: string; sourceKind: string; anchor: string; message: string;
	range: { start: { line: number; column: number }; end: { line: number; column: number } };
}

/** Runs in the existing multi-root VS Code test workspace; no fake store or direct result injection. */
export async function verifyComplexBlockCommentsImport(folder: vscode.Uri) {
	const root = folder.fsPath, projectKey = projectKeyOf(root);
	const file = vscode.Uri.joinPath(folder, 'complex-comments-' + randomUUID() + '.bsl');
	const storage = await createTestWorkspace({ template: 'empty-project' });
	const globalStorageUri = vscode.Uri.file(storage);
	const context = { ...createMockExtensionContext(root, fixturePath('../../..')), globalStorageUri, globalStoragePath: storage };
	const cfg = vscode.workspace.getConfiguration('1c-platform-tools'), auto = 'codeStyle.scanOnSave', rules = 'codeStyle.projectRules';
	const prevAuto = cfg.inspect(auto)?.globalValue, prevRules = cfg.inspect(rules)?.globalValue;
	const pool = new WorkerPool(fixturePath('../../../out/codeStyle/worker.js'), 1, undefined, fixturePath('../../../out/codeStyle/dispatcher.js'));
	let service: CodeStyleService | undefined, loader: UserRuleLoader | undefined;
	try {
		await cfg.update(auto, false, vscode.ConfigurationTarget.Global);
		await cfg.update(rules, { [projectKey]: Object.fromEntries(builtinRules.map(rule => [rule.id, { enabled: false }])) }, vscode.ConfigurationTarget.Global);
		await listCandidates();
		const current = service = new CodeStyleService(context, pool, false);
		await current['events']['projects'].ready;
		current['events'].knownProject(projectKey)!.watchers?.dispose();
		const store = new UserRuleStorage(globalStorageUri);
		loader = new UserRuleLoader(store, current);
		assert.deepEqual(await loader.restore(), { loaded: 0, errors: [] });
		assert.equal(current.userRuleImportTarget(id), undefined);
		// Host loader and WorkerRules both call exportedRule → validateRule. Simulate only
		// the capability set of released rev18, not a changed minVersion or fake JS.
		const old = await loadSubject<typeof validation>('core/ruleCatalog/validateRule.ts', {
			'../../contracts/diagnostics': diagnostics, '../../contracts/targets': targets, './ruleVersions': versions,
			'../../contracts/rule': { ...contracts, RULE_CONTEXT_METHODS: contracts.RULE_CONTEXT_METHODS.filter(name => name !== 'analyzeBslLayout') },
		});
		const manifest: contracts.RuleDefinition = require(source().fsPath);
		assert.deepEqual(manifest.requires, ['analyzeBslLayout', 'checkCancellation']);
		assert.throws(() => old.validateRule(manifest), /requires.*analyzeBslLayout/u);
		assert.equal((await loader.importScript(source())).status, 'added');
		const installed = current.listRules().filter(rule => rule.id === id);
		assert.equal(installed.length, 1);
		assert.equal(installed[0].origin, 'user');
		assert.equal(installed[0].defaultSeverity, 'warning');
		assert.deepEqual(current.getSettings(root)!.rules[id].options, defaults);
		const before = current.userRuleImportTarget(id)!.definitionRevision;
		assert.equal((await loader.importScript(source(), async prompt => prompt.ruleId === id)).status, 'updated');
		assert.ok(current.userRuleImportTarget(id)!.definitionRevision > before);
		assert.equal((await store.list()).length, 1);
		await pool.start();
		await pool.storeClient!.ready();
		assert.ok(pool.storeClient!.worker && pool.dispatcher && pool['slots'][0].instance!.worker.threadId > 0);
		await saveAndObserveBsl(current, file, '\uFEFF' + program, true);
		async function scan() {
			// listIssues requires coverage, not just an isolated ticket committed for one file.
			const result = await current.scanProject(root);
			assert.equal(result.status, 'completed', JSON.stringify(result.errors));
			const page = await current.dispatch('listIssues', {action: 'listIssues', detail: 'full', filters: {ruleIds: [id]}}, root, 'codeStyle_getIssues');
			assert.equal(page.success, true, JSON.stringify(page.error));
			const data = page.data as unknown as {status: string; items: PageItem[]; hasMore: boolean};
			assert.equal(data.status, 'ready');
			assert.equal(data.hasMore, false);
			return data.items.filter(item => item.file === path.basename(file.fsPath));
		}
		const first = await scan();
		assert.deepEqual(first.map(i => [i.ruleId, i.sourceKind, i.anchor, i.range]), [
			[id, 'bsl', 'block:1:2:missing-comment', {start: {line: 2, column: 3}, end: {line: 2, column: 5}}],
			[id, 'bsl', 'query:4:2:missing-comment', {start: {line: 5, column: 3}, end: {line: 5, column: 4}}],
		]);
		assert.match(first[0].message, /6.*порог\s+6/iu);
		assert.match(first[1].message, /5.*порог\s+5/iu);
		await current.updateRuleSettings(root, [{ ruleId: id, patch: { options: { checkBlocks: false } } }]);
		assert.deepEqual((await scan()).map(i => [i.anchor, i.message]), [[first[1].anchor, first[1].message]]);
		await saveAndObserveBsl(current, file, '\uFEFF' + program.replace('  Q =', '  // Источники для отчёта\n  Q ='));
		assert.deepEqual(await scan(), []);
	} finally {
		loader?.dispose();
		if (service) { await service.dispose(); } else { await pool.dispose(); }
		await cfg.update(rules, prevRules, vscode.ConfigurationTarget.Global);
		await cfg.update(auto, prevAuto, vscode.ConfigurationTarget.Global);
		await fs.rm(file.fsPath, { force: true });
		await cleanupTestWorkspace(storage);
	}
}
