import { sameOrUnder } from '../../../../shared/projectLayout';
import { filePath } from '../../sources/project/sourcePaths';
import type { BasisTicket } from './contracts';

export type RuleEvidenceSetting = { enabled: boolean; semanticRevision: string; reusable: boolean };
export type ReuseInputChange = 'metadataEnvironment' | 'encoding' | 'watch';

type Stamp = { key: string; reason: ReuseInputChange; root?: string; stamp: number };
type Inputs = Pick<BasisTicket, 'projectKey' | 'target' | 'dependencies' | 'metadataRead' | 'environmentStamp'>;

/** Resource-specific observations. No files are opened and checkbox changes never advance this clock. */
export class ReuseEnvironment {
	stamp = 0;
	private readonly changes = new Map<string, Stamp>();
	change(key: string, reason: ReuseInputChange, roots?: readonly string[]) {
		const stamp = ++this.stamp;
		for (const root of roots ?? [undefined]) {
			this.changes.set(JSON.stringify([key, reason, root]), { key, reason, root, stamp });
		}
	}
	current(t: Inputs): boolean {
		if ((t.environmentStamp ?? 0) >= this.stamp) { return true; }
		for (const { key, reason, root, stamp } of this.changes.values()) {
			if (stamp <= (t.environmentStamp ?? 0) || (key && t.projectKey !== key)) { continue; }
			if (reason === 'metadataEnvironment' && !(t.target.sourceKind === 'metadata' || t.target.sourceKind === 'form' || t.metadataRead ||
				(t.metadataRead === undefined && t.dependencies.some(dep => dep.inventory || dep.usages?.some(u => u.reason !== 'direct'))))) { continue; }
			const targetAffected = reason !== 'encoding' || t.target.sourceKind === 'bsl';
			const matches = (uri: string) => { const file = filePath(uri); return !root || !!file && sameOrUnder(file, root); };
			if (targetAffected && matches(t.target.uri) || t.dependencies.some(dep => matches(dep.uri))) { return false; }
		}
		return true;
	}
	exportFacts() { return { stamp: this.stamp, changes: this.changes }; }
	importFacts(state: ReturnType<ReuseEnvironment['exportFacts']>) {
		this.stamp = state.stamp;
		this.changes.clear();
		for (const [key, fact] of state.changes) { this.changes.set(key, fact); }
	}
	forget(project: string) {
		for (const [key, fact] of this.changes) { if (fact.key === project) { this.changes.delete(key); } }
	}
}
