import * as path from 'node:path';
import { objectFile } from '../../../../../shared/objectPaths';
import { keyOfPath } from '../../../core/identity';
import type { SourceRef } from '../../../contracts/targets';
import type { FileVersion } from '../../../contracts/inputs';
import type { Survey } from '../../freshness/inputs';
import { groupOf } from '../../freshness/inputGroups';
import { fileUri } from '../../project/projectSource';
import { withoutMissingDefinitions, type QueryLayer } from './queryMetadataDto';

export type DefinitionInputs = ReadonlyMap<string, string | null>;

export function sameInputs(inputs: DefinitionInputs, survey: Survey, root: SourceRef) {
	for (const [key, version] of inputs) {
		if ((survey.versions.get(key) ?? null) !== version || version === null && !survey.includes(root.root, key)) { return false; }
	}
	return true;
}

export async function registerInputs(inputs: DefinitionInputs, fileVersion: FileVersion) {
	const group = groupOf(fileVersion);
	for (const [key, value] of inputs) {
		const uri = fileUri(key);
		const file = group?.inputs?.known(uri, value);
		if (file) { group!.add(uri); }
		if (file?.value !== undefined) { continue; }
		try { await (file ? file.version : fileVersion(uri)); }
		catch (error) { if (value !== null || (error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
	}
}

function definitionFile(root: SourceRef, { kind, name }: QueryLayer['definitions'][number]) {
	const platformKind = kind === 'definedType' ? 'ОпределяемыйТип' : 'ПланВидовХарактеристик';
	return path.join(root.root, objectFile(root.format, platformKind, name)!);
}

export function fieldInputs(inputs: DefinitionInputs, root: SourceRef, definitions: QueryLayer['definitions']) {
	const selected = new Map<string, string | null>();
	for (const definition of definitions) {
		const key = keyOfPath(definitionFile(root, definition));
		const version = inputs.get(key);
		if (version !== undefined) { selected.set(key, version); }
	}
	return selected;
}

export function definitionInputs(root: SourceRef, survey: Survey, layer: QueryLayer) {
	const inputs = new Map<string, string | null>();
	const missing = new Set<string>();
	let covered = true;
	for (const definition of layer.definitions) {
		const file = definitionFile(root, definition);
		const key = keyOfPath(file);
		const version = survey.versions.get(key) ?? null;
		if (version === null && !survey.includes(root.root, file)) { covered = false; }
		else { inputs.set(key, version); }
		if (version === null) { missing.add(('cfg:' + definition.kind + '.' + definition.name).toLowerCase()); }
	}
	return { inputs, covered, layer: missing.size ? withoutMissingDefinitions(layer, missing) : layer, missing: layer.complete && !!missing.size };
}
