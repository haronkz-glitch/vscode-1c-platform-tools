import * as assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { BroadcastChannel } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { canonicalFileUri, keyOfPath, projectKeyOf } from '../../features/codeStyle/core/identity';
import { IssuesTreeProvider } from '../../features/codeStyle/presentation/issuesTreeProvider';
import type { IssuesTreeNode } from '../../features/codeStyle/presentation/issuesTreeModel';
import type { CodeStyleService } from '../../features/codeStyle/service';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { issueChannel } from './issue50Workspace';
import { designerConfig, pinnedWorkspaceJar } from './task129Workspace';
import { git, initGit } from './task20Fixtures';
import { globalSettings, setTestFolders } from './workspaceFixture';
import { withWorkspaceImport, type ImportIssue } from './workspaceImportFixture';

const id = 'read-attributes-by-reference', meta = 'db-object-anyref-type';
const prefix = 'src/cf/ExchangePlans/Sync', owner = prefix + '.xml', moduleFile = prefix + '/Ext/ObjectModule.bsl';
const side = prefix + '/Ext/Content.xml', ext = 'src/cfe/Overlay', neighbor = ext + '/Documents/Sale/Ext/ObjectModule.bsl';
const read = (name: string) => fs.readFile(fixturePath('codeStyle/task129', name), 'utf8');

type Evidence = { reads: number; receipts: [targetKey: string, generation: number, version: string, status: string][] };
async function snapshot(tap: BroadcastChannel): Promise<Evidence> {
	const response = once(tap, 'message', { signal: AbortSignal.timeout(10_000) });
	tap.postMessage('snapshot');
	return ((await response)[0] as { data: Evidence }).data;
}

/** Open the same tree provider as the panel, after the scan; follow its async Store-backed child notifications. */
async function panelLeaves(service: CodeStyleService, extension: vscode.Uri) {
	const tree = new IssuesTreeProvider(service, extension, 'severity'), events = new EventEmitter();
	const sub = tree.onDidChangeTreeData(() => events.emit('changed'));
	const walk = (node: IssuesTreeNode): Extract<IssuesTreeNode, { kind: 'issue' }>[] => {
		if (node.kind === 'issue') { return [node]; }
		if (node.kind === 'group' && node.key !== 'error' || node.kind === 'rule' && node.ruleId !== id) { return []; }
		return tree.getChildren(node).flatMap(walk);
	};
	const signal = AbortSignal.timeout(10_000);
	try {
		for (;;) {
			const leaves = tree.getChildren().flatMap(walk);
			if (leaves.length) { return leaves.map(leaf => leaf.issue); }
			await once(events, 'changed', { signal });
		}
	} finally { sub.dispose(); tree.dispose(); }
}

/** Observe the genuine Git/filesystem watcher's completion; do not invoke its endpoint or bypass the scheduler. */
async function watchSidecar(events: { changedFile(uri: vscode.Uri, ...args: boolean[]): Promise<void>; deleted(uri: vscode.Uri): Promise<void> },
	file: vscode.Uri, deletion: boolean, contents: string) {
	const event = deletion ? 'deleted' : 'changedFile', done = new EventEmitter(), abort = new AbortController();
	const original = events[event].bind(events);
	const probe = mock.method(events, event, async (uri: vscode.Uri, ...args: boolean[]) => {
		try { await original(uri, ...args); }
		finally { if (uri.fsPath === file.fsPath) { done.emit('processed'); } }
	});
	try {
		const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]);
		await Promise.all([once(done, 'processed', { signal }), deletion ? fs.unlink(file.fsPath) : fs.writeFile(file.fsPath, contents)]);
	} finally { abort.abort(); probe.mock.restore(); }
}

export async function verifySidecarWorkspace(jar?: string, hosted = false) {
	const { java, install } = pinnedWorkspaceJar(jar, hosted);
	const [xml, contents, sale] = await Promise.all([read('Sync.xml'), read('Content.xml'), read('Sale.xml')]);
	const files = {
		packagedef: 'TestPackage\n', 'src/cf/Configuration.xml': designerConfig('Base', false)
			.replace('</ChildObjects>', '<ExchangePlan>Sync</ExchangePlan></ChildObjects>'),
		'src/cf/Documents/Sale.xml': sale.replace(/<InternalInfo>[\s\S]*?<\/InternalInfo>/, '')
			.replace('<ObjectBelonging>Adopted</ObjectBelonging>', '').replace('000000000004', '000000000003'),
		[ext + '/Configuration.xml']: designerConfig('Overlay', true), [ext + '/Documents/Sale.xml']: sale,
		[owner]: xml, [side]: contents, [moduleFile]: '// baseline\n', [neighbor]: '// baseline\n',
		'.vscode/settings.json': JSON.stringify({ '1c-platform-tools.components.path.java': java,
			'1c-platform-tools.components.autoload.java': false, '1c-platform-tools.components.autoload.metadataJar': false }),
	};
	const modes = globalSettings(['codeStyle.projectCheckModes']);
	await withWorkspaceImport({ files, moveFolder: setTestFolders }, async ({ root, ctx, pool, current, known, importScripts, start }) => {
		const projectKey = projectKeyOf(root), file = (relative: string) => vscode.Uri.file(path.join(root, relative));
		const uri = (relative: string) => canonicalFileUri(file(relative).toString());
		const ownerUri = uri(owner), moduleUri = uri(moduleFile), sideUri = uri(side);
		const hash = async () => createHash('sha256').update(await fs.readFile(file(owner).fsPath)).digest('hex');
		const original = await hash();
		await importScripts([id]);
		assert.equal((await current.dispatch('setRules', { action: 'setRules', changes: [{ ruleIds: [meta], enabled: true }] }, root)).success, true);
		known.watchers?.dispose();
		await start();
		const store = pool.storeClient!, data = pool.data!;
		assert.ok(store.worker && data && pool.dispatcher);
		const initial = await current.scanProject(root);
		assert.equal(initial.status, 'completed', JSON.stringify({ errors: initial.errors, pairs: initial.pairs }));
		assert.deepEqual((await store.getPairStates({ projectKey, ruleId: meta, uri: ownerUri })).map(p => p.status), ['completed']);
		await vscode.workspace.getConfiguration('1c-platform-tools').update('codeStyle.scanOnSave', true, vscode.ConfigurationTarget.Global);
		known.watchers?.dispose();
		assert.ok(known.gitMarkers, 'The changes-mode filesystem watcher must be live.');
		const channel = await issueChannel(current, root), tap = new BroadcastChannel('code-style-A1-' + process.pid);
		const submitted = mock.method(pool, 'submit'), facts = mock.method(data, 'send');
		const published = async () => {
			const response = await channel.list({ detail: 'full', filters: { ruleIds: [id] } });
			assert.equal(response.success, true, JSON.stringify(response.data));
			const page = response.data as unknown as { incomplete: boolean; result: { status: string; total: number;
				checkMode: string; items: ImportIssue[]; uncheckedTotal?: number } };
			assert.deepEqual([page.incomplete, page.result.status, page.result.checkMode, page.result.total, page.result.uncheckedTotal ?? 0],
				[false, 'ready', 'changes', 1, 0], JSON.stringify(page));
			const expected = [1, 19, 1, 22]; // «Значение = Ссылка.Код;»: exactly Код, 1-based, end exclusive.
			assert.deepEqual(page.result.items.map(i => [i.ruleId, keyOfPath(i.file), i.range.start.line, i.range.start.column,
				i.range.end.line, i.range.end.column]), [[id, keyOfPath(moduleFile), ...expected]]);
			const leaves = await panelLeaves(current, ctx.extensionUri);
			assert.deepEqual(leaves.map(i => [i.ruleId, canonicalFileUri(i.location.uri), i.location.range.start.line + 1,
				i.location.range.start.character + 1, i.location.range.end.line + 1, i.location.range.end.character + 1]),
			[[id, moduleUri, ...expected]]);
			assert.equal(current['scheduler'].hasWork(projectKey), false);
		};
		try {
			await published();
			assert.equal(store.facts['metadataInventories'].size, 0, 'Transient Host scan inventory must have finished.');
			const initialProof = await snapshot(tap);
			const [pair] = await store.getPairStates({ projectKey, ruleId: id, uri: moduleUri });
			assert.ok(pair && initialProof.reads > 0, 'Cold MD-Sparrow cf-md-object-get must have read the actual owner.');
			const first = initialProof.receipts.filter(([key]) => key === pair.targetKey).at(-1);
			assert.ok(first && first[2] && first[1] === store.fileGeneration(ownerUri) && first[3] === 'completed',
				'Data really sent an owner dependency for the accepted BSL pair');
			let previously = initialProof.receipts.length;
			const neighborUri = uri(neighbor), otherOwner = uri(ext + '/Documents/Sale.xml');
			const untouched = [store.fileGeneration(neighborUri), store.fileGeneration(otherOwner)];
			for (const deletion of [false, true]) {
				const before = [store.fileGeneration(ownerUri), store.fileGeneration(sideUri)];
				const firstCall = submitted.mock.callCount(), firstFact = facts.mock.callCount();
				await watchSidecar(current['events'] as unknown as Parameters<typeof watchSidecar>[0],
					file(side), deletion, contents.replace('Deny', 'Allow'));
				assert.equal(await hash(), original);
				// Fail on rev24 immediately rather than waiting for a perpetually stale autoscan.
				assert.deepEqual([store.fileGeneration(ownerUri), store.fileGeneration(sideUri)], before.map(n => n + 1));
				const batch = facts.mock.calls.slice(firstFact).map(c => c.arguments[0]).filter(m => m.type === 'generations');
				assert.deepEqual(batch.map(m => m.files.map(f => [f.uri, f.fileGeneration, f.targetGeneration]).sort()),
					[[[ownerUri, before[0] + 1, before[0] + 1], [sideUri, before[1] + 1, before[1] + 1]].sort()]);
				await published();
				const proof = await snapshot(tap);
				assert.deepEqual(proof.receipts.slice(previously).filter(([key]) => key === pair.targetKey),
					[[pair.targetKey, before[0] + 1, first[2], 'completed']]);
				assert.equal(proof.reads, initialProof.reads, 'Same owner DTO came from the warm cache, with a fresh logical receipt.');
				previously = proof.receipts.length;
				const bsl = submitted.mock.calls.slice(firstCall).filter(c => c.arguments[0].rules.some(rule => rule.id === id));
				assert.ok(bsl.some(c => canonicalFileUri(c.arguments[0].targetUri) === moduleUri), 'Retained BSL owner input was rechecked');
				if (!deletion) { // The save keeps the Git selection stable; deleting a tracked file may change it.
					assert.deepEqual(bsl.map(c => canonicalFileUri(c.arguments[0].targetUri)), [moduleUri]);
				}
				assert.deepEqual([store.fileGeneration(neighborUri), store.fileGeneration(otherOwner)], untouched);
			}
		} finally { facts.mock.restore(); submitted.mock.restore(); tap.close(); channel.dispose(); }
	}, { workerEntry: fixturePath('codeStyle/task129/receipt.cjs'), prepare: async (root, storage) => {
		await install(storage); await initGit(root); await git(root, 'add', '.'); await git(root, 'commit', '-m', 'Fixture baseline');
		await fs.writeFile(path.join(root, moduleFile), 'Значение = Ссылка.Код;\n');
		await fs.writeFile(path.join(root, neighbor), 'Значение = 1;\n');
		await fs.appendFile(path.join(root, side), '\n'); // Already selected before the physical save.
		await modes.write('codeStyle.projectCheckModes', { [projectKeyOf(root)]: 'changes' });
	}, afterService: stopMdSparrowResidents, afterSettings: modes.restore });
}
