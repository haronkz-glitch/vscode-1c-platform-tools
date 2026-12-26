import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { userScript, verifyMissingCapability, withWorkspaceImport } from './workspaceImportFixture';
import { saveAndObserveBsl } from './bslBatchOperations';

const id = 'complex-block-comments';
const source = () => userScript(id);
const defaults = { checkBlocks: true, checkQueries: true, minBlockStatements: 6, minQuerySources: 5, maxWrapperStatements: 3 };
const program = [
	'Procedure Process()', '  If True Then', '    A(); B(); C(); D(); E(); F();', '  EndIf;',
	'  Q = "SELECT 1 FROM Catalog.A AS A, Catalog.B AS B, Catalog.C AS C, Catalog.D AS D, Catalog.E AS E";', 'EndProcedure',
].join('\n');

/** Runs in the existing multi-root VS Code test workspace; no fake store or direct result injection. */
export async function verifyComplexBlockCommentsImport(folder: vscode.Uri) {
	const file = vscode.Uri.joinPath(folder, 'complex-comments-' + randomUUID() + '.bsl');
	await withWorkspaceImport({root: folder.fsPath}, async ({root, current, loader, store, importScripts, start, scan}) => {
		// Simulate the missing capability, not a changed minVersion or fake JS.
		assert.deepEqual(require(source().fsPath).requires, ['analyzeBslLayout', 'checkCancellation']);
		await verifyMissingCapability('analyzeBslLayout', [id]);
		await importScripts([id]);
		const installed = current.listRules().find(rule => rule.id === id)!;
		assert.equal(installed.defaultSeverity, 'warning');
		assert.deepEqual(current.getSettings(root)!.rules[id].options, defaults);
		const before = current.userRuleImportTarget(id)!.definitionRevision;
		assert.equal((await loader.importScript(source(), async prompt => prompt.ruleId === id)).status, 'updated');
		assert.ok(current.userRuleImportTarget(id)!.definitionRevision > before);
		assert.equal((await store.list()).length, 1);
		await start();
		await saveAndObserveBsl(current, file, '\uFEFF' + program, true);
		const rows = async () => (await scan([id])).items.filter(item => item.file === path.basename(file.fsPath));
		const first = await rows();
		assert.deepEqual(first.map(i => [i.ruleId, i.sourceKind, i.anchor, i.range]), [
			[id, 'bsl', 'block:1:2:missing-comment', {start: {line: 2, column: 3}, end: {line: 2, column: 5}}],
			[id, 'bsl', 'query:4:2:missing-comment', {start: {line: 5, column: 3}, end: {line: 5, column: 4}}],
		]);
		await current.updateRuleSettings(root, [{ ruleId: id, patch: { options: { checkBlocks: false } } }]);
		assert.deepEqual((await rows()).map(i => [i.anchor, i.message]), [[first[1].anchor, first[1].message]]);
		await saveAndObserveBsl(current, file, '\uFEFF' + program.replace('  Q =', '  // Источники для отчёта\n  Q ='));
		assert.deepEqual(await rows(), []);
	}, {afterSettings: () => fs.rm(file.fsPath, {force: true})});
}
