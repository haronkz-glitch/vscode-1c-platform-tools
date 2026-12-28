import { isDeepStrictEqual } from 'node:util';
import { canonicalFileUri } from '../core/identity';
import { IssueStore } from '../core/issueStore';
import type { PackedScan } from '../core/store/scanHistory';
import type { ScanLedger } from '../core/store/scanLedger';
import type { ScanResult } from '../core/types';
import type { OpenRun, Register } from './storeProtocol';

function check(ok: unknown): asserts ok { if (!ok) { throw new Error('Не подтверждены входы контекста Store.'); } }
function validProject({ project, projectKey }: OpenRun) {
	const layout = project?.layout;
	const strings = (values: unknown): boolean => Array.isArray(values) && values.every(x => typeof x === 'string');
	const root = (r: NonNullable<typeof layout.configuration>) => r && typeof r.dir === 'string' && typeof r.name === 'string' &&
		(r.format === 'designer' || r.format === 'edt') && typeof r.isExtension === 'boolean' && (r.version === undefined || typeof r.version === 'string');
	const external = (r: typeof layout.processors[number]) => r && typeof r.dir === 'string' && typeof r.name === 'string' &&
		(r.format === 'designer' || r.format === 'edt') && (r.kind === 'report' || r.kind === 'processor') && typeof r.file === 'string';
	return project?.key === projectKey && typeof project.root === 'string' && !!project.root && typeof project.candidate === 'boolean' &&
		strings(project.excludedRoots) && layout && (!layout.configuration || root(layout.configuration)) &&
		[layout.extensions, layout.others, layout.testExtensions].every(a => Array.isArray(a) && a.every(root)) &&
		[layout.processors, layout.reports, layout.testProcessors].every(a => Array.isArray(a) && a.every(external)) &&
		strings(layout.subProjects) && strings(layout.externals);
}

/** Sparse signed bitmap, exact even for reordered positive/negative admissions. Dies with its run. */
class Completed {
	private readonly words = new Map<number, number>();
	has(id: number) { return !!((this.words.get(Math.floor(id / 32)) ?? 0) & (1 << (id & 31))); }
	add(id: number) {
		const word = Math.floor(id / 32);
		this.words.set(word, (this.words.get(word) ?? 0) | (1 << (id & 31)));
	}
}
export type ScanPatch = Pick<ScanResult, 'status' | 'complete' | 'inventoryCurrent' | 'inventoryTargetCount'> &
	{ requested?: ScanResult['requested'] };
export class StoreRun {
	readonly completed = new Completed();
	readonly ledger: ScanLedger = new Map();
	final?: { id: number; scan: PackedScan; revision: number };
	constructor(readonly identity: OpenRun, store: IssueStore) {
		const { runId, sequence, projectKey, projectGeneration, checkScopeRevision, sourceScopeRevision } = identity;
		check(validProject(identity) && typeof runId === 'string' && !!runId && Number.isSafeInteger(sequence) &&
			store.projectGeneration(projectKey) === projectGeneration && store.checkScope(projectKey).revision === checkScopeRevision &&
			store.sourceScope.snapshot(projectKey).revision === sourceScopeRevision);
		this.identity = { ...identity, project: IssueStore.projectSnapshot(identity.project) };
	}
	same(open: OpenRun) { return isDeepStrictEqual(this.identity, open); }
	validate(plan: Register) {
		const { task, flags, tickets, local } = plan, { runId, projectKey, sequence, projectGeneration } = this.identity;
		check(!this.final && task.runId === runId && task.target.projectKey === projectKey && !('project' in task) &&
			(task.targetUri ? canonicalFileUri(task.targetUri) === plan.inputs.targetUri && canonicalFileUri(task.target.uri) === plan.inputs.targetUri :
				!plan.inputs.ready && !task.rules.length && !plan.inputs.targetUri) && !!task.target.targetKey && !!task.target.sourceKey && flags instanceof SharedArrayBuffer &&
			tickets.length && new Set(tickets.map(t => t.ruleId)).size === tickets.length);
		const count = new Int32Array(flags).length;
		const executing = new Map(task.rules.map(r => [r.id, r])), resolved = new Set(local.map(p => p.ruleId)), indices = new Set<number>();
		check(executing.size === task.rules.length && resolved.size === local.length && !local.some(p => 'packedIssues' in p || 'target' in p));
		for (const t of tickets) {
			const rule = executing.get(t.ruleId);
			check(!rule || t.ruleDefinitionRevision === rule.definitionRevision && t.settingsRevision === rule.settings.revision &&
				t.area === rule.settings.area && t.category === rule.settings.category && t.severity === rule.settings.severity &&
				(!t.sourceVersion || t.sourceVersion === task.sourceVersion));
			check(t.projectKey === projectKey && t.runId === runId && t.sequence === sequence && t.projectGeneration === projectGeneration &&
				!('project' in t) && !('target' in t) && Number.isSafeInteger(t.index) && t.index >= 0 && t.index < count - 1 &&
				(!t.index || !indices.has(t.index)) && (!executing.has(t.ruleId) || t.index > 0 && !resolved.has(t.ruleId)));
			if (t.index) { indices.add(t.index); }
		}
		check([...executing.keys(), ...resolved].every(id => tickets.some(t => t.ruleId === id)));
	}
}
