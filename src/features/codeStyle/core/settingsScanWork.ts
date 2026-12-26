import type { RuleDefinition } from '../contracts/rule';
import type { SourceInventoryBatches } from '../contracts/sourceProvider';
import type { SourceKind, TargetDescriptor } from '../contracts/targets';
import type { ReuseRoute, ReuseTarget } from './store/pairReuse';
import type { settingsObservation } from './settingsObservation';
import type { ProjectSettings } from './types';
import type { RuleRegistry } from './ruleCatalog/ruleRegistry';
import type { RuleEvidenceSetting } from './store/reuseEnvironment';

/** Effective settings other than enabled affect diagnostics. Unbound definitions cannot produce reusable results. */
export function settingsRuleEvidence(registry: RuleRegistry, settings?: ProjectSettings): Record<string, RuleEvidenceSetting> {
	return Object.fromEntries(Object.entries(settings?.rules ?? {}).map(([id, rule]) => {
		const binding = registry.bindingOf(id);
		return [id, { enabled: rule.enabled, reusable: !!binding && binding.kind !== 'unbound',
			semanticRevision: JSON.stringify([rule.area, rule.category, rule.severity, Object.entries(rule.options).sort(([a],[b]) => a.localeCompare(b))]) }];
	}));
}

interface PlanningStore {
	planSettingsRoutes(key: string, runId: string, routes: ReuseRoute[]): boolean[] | Promise<boolean[]>;
	selectMissingBatch(key: string, runId: string, targets: ReuseTarget[]): string[][] | Promise<string[][]>;
}
const stamp = (target: TargetDescriptor) => target.sourceVersion ?? target.metadata?.targetVersion;

/** Per-run masks belong to these descriptors only. Store owns all evidence for a hit. */
export class SettingsScanWork {
	private readonly covered = new Map<string, Set<string>>();
	private readonly mask = new WeakMap<TargetDescriptor, Set<string>>();
	private readonly accounted = new Map<string, string | undefined>();

	constructor(private readonly store: PlanningStore, private readonly key: string, private readonly runId: string,
		private readonly observation: ReturnType<typeof settingsObservation>,
		private readonly select: (target: TargetDescriptor) => readonly RuleDefinition[]) {}

	private routeKey(source: string, kind: SourceKind) { return JSON.stringify([source, kind]); }
	private coveredIds(source: string, kind: SourceKind) { return this.covered.get(this.routeKey(source, kind)); }
	async plan(sources: readonly string[], kinds: readonly SourceKind[], rules: readonly RuleDefinition[], whole: boolean) {
		const routes = sources.flatMap(sourceKey => kinds.flatMap(kind => rules.filter(r => r.sourceKinds.includes(kind))
			.map(rule => ({ sourceKey, kind, ruleId: rule.id, observable: whole && this.observation.route(sourceKey),
				unobservedRoots: this.observation.unobservedRoots }))));
		const confirmed = await this.store.planSettingsRoutes(this.key, this.runId, routes);
		if (confirmed.length !== routes.length) { throw new Error('Неполный план маршрутов Store.'); }
		routes.forEach(({sourceKey, kind, ruleId}, i) => {
			if (!confirmed[i]) { return; }
			const key = this.routeKey(sourceKey, kind);
			const ids = this.covered.get(key) ?? new Set<string>();
			this.covered.set(key, ids.add(ruleId));
		});
	}
	needs(source: string, kind: SourceKind, rule: string) { return !this.coveredIds(source, kind)?.has(rule); }
	rules(target: TargetDescriptor) {
		const mask = this.mask.get(target);
		return this.select(target).filter(rule => !mask || mask.has(rule.id));
	}
	wasAccounted(target: TargetDescriptor) {
		return this.accounted.has(target.targetKey) && this.accounted.get(target.targetKey) === stamp(target);
	}
	async missing(targets: readonly TargetDescriptor[]) {
		if (!targets.length) { return []; }
		const descriptors = targets.map(target => ({ target, ruleIds: this.select(target)
			.filter(r => this.needs(target.sourceKey, target.sourceKind, r.id)).map(r => r.id),
			observable: this.observation.target(target.uri), unobservedRoots: this.observation.unobservedRoots }));
		const masks = await this.store.selectMissingBatch(this.key, this.runId, descriptors);
		if (masks.length !== targets.length) { throw new Error('Неполная порция ID правил Store.'); }
		return targets.filter((target, i) => {
			const ids = masks[i];
			this.mask.set(target, new Set(ids));
			if (ids.length) { this.accounted.delete(target.targetKey); return true; }
			this.accounted.set(target.targetKey, stamp(target));
			return false;
		});
	}
	async *batches(iterator: SourceInventoryBatches): SourceInventoryBatches {
		let done = false;
		try {
			for (;;) {
				const step = await iterator.next();
				if (step.done) { done = true; return step.value; }
				// Preserve the producer's original page boundaries and the final, UNFILTERED inventory.
				yield await this.missing(step.value);
			}
		} finally {
			if (!done) { await iterator.return({ targets: [], errors: [], revision: '', complete: false }); }
		}
	}
}
