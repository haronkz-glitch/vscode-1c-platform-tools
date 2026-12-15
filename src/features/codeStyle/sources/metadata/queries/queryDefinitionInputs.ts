import * as path from 'node:path';
import { objectFile } from '../../../../../shared/objectPaths';
import type { FileVersion } from '../../../contracts/inputs';
import type { ProjectRef } from '../../../contracts/targets';
import { persistedVersion } from '../../../core/sourceVersion';
import { ensureOwnedUri, fileUri, sameFile } from '../../project/projectSource';
import type { Composition } from '../composition/metadataComposition';
import { stale } from '../metadataInventory';
import { withoutMissingDefinitions, type QueryLayer } from './queryMetadataDto';

export type DefinitionInputs = ReadonlyMap<string, string | null>;

async function optionalVersion(uri: string, version: FileVersion): Promise<string | null> {
	try { return await version(uri); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
		return null;
	}
}

export async function currentInputs(inputs: DefinitionInputs): Promise<DefinitionInputs> {
	return new Map(await Promise.all([...inputs.keys()].map(async uri => [uri, await persistedVersion(uri, false, true)] as const)));
}

export function sameInputs(expected: DefinitionInputs, actual: DefinitionInputs): boolean {
	for (const [uri, version] of expected) {
		if (actual.get(uri) !== version) { return false; }
	}
	return true;
}

export async function registerInputs(inputs: DefinitionInputs, fileVersion: FileVersion): Promise<void> {
	await Promise.all([...inputs].map(async ([uri, version]) => {
		if (await optionalVersion(uri, fileVersion) !== version || await persistedVersion(uri, false, true) !== version) { stale(); }
	}));
}

export async function definitionInputs(project: ProjectRef, snapshot: Pick<Composition, 'roots' | 'layers'>,
	layer: QueryLayer, known?: DefinitionInputs) {
	const inputs = new Map<string, string | null>();
	const missing = new Set<string>();
	for (const { kind, name } of layer.definitions) {
		const type = kind === 'definedType' ? 'DefinedType' : 'ChartOfCharacteristicTypes';
		const platformKind = kind === 'definedType' ? 'ОпределяемыйТип' : 'ПланВидовХарактеристик';
		const candidates = snapshot.layers.get((type + '.' + name).toLowerCase()) ?? [];
		let found = false;
		for (const root of snapshot.roots) {
			const candidate = candidates.find(item => item.target.sourceKey === root.key)?.target;
			const file = path.join(root.root, objectFile(root.format, platformKind, candidate?.name ?? name)!);
			if (candidate && (!candidate.metadata || !sameFile(file, candidate.metadata.objectFile))) { stale(); }
			const uri = fileUri(file);
			const before = known?.get(uri);
			const version = before === undefined ? candidate?.metadata?.targetVersion ?? null : before;
			if (await optionalVersion(uri, pathUri => ensureOwnedUri(project, pathUri, root.key)) !== version) { stale(); }
			inputs.set(uri, version);
			found ||= version !== null;
		}
		if (!found) { missing.add(`cfg:${kind}.${name}`.toLowerCase()); }
	}
	// При обновлении сверяем и прежние пути, даже если новая схема больше на них не ссылается.
	const expected = known ? new Map([...known, ...inputs]) : inputs;
	if (expected.size && !sameInputs(expected, await currentInputs(expected))) { stale(); }
	return { inputs, layer: missing.size ? withoutMissingDefinitions(layer, missing) : layer, missing: missing.size > 0 };
}
