import { SEVERITIES, type Issue, type PropertyDifference, type Severity } from '../contracts/diagnostics';
import type { PairState } from '../core/types';

export interface PropertyDiagnostic {
	readonly state: Severity | 'valid';
	readonly tooltip: string;
}
export type PropertyDiagnostics = Readonly<Record<string, PropertyDiagnostic>>;
interface Status {
	readonly state: PropertyDiagnostic['state'] | 'neutral';
	readonly tooltip: string;
}
export interface MetadataPresentation extends Status {
	readonly showSuccessBadge?: boolean;
	readonly fields: PropertyDiagnostics;
	readonly unverified: ReadonlySet<string>;
	readonly sourceVersion?: string;
}
const valid: PropertyDiagnostic = { state: 'valid', tooltip: 'Code Style: сохранённые свойства проверены.' };
export const neutral: MetadataPresentation = { state: 'neutral', tooltip: '', fields: {}, unverified: new Set() };

function findingsStatus(findings: readonly PropertyDiagnostic[]): PropertyDiagnostic {
	const severity = SEVERITIES.find(level => findings.some(f => f.state === level))!;
	return { state: severity, tooltip: findings.map(f => f.tooltip).join('\n') };
}

function differenceTooltip(difference: PropertyDifference, profileLabel?: string): string {
	if (!profileLabel) { return difference.message; }
	const profile = `Предполагаемый тип модуля — ${profileLabel}.`;
	const { actual, expected } = difference;
	if (typeof actual === 'boolean' && typeof expected === 'boolean') {
		return `${profile}\nСейчас «${actual ? 'Да' : 'Нет'}». Для этого типа ожидается «${expected ? 'Да' : 'Нет'}».`;
	}
	return `${profile}\n${difference.message}\nСправа — ожидаемое значение для этого типа.`;
}

/** The caller supplies exactly one owner. An unfinished pair can mask success, never a finding. */
export function aggregateMetadataStatus(active: readonly string[], pairs: readonly PairState[],
	issues: readonly Issue[]): MetadataPresentation {
	const completed = pairs.filter(p => active.includes(p.ruleId) && !p.stale && p.status === 'completed');
	const versions = new Set(completed.map(p => p.sourceVersion));
	if (versions.size !== 1) { return neutral; }
	const [sourceVersion] = versions;
	const complete = completed.length === active.length;
	const checked = new Set(completed.flatMap(p => p.checkedPropertyKeys ?? []));
	const unchecked = completed.flatMap(pair => pair.unchecked ?? []);
	const unverified = new Set(completed.flatMap(p => p.unverifiedPropertyKeys ?? []).concat(unchecked.flatMap(reason => reason.propertyKeys ?? [])));
	const byKey = new Map<string, PropertyDiagnostic[]>();
	const ownerFindings: PropertyDiagnostic[] = [];
	for (const issue of issues) {
		if (!completed.some(p => p.ruleId === issue.ruleId && p.sourceKey === issue.sourceKey && p.targetKey === issue.targetKey)) { continue; }
		ownerFindings.push({ state: issue.severity, tooltip: issue.message });
		const differences = (issue.propertyDifferences ?? []).map(difference => ({
			propertyKey: difference.propertyKey,
			message: differenceTooltip(difference, issue.profileLabel),
		}));
		for (const f of [...differences, ...(issue.propertyFindings ?? [])]) {
			const list = byKey.get(f.propertyKey) ?? [];
			list.push({ state: issue.severity, tooltip: f.message });
			byKey.set(f.propertyKey, list);
		}
	}
	const fields: Record<string, PropertyDiagnostic> = Object.create(null);
	for (const key of checked) {
		if (complete && !unverified.has(key)) { fields[key] = valid; }
	}
	for (const [key, findings] of byKey) { fields[key] = findingsStatus(findings); }
	const owner = ownerFindings.length ? findingsStatus(ownerFindings) :
		complete && !unchecked.length && !unverified.size && checked.size ? valid : neutral;
	return { state: owner.state, tooltip: owner.tooltip, fields, unverified, sourceVersion };
}

export function subtreeStatus(result: MetadataPresentation, path: string): Status {
	const contains = (key: string): boolean => key === path || key.startsWith(path + '.') || key.startsWith(path + '[');
	const fields = Object.entries(result.fields).filter(([key]) => contains(key)).map(([, field]) => field);
	const findings = fields.filter(field => field.state !== 'valid');
	if (findings.length) { return findingsStatus(findings); }
	return fields.length && ![...result.unverified].some(contains) ? valid : neutral;
}
