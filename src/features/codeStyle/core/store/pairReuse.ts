import type { SourceKind, TargetDescriptor } from '../../contracts/targets';
import { sameOrUnder } from '../../../../shared/projectLayout';
import { filePath } from '../../sources/project/sourcePaths';
import { canonicalFileUri } from '../identity';
import { pairKey, type Basis } from './contracts';
import type { Freshness } from './freshness';
import { Changes, type Results } from './results';
import type { Totals } from './scanLedger';

export type { RuleEvidenceSetting, ReuseInputChange } from './reuseEnvironment';
export interface ReuseRoute { sourceKey: string; kind: SourceKind; ruleId: string; observable: boolean; unobservedRoots?: readonly string[]; }
export interface ReuseTarget { target: TargetDescriptor; ruleIds: readonly string[]; observable: boolean; unobservedRoots?: readonly string[]; }
type Hold = { basis: Basis; sequence: number; epoch: number; skip: boolean };
type HeldRoute = { route: ReuseRoute; stamp: number; epoch: number; project: number };
type Plan = { key: string; pairs: Map<string, Hold>; routes: Map<string, HeldRoute> };

/** Holds references to accepted immutable inputs, never copies diagnostics or advances their original sequence. */
export class PairReuse {
	private readonly plans = new Map<string, Plan>();
	constructor(private readonly fresh: Freshness, private readonly results: Results,
		private readonly changed: (changes: Changes) => void) {}
	private plan(key: string, runId: string) {
		let plan = this.plans.get(runId);
		if (!plan) { this.plans.set(runId, plan = { key, pairs: new Map(), routes: new Map() }); }
		if (plan.key !== key) { throw new Error('Чужой проект плана настроек.'); }
		return plan;
	}
	private proof(id: string, target?: TargetDescriptor, unobservedRoots?: readonly string[]): Hold | undefined {
		for (const skip of [true, false]) {
			const basis = this.fresh.get(id, skip);
			if (!basis || !this.fresh.mayReuse(basis)) { continue; }
			const t = basis.ticket;
			if (unobservedRoots?.length && t.dependencies.some(dep => {
				const path = filePath(dep.uri);
				return !path || unobservedRoots.some(root => sameOrUnder(path, root));
			})) { continue; }
			if (!skip && !this.results.reused(id, basis)) { continue; }
			if (target) {
				const version = target.sourceVersion ?? target.metadata?.targetVersion;
				if (!version || version !== t.sourceVersion || canonicalFileUri(target.uri) !== basis.uris.target ||
					target.sourceKey !== t.target.sourceKey || target.sourceKind !== t.target.sourceKind) { continue; }
			}
			return { basis, sequence: basis.lastSequence, epoch: this.fresh.ruleGeneration(t.projectKey, t.ruleId), skip };
		}
	}
	private remember(plan: Plan, id: string, hold: Hold, changes: Changes) {
		plan.pairs.set(id, hold);
		if (hold.skip && hold.basis.hidden) { changes.include(hold.basis); }
		this.results.visibility(id, hold.basis, false, changes);
	}
	private current(id: string, h: Hold) {
		const b = this.fresh.get(id, h.skip);
		return b === h.basis && b.lastSequence === h.sequence && this.fresh.mayReuse(b) && !b.hidden &&
			h.epoch === this.fresh.ruleGeneration(b.ticket.projectKey, b.ticket.ruleId);
	}
	routes(key: string, runId: string, routes: readonly ReuseRoute[]) {
		const plan = this.plan(key, runId), changes = new Changes();
		const result = routes.map(route => {
			const { sourceKey, kind, ruleId } = route, setting = this.fresh.evidenceFor(key, ruleId);
			const uid = JSON.stringify([sourceKey, kind, ruleId]);
			plan.routes.delete(uid);
			if (!setting?.enabled || !setting.reusable || !route.observable || this.fresh.checkScope(key).error) { return false; }
			const p = this.results.coverage.proof(key, sourceKey, kind, ruleId);
			if (!p || !this.fresh.sources.snapshot(key).current(sourceKey, p.sourceGeneration) ||
				!this.fresh.definitionCurrent(ruleId, p.ruleDefinitionRevision)) { return false; }
			const hits = new Map<string, Hold>();
			for (const id of this.fresh.routePairs(key, sourceKey, kind, ruleId)) {
				const h = this.proof(id, undefined, route.unobservedRoots);
				if (!h) { return false; }
				hits.set(id, h);
			}
			if (hits.size !== p.targets) { return false; }
			for (const [id, hit] of hits) { this.remember(plan, id, hit, changes); }
			const epoch = this.fresh.ruleGeneration(key, ruleId);
			if (this.results.coverage.admit(key, sourceKey, kind, ruleId, epoch)) { changes.projects.add(key); changes.rules.add(ruleId); }
			plan.routes.set(uid, { route, stamp: this.results.coverage.stamp(key, sourceKey, kind, ruleId),
				epoch, project: this.fresh.projectGeneration(key) });
			return true;
		});
		this.changed(changes);
		return result;
	}
	batch(key: string, runId: string, descriptors: readonly ReuseTarget[]) {
		const plan = this.plan(key, runId), changes = new Changes();
		const result = descriptors.map(({ target, ruleIds, observable, unobservedRoots }) => ruleIds.filter(ruleId => {
			const id = pairKey(key, ruleId, target.targetKey);
			const h = observable && target.projectKey === key && this.proof(id, target, unobservedRoots);
			if (!h) { plan.pairs.delete(id); return true; }
			this.remember(plan, id, h, changes);
			return false;
		}));
		this.changed(changes);
		return result;
	}
	routesCurrent(key: string, runId: string) {
		const plan = this.plans.get(runId);
		return !plan || plan.key === key && [...plan.routes.values()].every(({ route, stamp, epoch, project }) =>
			this.results.coverage.proof(key, route.sourceKey, route.kind, route.ruleId) !== undefined &&
			this.results.coverage.stamp(key, route.sourceKey, route.kind, route.ruleId) === stamp &&
			this.fresh.ruleGeneration(key, route.ruleId) === epoch && this.fresh.projectGeneration(key) === project);
	}
	currentPlan(key:string,runId:string):boolean{
		const plan=this.plans.get(runId);
		if(!plan || plan.key!==key || !this.routesCurrent(key,runId)){return false;}
		for(const [id,hold] of plan.pairs){if(!this.current(id,hold)){return false;}}
		return true;
	}
	pairCurrent(runId: string | undefined, id: string): boolean {
		const h = runId && this.plans.get(runId)?.pairs.get(id);
		return !!h && this.current(id, h);
	}
	collect(key: string, runId: string, applicable: Set<string>, rejected: Map<string, Set<string>>, totals: Totals) {
		const plan = this.plans.get(runId);
		if (!plan) { return true; }
		let valid = this.routesCurrent(key, runId);
		const executed = new Set(totals.pairs.map(p => pairKey(key, p.ruleId, p.targetKey)));
		for (const [id, h] of plan.pairs) {
			const { target, ruleId } = h.basis.ticket;
			// Each source-kind reconciliation has its own set; totals may already contain this confirmation.
			if (target.sourceKind === 'bsl' || !h.skip) { applicable.add(id); }
			if (executed.has(id)) { continue; }
			const actual = this.current(id, h);
			const info = actual && !h.skip ? this.results.reused(id, h.basis) : undefined;
			const status = !actual ? 'stale' : h.skip ? 'skipped' : 'completed';
			totals.pairs.push({ targetKey: target.targetKey, sourceKey: target.sourceKey, ruleId, status,
				issues: info?.issues ?? 0, ...(info?.unchecked?.length && { unchecked: info.unchecked }) });
			if (!actual) {
				valid = false;
				const set = rejected.get(ruleId) ?? new Set();
				rejected.set(ruleId, set.add(h.basis.uris.target));
			} else if (!h.skip) { totals.checkedTargets.add(target.targetKey); totals.issues += info?.issues ?? 0; }
		}
		return valid;
	}
	forgetTarget(key: string, runId: string, targetKey: string) {
		const plan = this.plans.get(runId);
		if (plan?.key === key) { for (const [id, h] of plan.pairs) { if (h.basis.ticket.target.targetKey === targetKey) { plan.pairs.delete(id); } } }
	}
	has(runId: string) { return this.plans.has(runId); }
	release(runId: string) { this.plans.delete(runId); }
	dispose() { this.plans.clear(); }
}
