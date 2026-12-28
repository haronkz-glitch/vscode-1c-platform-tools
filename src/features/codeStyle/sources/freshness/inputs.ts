import type { Dependency } from '../../contracts/inputs';
import type { CommitTicket } from '../../core/store/contracts';
import * as fs from 'node:fs/promises';
import { fileStatVersion } from '../../../../shared/fileVersion';
import { createSourceCache, createWeakCache } from '../../cache/cache';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import { assertSavedCanonical, bslSourceVersion, SourceDataError } from '../../core/sourceVersion';
import { filePath, fileUri, prepareProjectSources, type ResolvedSourcePath } from '../project/sourcePaths';

export type Survey = {
	readonly versions: ReadonlyMap<string, string>;
	readonly revision: number;
	readonly includes: (root: string, file: string) => boolean;
	readonly id: number;
	readonly excluded: ReadonlySet<string>;
};

export function stale(): never {
	throw new SourceDataError('staleSource', 'Состав метаданных или исходные данные изменились во время чтения.');
}

export async function diskVersion(file: string, regular = false): Promise<string> {
	const stat = await fs.stat(file, { bigint: true });
	if (!regular && !stat.isFile()) { throw new SourceDataError('unsupportedSource', 'Ожидался файл источника.'); }
	return fileStatVersion(stat);
}

let surveyId = 0;

class SourceInputs {
	readonly paths;
	readonly surveys = new Map<string, Survey>();
	readonly schemas = createSourceCache<string, Promise<string>>();
	readonly updated = new WeakSet<TargetDescriptor>();
	readonly descriptors = new WeakMap<TargetDescriptor, ResolvedSourcePath>();
	readonly roots = new Map<string, ResolvedSourcePath>();
	readonly admitted = new Map<string, ResolvedSourcePath>();
	nextSurvey() { return ++surveyId; }
	private readonly removed = new Map<string, number>();
	removedAt(key: string) { return this.removed.get(key) ?? 0; }

	invalidateSources(keys: readonly string[]) {
		const cutoff = this.nextSurvey();
		for (const key of keys) {
			this.surveys.delete(key);
			this.removed.set(key, cutoff);
		}
	}
	run = 0;
	revision?: () => number;
	changed?: (uri: string) => string | null | undefined;
	readonly modules = new Map<string, string>();

	constructor(project: ProjectRef) {
		this.paths = prepareProjectSources(project);
		for (const root of this.paths.roots) {
			const candidate = this.paths.resolve(root.entry);
			this.roots.set(candidate.uri, candidate);
			this.roots.set(fileUri(root.entry), candidate);
		}
	}

	/** An independently measured input can retire its own stale value, never an unrelated snapshot. */
	correctVersion(path: ResolvedSourcePath, old: string | null, actual: string | null) {
		const source = path.source!;
		const survey = this.survey(source);
		if (!survey || (survey.versions.get(path.key) ?? null) !== old) { return; }
		const versions = new Map(survey.versions);
		if (actual === null) { versions.delete(path.key); } else { versions.set(path.key, actual); }
		this.surveys.set(source.key, { ...survey, versions, id: this.nextSurvey() });
	}
	accept(target: TargetDescriptor, path: ResolvedSourcePath): void {
		this.descriptors.set(target, path);
		this.admitted.set(target.uri, path);
	}

	survey(source: SourceRef) {
		const survey = this.surveys.get(source.key);
		return survey && survey.revision === this.revision?.() ? survey : undefined;
	}

	resolve(uri: string) {
		const known = this.admitted.get(uri);
		if (known) { return known; }
		let candidate = this.roots.get(uri);
		if (!candidate) {
			const file = filePath(uri, true);
			if (!file) { throw new SourceDataError('unsupportedSource', 'Ожидается файловый URI.'); }
			candidate = this.paths.resolve(file);
		}
		candidate.admit();
		return candidate;
	}
}

export const sourceInputs = createWeakCache((project: ProjectRef) => new SourceInputs(project)).getOrCompute;

export type InputFile = {
	readonly generation: number;
	readonly version: Promise<string>;
	value?: string | null;
	expected?: string | null;
	checked?: Promise<void>;
};

type Run = Pick<CommitTicket, 'project' | 'sequence' | 'runId'>;
export type InputProof = { readonly token: unique symbol };
export type VerifiedInputs = Pick<TargetInputs, 'ready' | 'targetUri' | 'configuration'> & {
	readonly files: ReadonlyMap<string, Pick<InputFile, 'generation' | 'value'>>;
};
const proofs = new WeakMap<InputProof, Run & {
	targetKey: string; sourceKey: string; kind: TargetDescriptor['sourceKind']; inputs: VerifiedInputs;
}>();

export function recordInputs(run: Run, target: TargetDescriptor, inputs: VerifiedInputs): InputProof {
	const token = {} as InputProof;
	proofs.set(token, { ...run, targetKey: target.targetKey, sourceKey: target.sourceKey, kind: target.sourceKind, inputs });
	return token;
}

export function confirmedInputs(ticket: CommitTicket, keyFor: (uri: string) => string) {
	const proof = ticket.inputProof && proofs.get(ticket.inputProof);
	const { target } = ticket;
	if (!proof || proof.project !== ticket.project || proof.runId !== ticket.runId || proof.sequence !== ticket.sequence ||
		proof.targetKey !== target.targetKey || proof.sourceKey !== target.sourceKey || proof.kind !== target.sourceKind) { return; }
	const { inputs } = proof;
	if (!inputs.ready || inputs.targetUri !== keyFor(target.uri)) { return; }
	return inputs;
}

/** Original facts live for the target. Text and rule ownership stay in execution. */
export class TargetInputs {
	readonly sources;
	targetUri = '';
	configuration?: string;
	ready = false;
	readonly files = new Map<string, InputFile>();
	private readonly paths = new Map<string, ResolvedSourcePath>();
	private readonly generations = new Map<string, number>();
	private readonly releases: (() => void)[] = [];
	private disposed = false;

	constructor(private readonly project: ProjectRef, private readonly target: TargetDescriptor,
		private readonly generationOf: (uri: string) => number, private readonly retain?: (uri: string) => () => void,
		private readonly observe?: (uri: string, expected?: string | null) => Promise<void>) {
		this.sources = sourceInputs(project);
	}

	proof({ project, runId, sequence }: Run): InputProof {
		return project.key === this.project.key
			? recordInputs({ project, runId, sequence }, this.target, this) : {} as InputProof;
	}

	dispose(): void {
		this.ready = false;
		this.disposed = true;
		for (const release of this.releases.splice(0)) { release(); }
	}

	generation(uri: string) { return this.generations.get(uri); }

	capture(uri: string): number {
		if (this.disposed) { stale(); }
		let generation = this.generations.get(uri);
		if (generation === undefined) {
			if (this.retain && uri !== this.targetUri) { this.releases.push(this.retain(uri)); }
			generation = this.generationOf(uri);
			this.generations.set(uri, generation);
		}
		return generation;
	}

	initialFacts(): void {
		if (this.disposed) { stale(); }
		if (this.ready) { return; }
		const { target, sources } = this;
		const candidate = sources.descriptors.get(target) ?? this.resolve(target.uri, target.sourceKey);
		if (candidate.source?.key !== target.sourceKey || target.projectKey !== this.project.key) { stale(); }
		this.targetUri = candidate.uri;
		this.paths.set(target.uri, candidate);
		this.paths.set(candidate.uri, candidate);
		const metadata = target.metadata;
		if (metadata) {
			const root = this.resolve(fileUri(metadata.configurationFile), target.sourceKey);
			if (root.key !== sources.roots.get(fileUri(candidate.source.entry))?.key ||
				!sources.descriptors.has(target) && this.resolve(fileUri(metadata.objectFile)).uri !== candidate.uri) { stale(); }
			this.configuration = root.uri;
			const survey = sources.surveys.get(target.sourceKey);
			if (survey && survey.revision !== sources.revision?.()) { stale(); }
			if (!metadata.configurationVersion || !metadata.targetVersion) {
				throw new SourceDataError('sourceReadFailed', 'У цели отсутствует исходная версия.');
			}
			this.known(root.uri, metadata.configurationVersion, true);
			this.known(candidate.uri, metadata.targetVersion, true);
		} else if (target.sourceKind === 'bsl') {
			this.known(candidate.uri, bslSourceVersion(target));
		}
		this.ready = true;
	}

	async initialVersion(): Promise<string> {
		this.initialFacts();
		assertSavedCanonical(this.targetUri);
		if (this.configuration && this.configuration !== this.targetUri) { assertSavedCanonical(this.configuration); }
		await this.checked(this.files.keys());
		return this.file(this.resolve(this.targetUri)).version;
	}

	resolve(raw: string, expected?: string): ResolvedSourcePath {
		let path = this.paths.get(raw);
		if (!path) {
			path = this.sources.resolve(raw);
			this.paths.set(raw, path);
			this.paths.set(path.uri, path);
		}
		if (expected && path.source?.key !== expected) {
			throw new SourceDataError('unsupportedSource', 'Путь вне источника объекта.');
		}
		return path;
	}

	confirm({ uri, generation, version }: Dependency) {
		const previous = this.files.get(uri);
		if (previous) {
			if (previous.value !== version || previous.generation !== generation) { stale(); }
			return;
		}
		this.resolve(uri);
		if (this.capture(uri) !== generation) { stale(); }
		this.files.set(uri, { generation, value: version, get version() {
			return version === null ? Promise.reject<string>(Object.assign(new Error('Файл отсутствует.'), { code: 'ENOENT' })) : Promise.resolve(version);
		} });
	}

	known(uri: string, value: string | null, descriptorOnly = false): InputFile {
		const candidate = this.resolve(uri);
		uri = candidate.uri;
		const previous = this.files.get(uri);
		if (previous) {
			const known = previous.value === undefined ? previous.expected : previous.value;
			if (known !== undefined && known !== value) { stale(); }
			if (previous.value === undefined) { previous.expected = value; }
			return previous;
		}
		const generation = this.capture(uri);
		const source = candidate.source!;
		const survey = this.sources.survey(source);
		const current = uri === this.targetUri && this.sources.updated.has(this.target)
			? this.target.sourceVersion : survey?.versions.get(candidate.key) ?? this.sources.modules.get(candidate.key);
		if (current !== undefined && current !== value) { stale(); }
		const changed = this.sources.changed?.(uri);
		if (changed !== undefined && changed !== value) { stale(); }
		if (!descriptorOnly) { assertSavedCanonical(uri); }
		const file: InputFile = value === null ? {
			generation, value,
			get version() { return Promise.reject<string>(Object.assign(new Error('Файл отсутствует.'), { code: 'ENOENT' })); },
		} : { generation, value, version: Promise.resolve(value) };
		if (this.observe && (uri !== this.targetUri || generation > 0)) {
			// A cached value is evidence only for the retained input and its original generation.
			const checked = this.observe(uri, value).then(() => { if (this.generationOf(uri) !== generation) { stale(); } });
			void checked.catch(() => {}); // The consuming async boundary below propagates the failure.
			file.checked = checked;
		}
		this.files.set(uri, file);
		return file;
	}
	async checked(uris: Iterable<string>) {
		for (const uri of uris) { await this.files.get(uri)?.checked; }
	}

	file(candidate: ResolvedSourcePath): InputFile {
		const { uri } = candidate;
		if (this.paths.get(uri) !== candidate) { candidate = this.resolve(uri); }
		const existing = this.files.get(uri);
		if (existing) { return existing; }
		const source = candidate.source!;
		const survey = this.sources.survey(source);
		const value = survey?.versions.get(candidate.key) ?? this.sources.modules.get(candidate.key);
		if (value !== undefined) { return this.known(uri, value); }
		const generation = this.capture(uri);
		assertSavedCanonical(uri);
		const changed = this.sources.changed?.(uri);
		const read = () => { if (this.generationOf(uri) !== generation) { stale(); } return diskVersion(candidate.file); };
		const version = (this.observe ? this.observe(uri).then(read) : read()).then(value => {
			if (changed !== undefined && changed !== value || file.expected !== undefined && file.expected !== value) { stale(); }
			file.value = value;
			return value;
		}, error => {
			if (error.code === 'ENOENT') {
				if (this.sources.roots.has(uri)) { throw new SourceDataError('sourceReadFailed', 'Недоступен корень источника.'); }
				if ((changed ?? null) !== null || file.expected !== undefined && file.expected !== null) { stale(); }
				file.value = null;
			}
			throw error;
		});
		const file: InputFile = { generation, version };
		this.files.set(uri, file);
		return file;
	}
}
