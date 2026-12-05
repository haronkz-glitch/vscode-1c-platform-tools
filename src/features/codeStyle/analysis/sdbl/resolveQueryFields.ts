import type { QueryColumns, QueryFieldBinding, QuerySourceAccess } from './sourceResolutionTypes';
import type { QueryIdentifier, QueryName } from './types';

export type PossibleSourceIds = readonly number[] | null;

export interface Source {
	readonly access: QuerySourceAccess;
	readonly qualifier: readonly string[];
	readonly columns?: QueryColumns;
	readonly columnNames?: ReadonlySet<string>;
	readonly metadataFields?: ReadonlyMap<string, QueryTableField | null>;
}

export interface Visibility {
	readonly sources: readonly Source[];
	readonly outer?: Visibility;
	/** Внешняя область для проверки зависимостей там, где поля разрешаются изолированно. */
	readonly inherited?: Visibility;
	readonly branchSources?: readonly Source[];
}

export function normalize(identifier: QueryIdentifier): string {
	return identifier.text.toLowerCase();
}

export function sourceQualifier(source: QuerySourceAccess['source']): readonly QueryIdentifier[] {
	if (source.alias) { return [source.alias]; }
	switch (source.kind) {
		case 'table': case 'virtual-table': return source.name.segments;
		case 'parameter': return [source.parameter.name];
		case 'subquery': return [];
	}
}

export function bindField(field: QueryName, visible: Visibility): {
	readonly binding: QueryFieldBinding;
	readonly possibleSourceIds: PossibleSourceIds;
	readonly uncertainOuter: boolean;
} {
	const path = field.segments.map(normalize);
	let source: Source | undefined;
	let candidates: readonly Source[] = [];
	let width = 0;
	let hiddenQualifier = false;
	let inherited: Visibility | undefined;
	if (path.length > 1) {
		for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
			const match = findQualifier(path, scope.sources, false);
			if (match.width > 0) {
				width = match.width;
				candidates = match.sources.filter(entry => canProvide(entry, path[width]));
				if (match.sources.length === 1) { source = candidates[0]; }
				break;
			}
			if (scope.branchSources && findQualifier(path, scope.branchSources, false).width > 0) { hiddenQualifier = true; }
			inherited = scope.inherited;
		}
	}
	const uncertainOuter = inherited !== undefined && canReferenceInheritedSource(path, inherited);
	if (width === 0 && !hiddenQualifier) {
		const local = visible.sources.filter(entry => canProvide(entry, path[0]));
		if (local.length === 1 && (visible.sources.length === 1 || local[0].columnNames?.has(path[0]))) {
			source = local[0];
		} else {
			candidates = unqualifiedCandidates(path[0], visible, local);
		}
	}
	if (source) {
		const sourceId = source.access.id;
		const kind = field.segments.length === width + 1 ? 'direct' : 'dereference';
		const column = source.metadataFields?.get(path[width]);
		return { binding: { field, kind, sourceId, name: field.segments[width], ...(column && { column }) },
			possibleSourceIds: [sourceId], uncertainOuter };
	}
	const possibleSourceIds = candidates.length ? candidates.map(entry => entry.access.id) : null;
	return { binding: { field, kind: 'unknown' }, possibleSourceIds, uncertainOuter };
}

function unqualifiedCandidates(name: string, visible: Visibility, local: readonly Source[]): readonly Source[] {
	const enclosing = visible.outer ?? visible.inherited;
	if (!enclosing || local.some(entry => entry.columnNames?.has(name))) { return local; }
	const candidates = [...local];
	for (let scope: Visibility | undefined = enclosing; scope; scope = scope.outer ?? scope.inherited) {
		const matches = scope.sources.filter(entry => canProvide(entry, name));
		candidates.push(...matches);
		if (matches.some(entry => entry.columnNames?.has(name))) { break; }
	}
	return candidates;
}

function canReferenceInheritedSource(path: readonly string[], inherited: Visibility): boolean {
	for (let scope: Visibility | undefined = inherited; scope; scope = scope.outer ?? scope.inherited) {
		const match = findQualifier(path, scope.sources, false);
		if (match.width > 0) { return match.sources.some(entry => canProvide(entry, path[match.width])); }
	}
	return false;
}

function canProvide(source: Source, name: string): boolean {
	return !source.columns?.complete || source.columnNames?.has(name) === true;
}

function findQualifier(path: readonly string[], sources: readonly Source[], exact: boolean): {
	readonly sources: readonly Source[];
	readonly width: number;
} {
	const matches: Source[] = [];
	let width = 0;
	for (const entry of sources) {
		const qualifier = entry.qualifier;
		if (qualifier.length === 0 || qualifier.length < width) { continue; }
		if (exact ? qualifier.length !== path.length : qualifier.length >= path.length) { continue; }
		if (!qualifier.every((part, index) => part === path[index])) { continue; }
		if (qualifier.length > width) { matches.length = 0; }
		matches.push(entry);
		width = qualifier.length;
	}
	return { sources: matches, width };
}

export function wildcardSources(qualifier: QueryName | undefined, sources: readonly Source[]): readonly Source[] {
	if (!qualifier) { return sources; }
	const match = findQualifier(qualifier.segments.map(normalize), sources, true);
	return match.sources.length === 1 ? match.sources : [];
}

export function wildcardDependencies(qualifier: QueryName | undefined, visible: Visibility): PossibleSourceIds {
	if (!qualifier) { return visible.sources.map(source => source.access.id); }
	const path = qualifier.segments.map(normalize);
	for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
		const match = findQualifier(path, scope.sources, true);
		if (match.width > 0) { return match.sources.map(source => source.access.id); }
	}
	return null;
}
import type { QueryTableField } from './queryTableSchema';
