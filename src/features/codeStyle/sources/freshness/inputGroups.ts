import { stale } from './inputs';
import type { FileVersion, ListProjection, Usage } from '../../contracts/inputs';
import type { TargetInputs } from './inputs';
import { compareText } from '../../core/stableIdentity';

const groups = new WeakMap<FileVersion, InputGroup>();

export function groupOf(reader: FileVersion) { return groups.get(reader); }

/** Logical inputs are shared by request, independently of physical file reads. */
export class InputGroup {
	constructor(readonly inputs?: TargetInputs) {}

	readonly uris = new Set<string>();
	readonly versions = new Map<string, string | null>();

	record(uri: string, value: string | null): void {
		this.versions.set(uri, value);
		this.add(uri);
	}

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

	reader(): FileVersion {
		const inputs = this.inputs!;
		const version: FileVersion = (raw, usage) => {
			const candidate = inputs.resolve(raw);
			this.add(candidate.uri, usage ?? (inputs.sources.roots.has(candidate.uri) ? { reason: 'all' } : undefined));
			return inputs.file(candidate).version;
		};
		version.observe = (raw, usage, projection) => {
			const { uri } = inputs.resolve(raw);
			this.add(uri, usage, projection);
			inputs.capture(uri);
		};
		groups.set(version, this);
		return version;
	}

	include(group: InputGroup): void {
		for (const uri of group.uris) {
			if (this.inputs && group.versions.has(uri)) {
				const path = this.inputs.resolve(uri);
				this.uris.add(path.uri);
				this.inputs.known(path.uri, group.versions.get(uri)!);
				continue;
			}
			this.uris.add(uri);
			if (this.inputs && group.inputs && group.inputs !== this.inputs) {
				const file = group.inputs.files.get(uri);
				if (file?.value !== undefined) {
					if (this.inputs.capture(uri) !== file.generation) { stale(); }
					this.inputs.known(uri, file.value);
				}
			}
		}
		for (const [uri, reasons] of group.reasons) {
			for (const usage of reasons.values()) { this.add(uri, usage); }
		}
		for (const projection of group.projections) { this.projections.add(projection); }
	}

	facts(uri: string, includeSimple = false) {
		const reasons = this.reasons.get(uri);
		if (!reasons) { return; }
		const usages = [...reasons.keys()].sort(compareText).map(key => reasons.get(key)!);
		const inventory = usages.some(u => u.reason !== 'version' && u.reason !== 'direct');
		if (inventory) { return { usages, inventory: true as const }; }
		if (includeSimple) { return { usages }; }
	}
}
