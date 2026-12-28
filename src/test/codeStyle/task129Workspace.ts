import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mock } from 'node:test';
import { streamDownload } from '../../shared/githubReleaseLoader';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { canonicalFileUri, keyOfPath, projectKeyOf } from '../../features/codeStyle/core/identity';
import { inventoryChange } from '../../features/codeStyle/sources/project/metadataFilePaths';
import { stopMdSparrowResidents } from '../../features/metadata/mdSparrowRunner';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { issueChannel } from './issue50Workspace';
import { verifiedJar115 } from './task115RegisterFixture';
import { git, initGit } from './task20Fixtures';
import { globalSettings, setTestFolders } from './workspaceFixture';
import { withWorkspaceImport, type ImportIssue } from './workspaceImportFixture';

const id = 'inventory-save-probe', ext = 'src/cfe/Overlay';
const descriptor = ext + '/Documents/Sale.xml', moduleFile = ext + '/Documents/Sale/Ext/ObjectModule.bsl';
export const designerConfig = (name: string, extension: boolean) =>
	'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.21"><Configuration uuid="00000000-0000-4000-8000-00000000000' +
	(extension ? '2' : '1') + '"><Properties><Name>' + name + '</Name>' +
	(extension ? '<ObjectBelonging>Adopted</ObjectBelonging><ConfigurationExtensionPurpose>Customization</ConfigurationExtensionPurpose>' : '') +
	'</Properties><ChildObjects><Document>Sale</Document></ChildObjects></Configuration></MetaDataObject>';
const bsl = (count: number) => Array.from({ length: 3 }, (_, i) => i < count ? '// BAD' : '// OK').join('\n') + '\n';

// Opt-in is a standalone line in the PR description; unrelated PRs and local runs never download the JAR.
export async function inventorySaveCiOptIn() {
	if (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
		process.env.GITHUB_JOB !== 'test' || process.env.GITHUB_REPOSITORY !== 'haronkz-glitch/vscode-1c-platform-tools' ||
		process.env.GITHUB_EVENT_NAME !== 'pull_request') { return false; }
	const file = process.env.GITHUB_EVENT_PATH;
	assert.ok(file, 'GitHub pull_request payload is unavailable.');
	const event = JSON.parse(await fs.readFile(file, 'utf8')) as { pull_request?: { body?: string | null } };
	return (event.pull_request?.body ?? '').split(/\r?\n/).some(line => line.trim() === '[test:code-style-jar]');
}

export function pinnedWorkspaceJar(jar?: string, hosted = false) {
	assert.ok(jar || hosted, 'Set MD_SPARROW_JAR for a local real-JAR run.');
	const jdk = process.env.JAVA_HOME_25_X64;
	if (hosted) { assert.ok(jdk, 'Missing GitHub-hosted Java 25: JAVA_HOME_25_X64'); }
	const java = process.env.MD_SPARROW_JAVA ?? (hosted ? path.join(jdk!, 'bin/java') : 'java');
	return { java, install: async (storage: string) => {
		if (!jar) {
			const version = await promisify(execFile)(java, ['-version']);
			assert.match(version.stderr + version.stdout, /version "25(?:[.+-]|")/);
			const asset = 'md-sparrow-0.8.0-rev.1-all.jar';
			jar = path.join(storage, asset);
			console.info('[code-style JAR] Hosted Linux: verifying pinned MD-Sparrow v0.8.0-rev.1 with Java 25.');
			await streamDownload('https://github.com/haronkz-glitch/md-sparrow/releases/download/v0.8.0-rev.1/' + asset,
				jar, { 'User-Agent': 'code-style-acceptance' });
		}
		await verifiedJar115(storage, jar);
	} };
}

export async function verifyInventorySave(jar?: string, hosted = false) {
	const { java, install } = pinnedWorkspaceJar(jar, hosted);
	const adopted = await fs.readFile(fixturePath('codeStyle/task129/Sale.xml'), 'utf8');
	const marker = '<xr:PropertyState><xr:Property>ManagerModule</xr:Property><xr:State>Extended</xr:State></xr:PropertyState>';
	assert.equal(adopted.split(marker).length, 2);
	const beforeXml = adopted.replace(marker, '');
	const files = {
		packagedef: 'TestPackage\n', 'src/cf/Configuration.xml': designerConfig('Base', false),
		'src/cf/Documents/Sale.xml': adopted.replace(/<InternalInfo>[\s\S]*?<\/InternalInfo>/, '')
			.replace('<ObjectBelonging>Adopted</ObjectBelonging>', '').replace('000000000004', '000000000003'),
		[ext + '/Configuration.xml']: designerConfig('Overlay', true), [descriptor]: beforeXml, [moduleFile]: bsl(0),
		'.vscode/settings.json': JSON.stringify({ '1c-platform-tools.components.path.java': java,
			'1c-platform-tools.components.autoload.java': false, '1c-platform-tools.components.autoload.metadataJar': false }),
	};
	const modes = globalSettings(['codeStyle.projectCheckModes']);
	await withWorkspaceImport({ files, moveFolder: setTestFolders }, async ({ root, pool, current, known, loader, start }) => {
		const projectKey = projectKeyOf(root), source = known.paths.sourceForFile(path.join(root, descriptor));
		assert.ok(source?.kind === 'extension' && source.format === 'designer');
		const change = inventoryChange(source, path.join(root, descriptor));
		assert.ok(change);
		assert.equal((await loader.importScript(vscode.Uri.file(fixturePath('codeStyle/task129/probe.cjs')))).status, 'added');
		known.watchers?.dispose(); // Deliver each physical save once to the production watcher endpoint.
		await start();
		assert.ok(pool.data && pool.dispatcher && pool.storeClient?.worker);
		// Seed all Git coverage before enabling automatic scans, so settings work cannot cancel the baseline.
		const initial = await current.scanProject(root);
		assert.equal(initial.status, 'completed', JSON.stringify({ errors: initial.errors, pairs: initial.pairs }));
		await vscode.workspace.getConfiguration('1c-platform-tools').update('codeStyle.scanOnSave', true, vscode.ConfigurationTarget.Global);
		const channel = await issueChannel(current, root);
		const file = vscode.Uri.file(path.join(root, moduleFile)), uri = canonicalFileUri(file.toString());
		const page = (limit = 50, cursor?: string) => channel.list({ detail: 'full', limit, filters: { ruleIds: [id] }, ...(cursor && { cursor }) });
		const published = async (lines: number[]) => {
			const response = await page();
			const data = response.data as unknown as { incomplete: boolean; result: {
				status: string; checkMode: string; total: number; items: ImportIssue[]; uncheckedTotal?: number; unchecked?: unknown[];
			} };
			assert.equal(response.success, true, JSON.stringify(response.data));
			const result = data.result;
			assert.deepEqual([result.status, result.checkMode, data.incomplete, result.total, result.uncheckedTotal ?? 0, result.unchecked ?? []],
				['ready', 'changes', false, lines.length, 0, []], JSON.stringify(data));
			const expected = lines.map(line => [id, keyOfPath(moduleFile), line, 4, line, 7]);
			assert.deepEqual(result.items.map(i => [i.ruleId, keyOfPath(i.file), i.range.start.line, i.range.start.column,
				i.range.end.line, i.range.end.column]).sort(), expected);
			// The exact projection used to populate the panel's leaves, without opening the panel for MCP.
			const leaves = await current.getIssueTreeIssues({ projectKey, uri, grouping: 'severity', groupKey: 'warning', ruleId: id });
			assert.deepEqual(leaves.map(i => [i.ruleId, canonicalFileUri(i.location.uri), i.location.range.start.line + 1,
				i.location.range.start.character + 1, i.location.range.end.line + 1, i.location.range.end.character + 1]).sort(),
				lines.map(line => [id, uri, line, 4, line, 7]));
			assert.equal(current['scheduler'].hasWork(projectKey), false);
		};
		const save = async (name: string, text: string) => {
			const saved = vscode.Uri.file(path.join(root, name));
			await fs.writeFile(saved.fsPath, text);
			await current['events']['changedFile'](saved, false, true);
		};
		try {
			await published([1, 2, 3]);
			assert.equal(current.getSettings(root)?.scanOnSave, true);
			known.watchers?.dispose();
			await save(moduleFile, bsl(2)); // BSL-only control, before any XML save.
			await published([1, 2]);
			assert.equal(await pool.storeClient.needsInventory(change), true, 'The BSL rule observes this descriptor.');
			const delivery = mock.method(pool.storeClient, 'invalidateDescriptor');
			try {
				await save(descriptor, adopted);
				const saved = delivery.mock.calls.filter(call => call.arguments[1].key === change.key);
				assert.deepEqual(saved.map(call => [call.arguments[1].current?.complete, call.arguments[2]]), [[true, 'file']],
					'The descriptor save must use its actual complete Data projection, not the no-reader or uncertain path.');
			} finally { delivery.mock.restore(); }
			await published([1, 2]); // XML-only: PropertyState does not change the Document list.
			const first = await page(1);
			assert.ok(first.success);
			const cursor = (first.data as unknown as { result: { nextCursor?: string } }).result.nextCursor;
			assert.ok(cursor);
			await save(moduleFile, bsl(1));
			await published([1]); // Before any other edit: the second result must no longer be current.
			const stale = await page(1, cursor);
			assert.equal(stale.success, false);
			assert.equal((stale.data as { error?: { code?: string } })?.error?.code, 'staleCursor');
		} finally { channel.dispose(); }
	}, {
		prepare: async (root, storage) => {
			await install(storage);
			await initGit(root); await git(root, 'add', '.'); await git(root, 'commit', '-m', 'Fixture baseline');
			await fs.writeFile(path.join(root, moduleFile), bsl(3));
			await fs.appendFile(path.join(root, descriptor), '\n');
			await modes.write('codeStyle.projectCheckModes', { [projectKeyOf(root)]: 'changes' });
		}, afterService: stopMdSparrowResidents, afterSettings: modes.restore,
	});
}
