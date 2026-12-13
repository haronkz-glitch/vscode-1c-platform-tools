import type { CodeStyleError, SourceKind } from '../contracts/targets';
import type { RuleDefinition } from '../contracts/rule';

interface FileGap {
	readonly changedAt: number;
	readonly sequence?: number;
	readonly error: CodeStyleError;
}

interface CoverageUnit {
	readonly sourceKey: string;
	readonly kind: SourceKind;
	readonly ruleId: string;
	readonly files: Map<string, FileGap>;
	full?: CoverageProof;
	blockedAt: number;
	inventoryError?: { readonly sequence: number; readonly error: CodeStyleError };
}

interface ProjectCoverage {
	revision: number;
	readonly units: Map<string, CoverageUnit>;
	resolution?: { readonly sequence: number; readonly error?: CodeStyleError };
}

export interface CoverageRoute {
	readonly projectKey: string;
	readonly projectGeneration: number;
	readonly inventoryGeneration: number;
	readonly sourceGeneration: number;
	readonly sourceKey: string;
	readonly kind: SourceKind;
	readonly ruleId: string;
	readonly ruleEpoch: number;
	readonly ruleDefinitionRevision: number;
	readonly ruleRevision: string;
	readonly sequence: number;
	readonly observedAt: number;
}

type CoverageProof = Pick<CoverageRoute, 'sourceGeneration' | 'ruleEpoch' | 'ruleDefinitionRevision' | 'sequence'>;

const unitKey = (sourceKey: string, kind: SourceKind, ruleId: string): string => JSON.stringify([sourceKey, kind, ruleId]);

/** Full inventory evidence survives scan history eviction. Only unresolved file changes are retained. */
export class ResultCoverage {
	private readonly projects = new Map<string, ProjectCoverage>();

	private project(key: string): ProjectCoverage {
		let value = this.projects.get(key);
		if (!value) { value = { revision: 0, units: new Map() }; this.projects.set(key, value); }
		return value;
	}
	private unit(key: string, sourceKey: string, kind: SourceKind, ruleId: string): CoverageUnit {
		const { units } = this.project(key);
		const id = unitKey(sourceKey, kind, ruleId);
		let unit = units.get(id);
		if (!unit) {
			unit = { sourceKey, kind, ruleId, blockedAt: 0, files: new Map() };
			units.set(id, unit);
		}
		return unit;
	}
	revision(key: string): number { return this.projects.get(key)?.revision ?? 0; }
	touch(key: string): number { return ++this.project(key).revision; }
	resolutionError(key: string): CodeStyleError | undefined { return this.projects.get(key)?.resolution?.error; }
	confirmResolution(key: string, sequence: number, error?: CodeStyleError): void {
		const project = this.project(key);
		if ((project.resolution?.sequence ?? 0) > sequence) { return; }
		if (project.resolution?.error?.code !== error?.code || project.resolution?.error?.message !== error?.message) { this.touch(key); }
		project.resolution = { sequence, error };
	}
	removeProject(key: string): void {
		const project = this.projects.get(key);
		if (!project) { return; }
		project.units.clear();
		project.resolution = undefined;
	}

	removeUnits(key: string, test: (unit: CoverageUnit) => boolean): void {
		const units = this.projects.get(key)?.units;
		if (!units) { return; }
		for (const [id, unit] of units) {
			if (test(unit)) { units.delete(id); }
		}
	}
	removeRule(ruleId: string): void {
		for (const key of this.projects.keys()) { this.removeUnits(key, unit => unit.ruleId === ruleId); }
	}
	blockSources(key: string, sourceKeys: readonly string[], kinds?: readonly SourceKind[], error?: CodeStyleError,
		rules?: readonly RuleDefinition[]): void {
		if (error && rules) {
			for (const sourceKey of sourceKeys) {
				for (const rule of rules) {
					for (const kind of rule.sourceKinds) {
						if (!kinds || kinds.includes(kind)) { this.unit(key, sourceKey, kind, rule.id); }
					}
				}
			}
		}
		this.blockUnits(key, unit => sourceKeys.includes(unit.sourceKey) && (!kinds || kinds.includes(unit.kind)), error);
	}
	blockUnits(key: string, affected: (unit: CoverageUnit) => boolean, error?: CodeStyleError): void {
		const project = this.projects.get(key);
		if (!project) { return; }
		let blockedAt: number | undefined;
		for (const unit of project.units.values()) {
			if (affected(unit)) {
				unit.blockedAt = blockedAt ??= this.touch(key);
				unit.full = undefined;
				if (error) { unit.inventoryError = { sequence: 0, error: { ...error, sourceKey: unit.sourceKey, sourceKind: unit.kind } }; }
			}
		}
	}
	forgetFiles(key: string, sourceKey: string, kind: SourceKind, uri: string): void {
		for (const unit of this.project(key).units.values()) {
			if (unit.sourceKey === sourceKey && unit.kind === kind) {
				unit.files.delete(uri);
			}
		}
		this.touch(key);
	}
	blockFile(key: string, sourceKey: string, kind: SourceKind, ruleId: string, uri: string, error: CodeStyleError,
		preserveError = false): void {
		const unit = this.unit(key, sourceKey, kind, ruleId);
		const previous = unit.files.get(uri);
		if (previous && preserveError) { return; }
		unit.files.set(uri, { changedAt: this.touch(key), error });
	}
	pairSequence(key: string, sourceKey: string, kind: SourceKind, ruleId: string, uri: string): number {
		const unit = this.projects.get(key)?.units.get(unitKey(sourceKey, kind, ruleId));
		return Math.max(unit?.full?.sequence ?? 0, unit?.files.get(uri)?.sequence ?? 0);
	}
	applyPair(key: string, sourceKey: string, kind: SourceKind, ruleId: string, uri: string, sequence: number,
		changed: boolean, error?: CodeStyleError): void {
		const unit = this.unit(key, sourceKey, kind, ruleId);
		if (error) {
			const changedAt = this.touch(key);
			unit.files.set(uri, { changedAt, sequence, error });
		} else if (unit.files.delete(uri) || changed) { this.touch(key); }
	}
	applyInventory(route: CoverageRoute, confirmed: boolean, targets: ReadonlySet<string>,
		error?: CodeStyleError, file?: string): boolean {
		const { projectKey, sourceKey, kind, ruleId, sequence, observedAt } = route;
		const unit = this.unit(projectKey, sourceKey, kind, ruleId);
		if (unit.blockedAt > observedAt || (unit.full?.sequence ?? 0) > sequence) { return false; }
		if (file) {
			const gap = unit.files.get(file);
			if ((gap?.changedAt ?? 0) > observedAt || (gap?.sequence ?? 0) > sequence) { return false; }
			if (error) { unit.files.set(file, { changedAt: this.touch(projectKey), sequence, error }); }
			else if (unit.files.delete(file)) { this.touch(projectKey); }
			return true;
		}
		if ((unit.inventoryError?.sequence ?? 0) > sequence) { return false; }
		if (error) {
			unit.inventoryError = { sequence, error };
			this.touch(projectKey);
			return true;
		}
		if (!confirmed) { return false; }
		const { sourceGeneration, ruleEpoch, ruleDefinitionRevision } = route;
		let changed = unit.full === undefined || unit.full.sourceGeneration !== sourceGeneration ||
			unit.full.ruleEpoch !== ruleEpoch || unit.full.ruleDefinitionRevision !== ruleDefinitionRevision || unit.inventoryError !== undefined;
		unit.full = { sourceGeneration, ruleEpoch, ruleDefinitionRevision, sequence };
		unit.inventoryError = undefined;
		for (const [uri, gap] of unit.files) {
			if (!targets.has(uri) && gap.changedAt <= observedAt && (gap.sequence ?? 0) <= sequence) {
				unit.files.delete(uri);
				changed = true;
			}
		}
		if (changed) { this.touch(projectKey); }
		return true;
	}
	errors(key: string, sourceKey: string, kind: SourceKind, ruleId: string,
		current: (proof: CoverageProof) => boolean,
		allowsFile?: (uri: string) => boolean): CodeStyleError[] {
		const unit = this.projects.get(key)?.units.get(unitKey(sourceKey, kind, ruleId));
		const errors = Array.from(unit?.files ?? []).filter(([uri]) => !allowsFile || allowsFile(uri)).map(([, gap]) => gap.error);
		if (unit?.inventoryError) { errors.push(unit.inventoryError.error); }
		return errors.length || (unit?.full && current(unit.full)) ? errors : [{ code: 'resultsUnavailable', projectKey: key, sourceKey,
			sourceKind: kind, ruleId, message: 'Нет подтверждённых результатов. Выполните штатную проверку или сохраните изменения.' }];
	}

	clear(): void { this.projects.clear(); }
}
