import { createHash } from 'node:crypto';
import type { TargetDescriptor } from '../contracts/targets';

export function stableHash(...parts: readonly string[]): string {
	return stableHashParts(parts);
}
export function stableHashParts(parts: readonly string[]): string {
	return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}
export function stableIssueId(ruleId: string, target: TargetDescriptor, anchor: string, occurrence: number): string {
	return stableHash(target.projectKey, target.sourceKey, target.targetKey, ruleId, anchor, String(occurrence));
}
export function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
