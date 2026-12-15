import type { FileVersion, ListProjection, Usage } from '../contracts/inputs';
import { canonicalFileUri } from '../core/identity';
import { compareText } from '../core/stableIdentity';

/** Logical inputs are shared by request, independently of physical file reads. */
export class InputGroup {
	readonly uris = new Set<string>();
	readonly projections = new Set<ListProjection>();
	private readonly reasons = new Map<string, Map<string, Usage>>();

	add(uri: string, usage?: Usage, projection?: ListProjection): void {
		this.uris.add(uri);
		if (projection) { this.projections.add(projection); }
		if (!usage) { return; }
		let reasons = this.reasons.get(uri);
		if (!reasons) { this.reasons.set(uri, reasons = new Map()); }
		reasons.set(JSON.stringify(usage), usage);
	}

	reader(read: (uri: string, raw: string) => Promise<string>, isRoot: (uri: string) => boolean): FileVersion {
		const version: FileVersion = (raw, usage) => {
			const uri = canonicalFileUri(raw);
			this.add(uri, usage ?? (isRoot(uri) ? { reason: 'all' } : undefined));
			return read(uri, raw);
		};
		version.observe = (raw, usage, projection) => this.add(canonicalFileUri(raw), usage, projection);
		return version;
	}

	include(group: InputGroup): void {
		for (const uri of group.uris) { this.uris.add(uri); }
		for (const [uri, reasons] of group.reasons) {
			for (const usage of reasons.values()) { this.add(uri, usage); }
		}
		for (const projection of group.projections) { this.projections.add(projection); }
	}

	facts(uri: string) {
		const reasons = this.reasons.get(uri);
		if (!reasons) { return; }
		const usages = [...reasons.keys()].sort(compareText).map(key => reasons.get(key)!);
		const inventory = usages.some(u => u.reason !== 'version' && u.reason !== 'direct');
		return inventory ? { usages, inventory: true as const } : undefined;
	}
}
