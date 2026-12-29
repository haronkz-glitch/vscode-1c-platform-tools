import type { MetadataReadEnvironment } from '../metadata/metadataReadCache';
import { ownership } from '../metadata/composition/metadataLayers';
import type { CancellationToken } from 'vscode';
import type { ProjectRef, SourceRef, TargetDescriptor, TargetSnapshot } from '../../contracts/targets';
import type { EarlyFormRead } from '../../contracts/sourceProvider';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { assertSaved, persistedVersion } from '../../core/sourceVersion';
import { createFormModel, type FormContentModel } from '../../analysis/forms/formModel';
import { BslMetadata } from '../bsl/bslMetadata';
import { diskVersion, sourceInputs, stale } from '../freshness/inputs';
import type { MetadataReadCache } from '../metadata/metadataReadCache';
import type { MetadataSourceProvider } from '../metadata/metadataProvider';
import { filePath, sameFile } from '../project/sourcePaths';
import { formSupplement } from './formPropertyRead';
import { formAt } from './formPaths';

const formContentOperation = 'cf-form-content-get';
const formCacheIdentity = (project: ProjectRef, sourceKey: string, file: string) => [project.key, sourceKey, formContentOperation, file];

type FormFiles = { uri: string; descriptorUri?: string; version: string; configurationVersion: string };

// Cached property readers retain only the version evidence, without the consuming target's execution context.
async function formVersions(source: SourceRef, files: FormFiles, watchers: readonly { current(): void }[]) {
	const descriptorVersion = () => files.descriptorUri ? persistedVersion(files.descriptorUri, false, true) : null;
	const origin = await descriptorVersion();
	const current = () => {
		for (const watcher of watchers) { watcher.current(); }
		assertSaved(files.uri);
	};
	const assertVersion = async () => {
		const [form, config, descriptor] = await Promise.all([persistedVersion(files.uri), diskVersion(source.entry), descriptorVersion()]);
		if (form !== files.version || config !== files.configurationVersion || descriptor !== origin) { stale(); }
		current();
	};
	return { origin, current, assertVersion };
}

/** One compact public header; the normalized document stays in the existing Data read cache. */
export class FormsReader extends BslMetadata {
	constructor(protected readonly metadataProvider: MetadataSourceProvider, private readonly reads: MetadataReadCache) {
		super(metadataProvider, metadataProvider.queryMetadata);
	}

	readFormIdentities(project:ProjectRef,target:TargetDescriptor,names:readonly string[],version:import('../../contracts/inputs').FileVersion,token:CancellationToken,consumer?:object){
		return this.metadataProvider.composition.identities(project,target,names,version,token,consumer);
	}
	readConfiguration(project: ProjectRef, target: TargetDescriptor, token: CancellationToken) {
		return this.metadataProvider.readConfiguration(project, target, token);
	}

	private admitted(project: ProjectRef, target: TargetDescriptor) {
		const metadata = target.metadata, form = target.form, file = filePath(target.uri, true);
		if (target.sourceKind !== 'form' || project.key !== target.projectKey || !file || !form ||
			!metadata?.targetVersion || !metadata.configurationVersion || metadata.schemaSupported === false) {
			throw new SourceDataError('unsupportedSource', 'Нет подтверждённого описания управляемой формы.');
		}
		const source = sourceInputs(project).paths.resolve(file).admit(target.sourceKey);
		const location = formAt(source, file);
		if (location?.role !== 'content' || !sameFile(file, metadata.objectFile) || !sameFile(source.entry, metadata.configurationFile) ||
			!sameFile(location.descriptor, filePath(form.descriptorUri, true) ?? '') ||
			!sameFile(location.module, filePath(form.moduleUri, true) ?? '')) { stale(); }
		return { source, file, metadata, location, version: metadata.targetVersion };
	}

	async read(project: ProjectRef, target: TargetDescriptor, token: CancellationToken): Promise<TargetSnapshot> {
		checkCancellation(token);
		const { version } = this.admitted(project, target);
		assertSaved(target.uri);
		return { kind: 'form', uri: target.uri, version };
	}

	private async descriptorOwnership(environment: MetadataReadEnvironment, project: ProjectRef, target: TargetDescriptor,
		file: string, schemaVersion: string | undefined, token: CancellationToken) {
		const result = await this.reads.read(environment, project.root, { op: 'cf-md-object-get', objectXml: file, schemaVersion }, token);
		if (result.exitCode !== 0) {
			throw new SourceDataError('sourceReadFailed', result.stderr.trim() || 'Не прочитан дескриптор формы расширения.');
		}
		const value: unknown = JSON.parse(result.stdout);
		if (!value || typeof value !== 'object' || Array.isArray(value)) { throw new SourceDataError('sourceReadFailed', 'Неверный дескриптор формы.'); }
		const dto = value as Record<string, unknown>;
		if (typeof dto.kind !== 'string' || !['form', 'commonform'].includes(dto.kind.toLowerCase()) ||
			typeof dto.internalName !== 'string' || dto.internalName.toLowerCase() !== target.name?.toLowerCase()) { return false; }
		const evidence = ownership(dto, dto.kind);
		return evidence.explicit && evidence.own;
	}

	hasCachedFormModel(project: ProjectRef, target: TargetDescriptor): boolean {
		const file = filePath(target.uri, true);
		return file !== undefined && this.reads.hasReady(formCacheIdentity(project, target.sourceKey, file));
	}

	protected hasCfeDescriptor(source: SourceRef, location: NonNullable<ReturnType<typeof formAt>>) {
		// Embedded EDT forms have no independent descriptor; their owner's flag is not form evidence.
		return source.kind === 'extension' && (!location.ownerFile || !sameFile(location.descriptor, location.ownerFile));
	}

	async readFormModel(project: ProjectRef, target: TargetDescriptor, token: CancellationToken, early?: EarlyFormRead): Promise<FormContentModel> {
		return (await this.readFormModelSnapshot(project, target, token, { early })).model;
	}

	protected async readFormModelSnapshot(project: ProjectRef, target: TargetDescriptor, token: CancellationToken,
		{ early, confirmed }: { early?: EarlyFormRead; confirmed?: Promise<void> }) {
		checkCancellation(token);
		const { source, file, metadata, location, version } = this.admitted(project, target);
		const { paths } = sourceInputs(project);
		paths.resolve(source.entry).admit(source.key);
		const hasCfeDescriptor = this.hasCfeDescriptor(source, location);
		if (hasCfeDescriptor || early) { paths.resolve(location.descriptor).admit(source.key); }
		const schemaVersion = source.format === 'edt' ? '' : await this.metadataProvider.schemaVersion(project, source, target);
		if (source.format === 'designer' && !schemaVersion) {
			throw new SourceDataError('unsupportedSource', 'Не подтверждена версия XML-схемы формы.');
		}
		const published = confirmed && this.reads.publishedEnvironment?.(project, token);
		if (confirmed && !published) {
			await confirmed;
			checkCancellation(token);
		}
		const environment = await (published ?? this.reads.environment(project, token));
		checkCancellation(token);
		const observed = this.reads.propertyFiles(project.key, file, source.entry, source.root);
		const descriptor = this.reads.files([location.descriptor]);
		const { origin, current, assertVersion } = await formVersions(source, {
			uri: target.uri, descriptorUri: hasCfeDescriptor ? target.form!.descriptorUri : undefined,
			version, configurationVersion: metadata.configurationVersion!,
		}, [environment, observed, descriptor]);
		if (early && hasCfeDescriptor && early.descriptorVersion !== origin) { stale(); }
		await assertVersion();
		let publish: (() => void) | undefined;
		early?.bindVersionCheck(async () => {
			await assertVersion();
			if (!hasCfeDescriptor && await persistedVersion(target.form!.descriptorUri, false, true) !== early.descriptorVersion) { stale(); }
			return publish;
		});
		const params = { op: formContentOperation, formXml: file, schemaVersion } as const;
		const load = async (active: CancellationToken) => {
			const result = await this.reads.read(environment, project.root, params, active);
			if (result.exitCode !== 0) { throw new SourceDataError('sourceReadFailed', result.stderr.trim() || 'MD-Sparrow не прочитал форму.'); }
			const own = source.kind === 'configuration' || hasCfeDescriptor && origin !== null &&
				await this.descriptorOwnership(environment, project, target, location.descriptor, schemaVersion, active);
			const model = createFormModel(JSON.parse(result.stdout) as unknown, own, formSupplement(file, source.format, version, assertVersion));
			await assertVersion();
			return model;
		};

		checkCancellation(token);
		const model = await this.reads.cached(formCacheIdentity(project, source.key, file),
			[version, metadata.configurationVersion, schemaVersion, environment.stamp, environment.support, source.kind, origin, observed.stamp, descriptor.stamp],
			[], token, current, async active => {
				const reading = load(active);
				early?.holdPhysicalRead(reading);
				return reading;
			}, () => observed.reusable, commit => {
				// A ready model only earns shared cache space once a rule has used its snapshot.
				if (early) { publish = commit; }
				else { commit(); }
			});
		checkCancellation(token);
		current();
		return { model, current, origin };
	}
}
