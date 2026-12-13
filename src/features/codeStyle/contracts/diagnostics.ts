import type { SourceKind } from './targets';

export const RULE_AREAS = ['bsl', 'metadata', 'forms', 'queries', 'rights'] as const;
export type RuleArea = typeof RULE_AREAS[number];
export const RULE_CATEGORIES = ['style', 'metadata', 'performance', 'security', 'reliability', 'compatibility'] as const;
export type RuleCategory = typeof RULE_CATEGORIES[number];

export const SEVERITIES = ['error', 'warning', 'information', 'hint'] as const;
export type Severity = typeof SEVERITIES[number];

export interface PositionDto { readonly line: number; readonly character: number }
export interface RangeDto { readonly start: PositionDto; readonly end: PositionDto }
export interface IssueLocation { readonly uri: string; readonly range: RangeDto }
export interface FixAvailability {
	readonly kind: string;
	readonly description?: string;
}
export interface RuleIssue {
	readonly message: string;
	readonly location: IssueLocation;
	readonly anchor?: string;
	readonly relatedLocations?: readonly IssueLocation[];
	readonly fix?: FixAvailability;
	readonly profileId?: string;
	readonly profileLabel?: string;
	readonly propertyDifferences?: readonly PropertyDifference[];
	readonly propertyFindings?: readonly PropertyFinding[];
}
export interface PropertyFinding {
	readonly propertyKey: string;
	readonly message: string;
}
export interface PropertyDifference extends PropertyFinding {
	readonly actual: boolean | string;
	readonly expected: boolean | string;
}
export interface UncheckedReason {
	readonly code: string;
	readonly reason: string;
	readonly propertyKeys?: readonly string[];
}
export interface PropertyCoverage {
	readonly checkedPropertyKeys?: readonly string[];
	readonly unverifiedPropertyKeys?: readonly string[];
	readonly unchecked?: readonly UncheckedReason[];
}
export type RuleCheckResult = readonly RuleIssue[] | (PropertyCoverage & { readonly issues: readonly RuleIssue[] })
	| { readonly status: 'skipped' };
export interface Issue extends RuleIssue {
	readonly id: string;
	readonly ruleId: string;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly sourceKind: SourceKind;
	readonly sourceVersion: string;
}
