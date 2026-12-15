import type { CodeStyleError, SourceRef, TargetDescriptor } from '../../contracts/targets';
import type { SourceSelection } from '../../contracts/sourceProvider';
import { keyOfPath } from '../../core/identity';
import { assertSavedCanonical } from '../../core/sourceVersion';
import { filePath, fileUri, type PreparedProjectSources, type TrustedRoots } from '../project/projectSource';

type Candidate = ReturnType<PreparedProjectSources['resolve']>;

/** Принимаем объекты одного описания дерева после заключительной проверки их конфигурации. */
export function metadataTargets(selection: SourceSelection, selectedKeys: ReadonlySet<string> | undefined,
	trusted: TrustedRoots, versions: ReadonlyMap<string, string> | undefined, targets: TargetDescriptor[], errors: CodeStyleError[]) {
	const targetKeys = selection.targetKeys && new Set(selection.targetKeys);
	const fileKeys = selection.files && new Set(selection.files.map(uri => filePath(uri)).filter(file => file !== undefined).map(keyOfPath));
	const pending = new Map<string, { source: SourceRef; configuration: Candidate; descriptors: Map<string, TargetDescriptor> }>();
	const fail = ({ projectKey, sourceKey, targetKey }: TargetDescriptor, error: unknown) => {
		errors.push({ code: 'metadataTargetFailed', message: String(error), targetKey, sourceKey, projectKey });
	};
	const version = async (candidate: Candidate, source: SourceRef) => {
		const saved = !versions && fileUri(candidate.key);
		if (saved) { assertSavedCanonical(saved); }
		const actual = await candidate.ensureSafeFile(source, trusted);
		if (saved) { assertSavedCanonical(saved); }
		const revision = versions ? versions.get(candidate.key) : actual;
		if (!revision) { throw new Error('Файл отсутствовал при построении дерева метаданных.'); }
		return revision;
	};
	const push = async (descriptor: TargetDescriptor, target: Candidate, configuration = target) => {
		if ((selectedKeys && !selectedKeys.has(descriptor.sourceKey)) || selection.allowsTarget?.(descriptor) === false) { return; }
		if ((fileKeys || targetKeys) && !fileKeys?.has(target.key) && !targetKeys?.has(descriptor.targetKey)) { return; }
		try {
			const source = target.source;
			if (!source || descriptor.sourceKey !== source.key) {
				throw new Error('metadata-цель больше не принадлежит своему источнику.');
			}
			if (configuration.file !== source.entry && configuration.key !== keyOfPath(source.entry)) {
				throw new Error('Конфигурация не принадлежит выбранному источнику.');
			}
			let group = pending.get(source.key);
			const previous = group?.descriptors.get(target.key);
			const targetVersion = configuration.key === target.key ? undefined :
				previous?.metadata?.targetVersion ?? await version(target, source);
			if (!group) { pending.set(source.key, group = { source, configuration, descriptors: new Map() }); }
			group.descriptors.set(target.key, { ...descriptor, metadata: { ...descriptor.metadata!, targetVersion } });
		} catch (error) { fail(descriptor, error); }
	};
	const flush = async () => {
		for (const { source, configuration, descriptors } of pending.values()) {
			try {
				const configurationVersion = await version(configuration, source);
				for (const descriptor of descriptors.values()) {
					const metadata = descriptor.metadata!;
					targets.push({ ...descriptor, metadata: { ...metadata, configurationVersion,
						targetVersion: metadata.targetVersion ?? configurationVersion } });
				}
			} catch (error) { for (const descriptor of descriptors.values()) { fail(descriptor, error); } }
		}
		pending.clear();
	};
	return { push, flush };
}
