import type { MetadataReadEnvironment } from '../metadata/metadataReadCache';
import { ownership } from '../metadata/composition/metadataLayers';
import type { CancellationToken } from 'vscode';
import type { ProjectRef, TargetDescriptor, TargetSnapshot } from '../../contracts/targets';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { assertSaved } from '../../core/sourceVersion';
import { createFormModel, type FormContentModel } from '../../analysis/forms/formModel';
import { BslMetadata } from '../bsl/bslMetadata';
import { diskVersion, sourceInputs, stale } from '../freshness/inputs';
import type { MetadataReadCache } from '../metadata/metadataReadCache';
import type { MetadataSourceProvider } from '../metadata/metadataProvider';
import { filePath, sameFile } from '../project/sourcePaths';
import { formSupplement } from './formPropertyRead';
import { formAt } from './formPaths';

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

	async readFormModel(project: ProjectRef, target: TargetDescriptor, token: CancellationToken): Promise<FormContentModel> {
		checkCancellation(token);
		const { source, file, metadata, location, version } = this.admitted(project, target);
		const schemaVersion = source.format === 'edt' ? '' : await this.metadataProvider.schemaVersion(project, source, target);
		if (source.format === 'designer' && !schemaVersion) {
			throw new SourceDataError('unsupportedSource', 'Не подтверждена версия XML-схемы формы.');
		}
		const environment = await this.reads.environment(project, token);
		const observed = this.reads.propertyFiles(project.key, file, source.entry, source.root);
		const descriptor = this.reads.files([location.descriptor]);
		const current = () => { environment.current(); observed.current(); descriptor.current(); assertSaved(target.uri); };
		const paths = sourceInputs(project).paths.ownedUris();
		// In EDT an embedded object's form has no independent descriptor; its owner's flag is not form evidence.
		const hasCfeDescriptor = source.kind === 'extension' && (!location.ownerFile || !sameFile(location.descriptor, location.ownerFile));
		const descriptorVersion = async () => {
			if (!hasCfeDescriptor) { return null; }
			try { return await paths.saved(target.form!.descriptorUri, source.key); }
			catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') { throw err; } return null; }
		};
		const origin = await descriptorVersion();
		const assertVersion = async () => {
			const [form, config, currentDescriptor] = await Promise.all([paths.saved(target.uri, source.key), diskVersion(source.entry), descriptorVersion()]);
			if (form !== version || config !== metadata.configurationVersion || currentDescriptor !== origin) { stale(); }
			current();
		};
		await assertVersion();
		const params = { op: 'cf-form-content-get' as const, formXml: file, schemaVersion };

		const model = await this.reads.cached([project.key, source.key, params.op, file],
			[version, metadata.configurationVersion, schemaVersion, environment.stamp, environment.support, source.kind, origin, observed.stamp, descriptor.stamp],
			[], token, current, async active => {
				const result = await this.reads.read(environment, project.root, params, active);
				if (result.exitCode !== 0) { throw new SourceDataError('sourceReadFailed', result.stderr.trim() || 'MD-Sparrow не прочитал форму.'); }
				const own = source.kind === 'configuration' || origin !== null &&
					await this.descriptorOwnership(environment, project, target, location.descriptor, schemaVersion, active);
				const model = createFormModel(JSON.parse(result.stdout) as unknown, own, formSupplement(file, source.format, version, assertVersion));
				await assertVersion();
				return model;
			}, () => observed.reusable);
		checkCancellation(token);
		current();
		return model;
	}
}
