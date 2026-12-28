import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { listCandidates, refreshProjects } from '../../shared/workspaceProjects';
import * as contracts from '../../features/codeStyle/contracts/rule';
import * as versions from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import { projectKeyOf } from '../../features/codeStyle/core/identity';
import { members, projectRulesKey } from '../../features/codeStyle/core/ruleSettingsLayers';
import { builtinRules } from '../../features/codeStyle/rules/registerRules';
import { CodeStyleService } from '../../features/codeStyle/service';
import { WorkerPool } from '../../features/codeStyle/workers/workerPool';
import { UserRuleStorage } from '../../features/codeStyle/userRules/userRuleStorage';
import { UserRuleLoader } from '../../features/codeStyle/userRules/userRuleLoader';
import { createMockExtensionContext } from '../fixtures/mocks/vscodeMocks';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { createTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { finishCleanups } from './helpers';
import { globalSettings } from './workspaceFixture';
import { loadRuleValidator } from './userRuleImportFixture';

export type MoveFolder = (index: number, remove: number, ...folders: {uri: vscode.Uri}[]) => Promise<void>;
type Project = { root: string } | { files: Record<string, string>; moveFolder: MoveFolder };
type Cleanup = () => unknown;
type Hooks = {
	workerEntry?: string;
	prepare?: (root: string, storage: string) => void | Cleanup | Promise<void | Cleanup>;
	afterService?: Cleanup;
	afterSettings?: Cleanup;
};
export interface ImportIssue {
	ruleId: string; file: string; sourceKind: string; anchor: string; message: string;
	range: {start: {line: number; column: number}; end: {line: number; column: number}};
}
type IssuePage = {status: string; items: ImportIssue[]; rules: Record<string, {severity: string}>; hasMore: boolean};
export const userScript = (id: string) => vscode.Uri.file(fixturePath('../../../user-rules', id + '.js'));

export async function verifyMissingCapability(method: contracts.RuleContextMethod, ids: readonly string[]) {
	const old = await loadRuleValidator({...contracts, RULE_CONTEXT_METHODS: contracts.RULE_CONTEXT_METHODS.filter(name => name !== method)}, versions);
	for (const id of ids) {
		assert.throws(() => old.validateRule(require(userScript(id).fsPath)), new RegExp('requires.*' + method, 'u'));
	}
}

/** Each invocation owns its storage, pool and service; the existing workspace root is never removed. */
export async function withWorkspaceImport(project: Project, body: (session: ImportSession) => Promise<void>, hooks: Hooks = {}) {
	const errors: unknown[] = [], owned = 'files' in project;
	let root: string | undefined, storage: string | undefined;
	let pool: WorkerPool | undefined, service: CodeStyleService | undefined, loader: UserRuleLoader | undefined;
	let settings: ReturnType<typeof globalSettings> | undefined, restoreRuntime: void | Cleanup = undefined;
	try {
		const projectRoot = root = owned ? await createTestWorkspace({template: 'empty-project'}) : project.root;
		for (const [relative, contents] of Object.entries(owned ? project.files : {})) {
			const file = path.join(root, relative);
			await fs.mkdir(path.dirname(file), {recursive: true});
			await fs.writeFile(file, contents);
		}
		storage = await createTestWorkspace({template: 'empty-project'});
		const globalStorageUri = vscode.Uri.file(storage);
		const ctx = {...createMockExtensionContext(root, fixturePath('../../..')), globalStorageUri, globalStoragePath: storage};
		const key = projectKeyOf(root), auto = 'codeStyle.scanOnSave';
		settings = globalSettings([projectRulesKey, auto]);
		restoreRuntime = await hooks.prepare?.(root, storage);
		const workers = pool = new WorkerPool(hooks.workerEntry ?? fixturePath('../../../out/codeStyle/worker.js'), 1, undefined, fixturePath('../../../out/codeStyle/dispatcher.js'));
		await settings.write(auto, false);
		const projects = vscode.workspace.getConfiguration('1c-platform-tools').inspect<Record<string, unknown>>(projectRulesKey)?.globalValue;
		await settings.write(projectRulesKey, {...members(projects ?? {}), [key]: Object.fromEntries(builtinRules.map(r => [r.id, {enabled: false}]))});
		if (owned) {
			await project.moveFolder(vscode.workspace.workspaceFolders!.length, 0, {uri: vscode.Uri.file(root)});
			await refreshProjects();
		} else { await listCandidates(); }
		const current = service = new CodeStyleService(ctx, pool, false);
		await current['events']['projects'].ready;
		const known = current['events'].knownProject(key)!;
		const store = new UserRuleStorage(globalStorageUri), importer = loader = new UserRuleLoader(store, current);
		assert.deepEqual(await importer.restore(), {loaded: 0, errors: []});
		const importScripts = async (ids: string[]) => {
			for (const id of ids) {
				assert.equal(current.userRuleImportTarget(id), undefined);
				assert.equal((await importer.importScript(userScript(id))).status, 'added');
				// Registration enables native watchers. These fixtures deliver file events explicitly.
				known.watchers?.dispose();
			}
			assert.deepEqual(current.listRules().filter(r => ids.includes(r.id)).map(r => r.origin), ids.map(() => 'user'));
		};
		const start = async () => {
			await workers.start(); await workers.storeClient!.ready();
			assert.ok(workers.storeClient!.worker && workers.dispatcher && workers['slots'][0].instance!.worker.threadId > 0);
		};
		await body({root, ctx, current, pool: workers, known, store, loader: importer, importScripts, start,
			scan: ids => scanImportedRules(current, projectRoot, ids)});
	} catch (error) { errors.push(error); }
	finally {
		await finishCleanups(errors, [
			() => loader?.dispose(), () => service ? service.dispose() : pool?.dispose(), () => hooks.afterService?.(),
			async () => {
				if (owned && root) {
					const position = vscode.workspace.workspaceFolders?.findIndex(folder => projectKeyOf(folder.uri.fsPath) === projectKeyOf(root!)) ?? -1;
					if (position >= 0) { await project.moveFolder(position, 1); await refreshProjects(); }
				}
			},
			() => restoreRuntime?.(), () => settings?.restore(), () => hooks.afterSettings?.(),
			() => storage ? fs.rm(storage, {recursive: true, force: true}) : undefined,
			() => owned && root ? fs.rm(root, {recursive: true, force: true, maxRetries: 3}) : undefined,
		]);
	}
}

type Context = ReturnType<typeof createMockExtensionContext>;
type Known = NonNullable<ReturnType<CodeStyleService['events']['knownProject']>>;
interface ImportSession {
	root: string; ctx: Context; current: CodeStyleService; pool: WorkerPool; known: Known;
	store: UserRuleStorage; loader: UserRuleLoader; importScripts: (ids: string[]) => Promise<void>;
	start: () => Promise<void>; scan: (ids: string[]) => Promise<IssuePage>;
}
async function scanImportedRules(current: CodeStyleService, root: string, ids: string[]): Promise<IssuePage> {
	const result = await current.scanProject(root);
	assert.equal(result.status, 'completed', JSON.stringify({errors: result.errors, incomplete: result.pairs.filter(p => p.status !== 'completed')}));
	const page = await current.dispatch('listIssues', {action: 'listIssues', detail: 'full', filters: {ruleIds: ids}}, root, 'codeStyle_getIssues');
	assert.equal(page.success, true, JSON.stringify(page.error));
	const data = page.data as unknown as IssuePage;
	assert.equal(data.status, 'ready'); assert.equal(data.hasMore, false);
	return data;
}
