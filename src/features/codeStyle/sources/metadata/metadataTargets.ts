import type { CodeStyleError, SourceRef, TargetDescriptor } from '../../contracts/targets';
import type { SourceSelection } from '../../contracts/sourceProvider';
import { keyOfPath } from '../../core/identity';
import { diskVersion, sourceInputs, type Survey } from '../freshness/inputs';
import { filePath, type PreparedProjectSources } from '../project/projectSource';

type Candidate = ReturnType<PreparedProjectSources['resolve']>;

/** One configuration fact for all objects of the same source. */
export function metadataTargets(selection: SourceSelection, selectedKeys: ReadonlySet<string> | undefined,
	inputs: ReturnType<typeof sourceInputs>, surveys: ReadonlyMap<string, Survey>, targets: TargetDescriptor[], errors: CodeStyleError[]) {
	const targetKeys = selection.targetKeys && new Set(selection.targetKeys);
	const fileKeys = selection.files && new Set(selection.files.map(uri => {
		const known = selection.resolved?.get(uri);
		if (known) { return known.key; }
		const file = filePath(uri, true);
		return file && keyOfPath(file);
	}));
	const pending = new Map<string, { source: SourceRef; configuration: Candidate; descriptors: Map<string, { descriptor: TargetDescriptor; target: Candidate }> }>();
	const fail = ({ projectKey, sourceKey, targetKey }: TargetDescriptor, error: unknown) => {
		errors.push({ code: 'metadataTargetFailed', message: String(error), targetKey, sourceKey, projectKey });
	};
	const version = async (candidate: Candidate, source: SourceRef) => {
		const survey = surveys.get(source.key);
		const revision = survey ? survey.versions.get(candidate.key) : await diskVersion(candidate.file);
		if (!revision) { throw new Error('Файл отсутствовал при построении дерева метаданных.'); }
		return revision;
	};
	const push = async (descriptor: TargetDescriptor, target: Candidate, configuration = target) => {
		if ((selectedKeys && !selectedKeys.has(descriptor.sourceKey)) || selection.allowsTarget?.(descriptor) === false) { return; }
		if ((fileKeys || targetKeys) && !fileKeys?.has(target.key) && !targetKeys?.has(descriptor.targetKey)) { return; }
		try {
			const source = target.admit(descriptor.sourceKey);
			if (configuration.file !== source.entry && configuration.key !== keyOfPath(source.entry)) {
				throw new Error('Конфигурация не принадлежит выбранному источнику.');
			}
			let group = pending.get(source.key);
			const previous = group?.descriptors.get(target.key);
			const targetVersion = configuration.key === target.key ? undefined :
				previous?.descriptor.metadata?.targetVersion ?? await version(target, source);
			if (!group) { pending.set(source.key, group = { source, configuration, descriptors: new Map() }); }
			group.descriptors.set(target.key, { target, descriptor: { ...descriptor, metadata: { ...descriptor.metadata!, targetVersion } } });
		} catch (error) { fail(descriptor, error); }
	};
	const flush = async () => {
		for (const { source, configuration, descriptors } of pending.values()) {
			try {
				const configurationVersion = await version(configuration, source);
				for (const { descriptor, target } of descriptors.values()) {
					const metadata = descriptor.metadata!;
					const accepted = { ...descriptor, metadata: { ...metadata, configurationVersion,
						targetVersion: metadata.targetVersion ?? configurationVersion } };
					inputs.accept(accepted, target);
					targets.push(accepted);
				}
			} catch (error) { for (const { descriptor } of descriptors.values()) { fail(descriptor, error); } }
		}
		pending.clear();
	};
	return { push, flush };
}
