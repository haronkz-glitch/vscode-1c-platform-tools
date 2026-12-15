import * as fs from 'node:fs/promises';
import { fileStatVersion } from '../../../../shared/fileVersion';
import { createSourceCache, createWeakCache } from '../../cache/cache';
import type { ProjectRef, SourceRef, TargetDescriptor } from '../../contracts/targets';
import { assertSavedCanonical, bslSourceVersion, SourceDataError } from '../../core/sourceVersion';
import { filePath, fileUri, prepareProjectSources, type ResolvedSourcePath } from '../project/projectSource';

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
	readonly descriptors = new WeakMap<TargetDescriptor, ResolvedSourcePath>();
	readonly roots = new Map<string, ResolvedSourcePath>();
	readonly admitted = new Map<string, ResolvedSourcePath>();
	nextSurvey() { return ++surveyId; }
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
};

/** Original facts live for the target. Text and rule ownership stay in execution. */
export class TargetInputs {
	readonly sources;
	readonly targetUri: string;
	readonly configuration?: string;
	readonly files = new Map<string, InputFile>();
	private readonly paths = new Map<string, ResolvedSourcePath>();

	constructor(project: ProjectRef, private readonly target: TargetDescriptor,
		private readonly generationOf: (uri: string) => number) {
		this.sources = sourceInputs(project);
		const candidate = this.sources.descriptors.get(target) ?? this.sources.resolve(target.uri);
		this.targetUri = candidate.uri;
		this.paths.set(target.uri, candidate);
		if (target.metadata) {
			const config = fileUri(target.metadata.configurationFile);
			const root = this.sources.roots.get(config) ?? this.sources.paths.resolve(target.metadata.configurationFile);
			this.configuration = root.uri;
			this.paths.set(config, root);
		}
	}

	async initialVersion(): Promise<string> {
		const { target, configuration } = this;
		if (target.sourceKind !== 'bsl' && !target.metadata) {
			return this.file(this.resolve(target.uri, target.sourceKey)).version;
		}
		const version = target.sourceKind === 'bsl' ? bslSourceVersion(target) : target.metadata?.targetVersion;
		if (!version || configuration && !target.metadata?.configurationVersion) {
			throw new SourceDataError('sourceReadFailed', 'У цели отсутствует исходная версия.');
		}
		const survey = this.sources.surveys.get(target.sourceKey);
		if (configuration && survey && survey.revision !== this.sources.revision?.()) { stale(); }
		this.known(this.targetUri, version);
		if (configuration && configuration !== this.targetUri) { this.known(configuration, target.metadata!.configurationVersion!); }
		return version;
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

	known(uri: string, value: string | null): InputFile {
		const previous = this.files.get(uri);
		if (previous) {
			const known = previous.value === undefined ? previous.expected : previous.value;
			if (known !== undefined && known !== value) { stale(); }
			if (previous.value === undefined) { previous.expected = value; }
			return previous;
		}
		const changed = this.sources.changed?.(uri);
		if (changed !== undefined && changed !== value) { stale(); }
		assertSavedCanonical(uri);
		const generation = this.generationOf(uri);
		const file: InputFile = value === null ? {
			generation, value,
			get version() { return Promise.reject<string>(Object.assign(new Error('Файл отсутствует.'), { code: 'ENOENT' })); },
		} : { generation, value, version: Promise.resolve(value) };
		this.files.set(uri, file);
		return file;
	}

	file(candidate: ResolvedSourcePath): InputFile {
		const { uri } = candidate;
		const existing = this.files.get(uri);
		if (existing) { return existing; }
		const source = candidate.source!;
		const value = this.sources.survey(source)?.versions.get(candidate.key) ?? this.sources.modules.get(candidate.key);
		if (value !== undefined) { return this.known(uri, value); }
		assertSavedCanonical(uri);
		const generation = this.generationOf(uri);
		const version = diskVersion(candidate.file).then(value => {
			if (file.expected !== undefined && file.expected !== value) { stale(); }
			file.value = value;
			return value;
		}, error => {
			if (error.code === 'ENOENT') {
				if (this.sources.roots.has(uri)) { throw new SourceDataError('sourceReadFailed', 'Недоступен корень источника.'); }
				if (file.expected !== undefined && file.expected !== null) { stale(); }
				file.value = null;
			}
			throw error;
		});
		const file: InputFile = { generation, version };
		this.files.set(uri, file);
		return file;
	}
}
