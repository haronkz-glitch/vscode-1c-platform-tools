import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CancellationToken } from 'vscode';
import type { FileVersion } from '../../contracts/inputs';
import type { MetadataDimensionStorage, MetadataIndexDeclaration, MetadataStorageProperties, MetadataStorageReadResult,
	MetadataStorageSelection } from '../../contracts/metadata';
import type { ProjectRef } from '../../contracts/targets';
import { metadataIdentifier, propertyChecks } from '../../core/metadata/metadataPropertySelection';
import { checkCancellation, SourceDataError } from '../../core/sourceError';
import { assertSavedCanonical, persistedVersion } from '../../core/sourceVersion';
import { sourceInputs, stale } from '../freshness/inputs';
import { fileUri, sameFile } from '../project/sourcePaths';
import { storageIndexFileOf } from '../project/metadataFilePaths';
import { objectFileInDirectory } from '../project/objectFileInDirectory';
import type { MetadataGroup } from './composition/metadataComposition';
import { matchesOriginal, ownership } from './composition/metadataLayers';
import type { MetadataReadCache } from './metadataReadCache';
import { metadataSource } from './metadataInventory';
import { readIndexSnapshot, readMasterSnapshot } from './metadataStorageXml';

const unavailable = { status: 'skipped', reason: 'Не подтверждён самостоятельный локальный регистр.' } as const;
const incomplete = { key: 'register-storage-incomplete', reason: 'Не подтверждены отдельные сведения о структуре хранения регистра.' };
type Kind = MetadataStorageProperties['kind'];
type IndexSnapshot = NonNullable<MetadataStorageProperties['additionalIndexes']>;

export function storageKind(value: string | undefined): value is Kind {
	return value === 'AccumulationRegister' || value === 'InformationRegister';
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string => typeof value === 'string' && metadataIdentifier.test(value);
function dimensionsOf(raw: unknown, check: () => void): readonly Record<string, unknown>[] | undefined {
	if (!Array.isArray(raw)) { return; }
	const names = new Set<string>();
	for (const item of raw) {
		check();
		if (!record(item) || !identifier(item.name) || names.has(item.name.toLowerCase())) { return; }
		names.add(item.name.toLowerCase());
	}
	return raw;
}
function indexing(value: unknown): MetadataDimensionStorage['indexing'] {
	return value === 'INDEX' || value === 'DONT_INDEX' || value === 'INDEX_WITH_ADDITIONAL_ORDER' ? value : undefined;
}
function registerProjection(raw: unknown, selected: NonNullable<MetadataStorageSelection['register']>) {
	const result: Record<string, unknown> = {};
	for (const field of selected) {
		const value = record(raw) ? raw[field] : undefined;
		if (field === 'registerType' ? value === 'BALANCE' || value === 'TURNOVERS' : propertyChecks[`register.${field}`](value)) {
			result[field] = value;
		}
	}
	return result as NonNullable<MetadataStorageProperties['register']>;
}

function recoverable(error: unknown): boolean {
	// Do not turn freshness, dirty-source or cancellation failures into a current partial result.
	return error instanceof SourceDataError ? error.code === 'sourceReadFailed' || error.code === 'unsupportedSource' :
		typeof (error as NodeJS.ErrnoException | undefined)?.code === 'string';
}

/** Reuse the existing metadata cache; section snapshots are independent of caller selections. */
async function supplement<T>(reads: MetadataReadCache, project: ProjectRef, sourceKey: string, owner: string, ownerUri: string,
	ownerVersion: string, file: string, section: string, fileVersion: FileVersion, token: CancellationToken, currentProject: () => void,
	revision: number, extra: readonly unknown[], parse: (text: string, check: () => void) => T, absent: T | undefined): Promise<T | undefined> {
	const uri = fileUri(file);
	const inputs = sourceInputs(project);
	try {
		const resolvedOwner = inputs.resolve(ownerUri);
		resolvedOwner.admit(sourceKey);
		if (!sameFile(resolvedOwner.file, owner)) { return undefined; }
		if (owner !== file) { inputs.resolve(uri).admit(sourceKey); }
	}
	catch (error) {
		if (error instanceof SourceDataError && !recoverable(error)) { throw error; }
		return undefined;
	}
	const observed = reads.files(owner === file ? [owner] : [owner, file]);
	const current = () => {
		currentProject();
		observed.current();
		assertSavedCanonical(ownerUri);
		assertSavedCanonical(uri);
	};
	current();
	checkCancellation(token);
	// FileVersion records the dependency even when TargetInputs reports ENOENT.
	let version: string | null;
	try {
		if (owner === file) { version = ownerVersion; }
		else {
			try { version = await fileVersion(uri); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
				version = null;
			}
		}
	} catch (error) {
		if (!recoverable(error)) { throw error; }
		current();
		checkCancellation(token);
		return undefined;
	}
	const verifiedVersion = async (uri: string, required: boolean): Promise<string | null | undefined> => {
		try {
			const actual = await persistedVersion(uri, false, true);
			if (required && actual === null) { stale(); }
			return actual;
		}
		catch (error) {
			if (error instanceof SourceDataError && !recoverable(error)) { throw error; }
			// An unreadable file is not a checked absence.
			return undefined;
		}
	};
	const assertVersion = async () => {
		current();
		const before = await verifiedVersion(ownerUri, true);
		const sidecar = owner === file ? before : await verifiedVersion(uri, false);
		current();
		if (before === undefined || sidecar === undefined) { return false; }
		if (before !== ownerVersion || sidecar !== version) { stale(); }
		return true;
	};
	if (!await assertVersion()) { return undefined; }
	const value = await reads.cached([project.key, project.root, sourceKey, ownerUri, section],
		[ownerVersion, version, observed.stamp, ...extra], [revision], token, current, async active => {
			checkCancellation(active);
			if (!await assertVersion()) { return undefined; }
			let result: T | undefined;
			if (version === null) { result = absent; }
			else {
				try {
					const text = await fs.readFile(file, 'utf8');
					checkCancellation(active);
					result = parse(text, () => checkCancellation(active));
				} catch (error) {
					if (!recoverable(error)) { throw error; }
					result = undefined;
				}
			}
			if (!await assertVersion()) { return undefined; }
			checkCancellation(active);
			return result;
		}, result => result !== undefined);
	if (!await assertVersion()) { return undefined; }
	checkCancellation(token);
	return value;
}

export async function metadataStorageStructure(reads: MetadataReadCache, project: ProjectRef, group: MetadataGroup,
	selection: MetadataStorageSelection, fileVersion: FileVersion, token: CancellationToken, revision: number, currentProject: () => void): Promise<MetadataStorageReadResult> {
	const { object } = group;
	const layer = group.layers[0];
	const kind = object.kind;
	if (!storageKind(kind) || group.ownerStatus !== 'known' || group.layers.length !== 1) { return unavailable; }
	const { item, properties: dto, version } = layer;
	const source = metadataSource(project, item.target);
	const owner = item.target.metadata?.objectFile;
	const belonging = ownership(dto, kind, item.target.metadata?.targetVersion === version ? item.target.objectBelonging : undefined);
	if (!source || !owner || item.target.metadata?.schemaSupported === false || !identifier(object.name) || !belonging.own ||
		source.kind === 'extension' && !belonging.explicit || !matchesOriginal(belonging.uuids, []) ||
		dto.internalName !== object.name || typeof dto.kind !== 'string' || dto.kind.toLowerCase() !== kind.toLowerCase() ||
		!sameFile(path.join(source.root, objectFileInDirectory(source.format, kind + 's', object.name)), owner)) { return unavailable; }

	checkCancellation(token);
	let complete = true;
	const selectedDimensions = selection.dimensions;
	let dimensions: MetadataDimensionStorage[] | undefined;
	if (selectedDimensions) {
		if (!selectedDimensions.names.length || !selectedDimensions.fields.length) { dimensions = []; }
		else {
			const all = dimensionsOf(dto.dimensions, () => checkCancellation(token));
			if (!all) { complete = false; }
			else {
				const names = new Set(selectedDimensions.names), fields = new Set(selectedDimensions.fields);
				const matches = all.map((entry, position) => ({ entry, position })).filter(({ entry }) => names.has((entry.name as string).toLowerCase()));
				let masters: ReadonlyMap<string, boolean> | undefined;
				if (matches.length && fields.has('master') && kind === 'InformationRegister') {
					const environment = source.format === 'edt' ? await reads.environment(project, token) : undefined;
					const edtDefault = environment?.runtime.releaseTag === 'v0.8.0-rev.1';
					const current = () => { currentProject(); environment?.current(); };
					masters = await supplement(reads, project, source.key, owner, object.uri, version,
						owner, 'storage-master', fileVersion, token, current, revision, [environment?.stamp, edtDefault],
						(text, check) => readMasterSnapshot(text, source.format, object.name, all.map(entry => entry.name as string), edtDefault, check), undefined);
				}
				dimensions = matches.map(({ entry, position }) => {
					checkCancellation(token);
					const name = entry.name as string;
					const flag = indexing(entry.indexing);
					const master = masters?.get(name.toLowerCase());
					if (fields.has('indexing') && flag === undefined || fields.has('master') && master === undefined) { complete = false; }
					return { name, ...(fields.has('position') && { position }),
						...(fields.has('indexing') && flag !== undefined && { indexing: flag }),
						...(fields.has('master') && master !== undefined && { master }) };
				});
			}
		}
	}
	const register = selection.register && registerProjection(dto.register, selection.register);
	if (register && Object.keys(register).length !== selection.register!.length) { complete = false; }
	let additionalIndexes: IndexSnapshot | undefined;
	if (selection.additionalIndexes) {
		const filter = selection.additionalIndexes.leadingFields;
		if (filter?.length === 0) { additionalIndexes = { declarations: [], complete: true }; }
		else {
			const absent: IndexSnapshot = { declarations: [], complete: true };
			const sidecar = await supplement(reads, project, source.key, owner, object.uri, version,
				storageIndexFileOf(owner, source.format), 'storage-indexes', fileVersion, token, currentProject, revision, [],
				(text, check) => readIndexSnapshot(text, source.format, check), absent);
			const selected = filter && new Set(filter);
			const declarations: MetadataIndexDeclaration[] = [];
			for (const index of sidecar?.declarations ?? []) {
				checkCancellation(token);
				if (!selected || selected.has(index.indexedFields[0].toLowerCase())) { declarations.push(index); }
			}
			additionalIndexes = { declarations, complete: sidecar?.complete === true };
			complete &&= additionalIndexes.complete;
		}
	}
	currentProject();
	checkCancellation(token);
	const properties: MetadataStorageProperties = { kind, internalName: object.name,
		...(dimensions && { dimensions }), ...(register && { register }), ...(additionalIndexes && { additionalIndexes }) };
	return { status: 'ready', object, provenance: group.provenance, properties, complete, ...(!complete && { incomplete }) };
}
