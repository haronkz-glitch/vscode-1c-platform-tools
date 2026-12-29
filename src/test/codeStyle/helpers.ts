import { TargetInputs } from '../../features/codeStyle/sources/freshness/inputs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createTestWorkspace, cleanupTestWorkspace } from '../fixtures/helpers/testWorkspace';
import { canonicalFileUri, projectKeyOf } from '../../features/codeStyle/core/identity';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { fileUri } from '../../features/codeStyle/sources/project/projectSource';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import { IssueStore, type CommitTicket } from '../../features/codeStyle/core/issueStore';
import type { ProjectRef } from '../../features/codeStyle/contracts/targets';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { Issue } from '../../features/codeStyle/contracts/diagnostics';
export const token = new vscode.CancellationTokenSource().token;
export const rule = (id = 'test-a', patch: Partial<RuleDefinition> = {}): RuleDefinition => ({
	apiVersion: 3, version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19', requires: [],
	documentation: 'Описание проверки', changes: 'Первый выпуск',
	id, title: 'Тестовые данные', description: 'Тестовые данные', area: 'bsl', category: 'style',
	defaultEnabled: true, defaultSeverity: 'warning', sourceKinds: ['bsl'], check: () => [], ...patch,
});
function unexpectedContextCall(): never {
	throw new Error('Неожиданный вызов метода контекста');
}
const unexpectedAsyncContextCall = async () => unexpectedContextCall();
export const unusedContextMethods = {
	bsl: {
		tokens: unexpectedAsyncContextCall, bodies: unexpectedAsyncContextCall, variables: unexpectedAsyncContextCall,
		statements: unexpectedAsyncContextCall, blocks: unexpectedAsyncContextCall, alignment: unexpectedAsyncContextCall,
		callSites: unexpectedAsyncContextCall, calls: unexpectedAsyncContextCall, exports: unexpectedAsyncContextCall,
		memberAccesses: unexpectedAsyncContextCall, flow: unexpectedAsyncContextCall,
		moduleInfo: unexpectedContextCall, readCommonModuleFlags: unexpectedAsyncContextCall, createBranchTracker: unexpectedContextCall,
	},
	sdbl: { packages: unexpectedAsyncContextCall, unwrapGroups: unexpectedContextCall },
	analyzeWords: unexpectedAsyncContextCall, readRelated: unexpectedAsyncContextCall,
	checkCancellation: unexpectedContextCall, analyzeForm: unexpectedContextCall,
	metadata: {
		list: unexpectedContextCall, roleRights: unexpectedContextCall,
		properties: unexpectedContextCall, storageStructure: unexpectedContextCall, relations: unexpectedContextCall,
		owner: unexpectedContextCall, members: unexpectedContextCall,
		resolveType: unexpectedContextCall, resolveMember: unexpectedContextCall,
		resolveMembers: unexpectedContextCall, supportsRoleRightsObjectKinds: true as const,
	},
};
export const effective = {
	enabled: true, configuredEnabled: true, area: 'bsl', category: 'style', severity: 'warning', options: {}, revision: 'r1',
} as const;
// Preserve the test failure and attempt every cleanup independently in its original order.
export async function finishCleanups(errors: unknown[], steps: readonly (() => unknown)[], failedTest?: Error): Promise<void> {
	for (const step of steps) {
		try { await step(); }
		catch (error) { errors.push(error); }
	}
	if (errors.length && failedTest) { errors.unshift(failedTest); }
	if (errors.length === 1) { throw errors[0]; }
	if (errors.length > 1) { throw new AggregateError(errors); }
}
export function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
}
export async function within<T>(promise: Promise<T>, timeoutMs = 1500): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error('Не достигнут контрольный барьер')), timeoutMs);
	});
	try { return await Promise.race([promise, timeout]); }
	finally { clearTimeout(timer); }
}
export function issuedTicket(store: IssueStore, data: Parameters<IssueStore['ticket']>[0]) {
	return withFacts(store.ticket(data), store);
}

export function withFacts<T extends CommitTicket>(ticket: T, store?: IssueStore) {
	const target = { ...ticket.target, sourceVersion: ticket.sourceVersion };
	const inputs = new TargetInputs(ticket.project, target, uri => ticket.dependencies.find(dep => canonicalFileUri(dep.uri) === uri)?.generation ?? store?.fileGeneration(uri) ?? 0);
	inputs.initialFacts();
	if (ticket.sourceVersion) { inputs.known(target.uri, ticket.sourceVersion); }
	for (const dep of ticket.dependencies) { inputs.known(dep.uri, dep.version); }
	return { ...ticket, target, inputProof: inputs.proof(ticket) };
}

export async function environment() {
	const root = await createTestWorkspace({ template: 'empty-project' });
	const dir = path.join(root, 'configuration');
	await fs.mkdir(dir);
	const project: ProjectRef = { key: projectKeyOf(root), root, candidate: true, excludedRoots: [], layout: {
			configuration: { dir, format: 'designer', name: 'Test', isExtension: false },
			others: [], extensions: [], testExtensions: [], processors: [], reports: [], testProcessors: [], externals: [], subProjects: [],
		} };
	const write = async (name: string, text = 'Тестовые данные') => {
		const file = path.join(dir, name);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, text);
		return file;
	};
	await write('Configuration.xml', '<configuration/>');
	const file = await write('CommonModules/Test/Ext/Module.bsl');
	const { targets: [target] } = await new BslSourceProvider().enumerate({ ...project }, { files: [fileUri(file)] }, token);
	const store = new IssueStore();
	store.setRuleRevisions(project.key, { 'test-a': 'r1', 'test-b': 'r1' });
	const issue = (id = 'one', ruleId = 'test-a'): Issue => ({ id, ruleId, area: 'bsl', category: 'style', severity: 'warning',
		projectKey: project.key, sourceKey: target.sourceKey, targetKey: target.targetKey, sourceKind: 'bsl', sourceVersion: '',
		message: id, location: { uri: target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } } } });
	const ticket = async (sequence = 1, ruleId = 'test-a') => issuedTicket(store, { runId: 'run-' + sequence, sequence,
		project, projectKey: project.key, ruleId, ruleDefinitionRevision: 1, area: 'bsl', category: 'style', severity: 'warning', target,
		settingsRevision: 'r1', sourceVersion: await persistedVersion(target.uri), cancellation: token });
	return { root, dir, project, target, store, issue, ticket, write,
		cleanup: async () => { store.dispose(); await cleanupTestWorkspace(root); } };
}
export type Environment = Awaited<ReturnType<typeof environment>>;

export const readClientFlags: NonNullable<import('../../features/codeStyle/contracts/sourceProvider').SourceProvider['readCommonModuleFlags']> =
	async (_project, _target, _name, uri, version) => {
		try { await version(uri); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return undefined; }
			throw error;
		}
		return { clientManagedApplication: true, clientOrdinaryApplication: false, server: false, externalConnection: false };
	};
