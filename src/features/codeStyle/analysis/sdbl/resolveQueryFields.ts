import { followQueryPath, schemaField, type QueryPath, type QueryPathProof } from './queryFieldPath';
import type { QueryMetadata } from './queryMetadata';
import type { QueryGuard } from './queryTypeRestrictions';
import type { QueryTableField, QueryTableSchema } from './queryTableSchema';
import type {
	QueryColumnDetail, QueryColumns, QueryFieldBinding, QueryNameCandidate, QueryNameProblem, QueryNameSection, QuerySourceAccess,
} from './sourceResolutionTypes';
import type { QueryBranch, QueryIdentifier, QueryName, QuerySource } from './types';

export type PossibleSourceIds = readonly number[] | null;

export interface Source {
	readonly access: QuerySourceAccess;
	readonly qualifier: readonly string[];
	readonly columns?: QueryColumns;
	readonly columnNames?: Pick<ReadonlySet<string>, 'has'>;
	readonly metadataFields?: ReadonlyMap<string, QueryTableField | null>;
	readonly nestedSchema?: QueryTableSchema;
	readonly pathPrefix?: readonly string[];
}

export interface Visibility {
	readonly sources: readonly Source[];
	readonly outer?: Visibility;
	/** Внешняя область для проверки зависимостей там, где поля разрешаются изолированно. */
	readonly inherited?: Visibility;
	readonly branchSources?: readonly Source[];
	readonly section?: QueryNameSection;
	readonly branch?: QueryBranch;
	readonly join?: Extract<QuerySource, { kind: 'join' }>;
	readonly guards?: readonly QueryGuard[];
	readonly nested?: boolean;
	readonly uncertainSources?: boolean;
}

export type NameProblem = Omit<Extract<QueryNameProblem, { kind: 'ambiguous' }>, 'range' | 'displayName' | 'section'> |
	{ readonly kind: 'not-found' | 'indeterminate' };

export interface FieldResolution {
	readonly binding: QueryFieldBinding;
	readonly possibleSourceIds: PossibleSourceIds;
	readonly uncertainOuter: boolean;
	readonly problem?: NameProblem;
	readonly proof?: QueryPathProof;
	readonly unresolvedPath?: boolean;
	readonly basis?: { readonly source: Source; readonly width: number; readonly root: QueryPathProof; readonly path?: QueryPath };
}

export type QueryDirectBindings = WeakMap<QueryName, Map<string, Promise<FieldResolution>>>;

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

export async function bindField(field: QueryName, visible: Visibility, metadata?: QueryMetadata, terminalType = true): Promise<FieldResolution> {
	const path = field.segments.map(normalize);
	const shared = metadata?.directBindings;
	if (shared && (path.length === 1 || visible.sources.some(source => source.qualifier.length === path.length - 1 &&
		source.qualifier.every((name, i) => name === path[i])))) {
		const signature = directScopeSignature(visible);
		if (signature) {
			let bindings = shared.get(field);
			if (!bindings) { bindings = new Map(); shared.set(field, bindings); }
			const cached = bindings.get(signature);
			if (cached) { return rebaseDirectField(await cached, visible, path); }
			const pending = resolveField(field, path, visible, metadata, terminalType);
			bindings.set(signature, pending);
			return pending;
		}
	}
	return resolveField(field, path, visible, metadata, terminalType);
}

function directScopeSignature(visible: Visibility): string | undefined {
	const scopes: number[][] = [];
	for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
		// Computed columns can carry deferred values from this projection.
		if (scope.sources.some(source => source.columns?.details?.length)) { return undefined; }
		scopes.push(scope.sources.map(source => source.access.id));
	}
	return JSON.stringify([visible.section, scopes, visible.branchSources?.map(source => source.access.id),
		visible.inherited?.sources.map(source => source.access.id), visible.nested, visible.uncertainSources]);
}

function rebaseDirectField(resolved: FieldResolution, visible: Visibility, path: readonly string[]): FieldResolution {
	if (resolved.binding.kind === 'unknown') { return resolved; }
	const { sourceId } = resolved.binding;
	for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
		const source = scope.sources.find(value => value.access.id === sourceId);
		if (!source) { continue; }
		const name = path[path.length - 1];
		const column = source.metadataFields?.get(name);
		const proof = sourceField(source, name);
		const { column: previous, ...binding } = resolved.binding;
		if (!previous && !column && !resolved.basis && !resolved.proof) { return resolved; }
		return { ...resolved, binding: { ...binding, ...(column && { column }) },
			...(resolved.proof && { proof }), ...(resolved.basis && { basis: { ...resolved.basis, source, root: proof } }) };
	}
	return resolved;
}

async function resolveField(field: QueryName, path: readonly string[], visible: Visibility, metadata?: QueryMetadata,
	terminalType = true): Promise<FieldResolution> {
	let source: Source | undefined;
	let candidates: readonly Source[] = [];
	let width = 0;
	let hiddenQualifier = false;
	let inherited: Visibility | undefined;
	let proof: QueryPathProof | undefined;
	let root: QueryPathProof | undefined;
	let dereferenced: QueryPath | undefined;
	let lexicalScope: Visibility | undefined;
	let qualifiedAlternatives: readonly Source[] = [];
	if (path.length > 1) {
		for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
			const match = findQualifier(path, scope.sources, false);
			if (match.width > 0) {
				width = match.width;
				candidates = match.sources.filter(entry => canProvide(entry, path[width]));
				if (match.sources.length > 1) {
					// Повтор декларации псевдонима — отдельная ошибка платформы.
					return unknown(field, candidates, false, 'indeterminate');
				}
				source = candidates[0];
				const competitors = source ? scope.sources.filter(entry => canProvide(entry, path[0])) : [];
				if (source && metadata) {
					root = proof = sourceField(source, path[width]);
					if (path.length > width + 1) { proof = dereferenced = await followQueryPath(proof, path.slice(width + 1), metadata, terminalType); }
					if (proof.state === 'impossible') { return { ...unknown(field, [], false, 'not-found'),
						...(root.state === 'confirmed' && !competitors.length && { basis: { source, width, root, path: dereferenced } }) }; }
				}
				if (source) {
					const confirmed = confirmedSources(competitors, scope.sources, path[0]);
					const first = field.segments.slice(0, 1).map(part => part.text);
					if ((proof?.state === 'confirmed' || (!metadata && hasColumn(source, path[width]) && path.length === width + 1)) &&
						confirmed.length) {
						// Платформа проверяет хвост квалификатора, а для конкурирующего поля достаточно начала пути.
						return {
							...unknown(field, [source, ...competitors], false, 'indeterminate'),
							problem: { kind: 'ambiguous', reason: 'qualifier-field-conflict', candidates: [
								nameCandidate(source, 'qualified', field.segments.slice(width).map(part => part.text)),
								...confirmed.map(entry => nameCandidate(entry, 'unqualified', first)),
							] },
						};
					}
					if (metadata) { qualifiedAlternatives = competitors; }
				}
				break;
			}
			if (scope.branchSources && findQualifier(path, scope.branchSources, false).width > 0) { hiddenQualifier = true; }
			inherited = scope.inherited;
			if (metadata && !hiddenQualifier) {
				const roots = scope.sources.filter(entry => canProvide(entry, path[0]));
				if (roots.length) { lexicalScope = scope; break; }
			}
		}
	}
	const uncertainOuter = (inherited !== undefined && canReferenceInheritedSource(path, inherited)) ||
		(lexicalScope?.outer !== undefined && !lexicalScope.sources.some(entry => sourceField(entry, path[0]).state === 'confirmed') &&
			canReferenceInheritedSource(path, lexicalScope.outer));
	if (width === 0 && !hiddenQualifier) {
		let local: readonly Source[] = [];
		let confirmed: readonly Source[] = [];
		if (metadata) {
			for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
				const roots = scope.sources.filter(entry => canProvide(entry, path[0]));
				if (scope === visible) { local = roots; }
				if (!roots.length) { continue; }
				candidates = roots;
				root = proof = sourceField(roots[0], path[0]);
				if (path.length > 1) { proof = dereferenced = await followQueryPath(proof, path.slice(1), metadata, terminalType); }
				if (proof.state === 'impossible') { return { ...unknown(field, [], uncertainOuter, 'not-found'),
					...(roots.length === 1 && !uncertainOuter && root.state === 'confirmed' &&
						{ basis: { source: roots[0], width, root, path: dereferenced } }) }; }
				if (path.length === 1 || proof.state === 'confirmed') {
					confirmed = confirmedSources(roots, scope.sources, path[0]);
				}
				break;
			}
		} else {
			local = visible.sources.filter(entry => canProvide(entry, path[0]));
			confirmed = path.length === 1 ? confirmedUnqualifiedSources(path[0], visible) : [];
		}
		if (confirmed.length > 1) {
			return {
				...unknown(field, metadata ? candidates : unqualifiedCandidates(path[0], visible, local), uncertainOuter, 'indeterminate'),
				problem: { kind: 'ambiguous', reason: 'multiple-field-sources', candidates: confirmed.map(entry =>
					nameCandidate(entry, visible.nested ? 'nested-field' : 'unqualified',
						field.segments.slice(0, entry === candidates[0] ? undefined : 1).map(part => part.text))) },
			};
		}
		if (metadata) {
			if (!visible.uncertainSources && candidates.length === 1 && (confirmed.length === 1 ||
				(local.length === 1 && visible.sources.length === 1 && !sourceField(local[0], path[0]).nested))) {
				source = candidates[0];
			} else if (confirmed.length === 0 && candidates.length && !lexicalScope) {
				candidates = unqualifiedCandidates(path[0], visible, local);
			}
		} else if (local.length === 1 && (visible.sources.length === 1 || local[0].columnNames?.has(path[0]))) {
			source = local[0];
		} else {
			candidates = unqualifiedCandidates(path[0], visible, local);
			if (candidates.length === 1 && confirmed[0] === candidates[0]) { source = candidates[0]; }
		}
	}
	if (source) {
		const sourceId = source.access.id;
		const kind = field.segments.length === width + 1 ? 'direct' : 'dereference';
		const column = source.metadataFields?.get(path[width]);
		const uncertain = proof ? proof.state === 'possible' || qualifiedAlternatives.length > 0 : !hasColumn(source, path[width]);
		// Старые потребители используют консервативную квалификацию при недоступной схеме соседнего источника.
		const confirmedBasis = root?.state === 'confirmed' && qualifiedAlternatives.length === 0 && !uncertainOuter;
		return { binding: { field, kind, sourceId, name: field.segments[width], ...(column && { column }) }, proof,
			...(kind === 'dereference' && !confirmedBasis && uncertain && { unresolvedPath: true }),
			...(confirmedBasis && root &&
				{ basis: { source, width, root, path: dereferenced } }),
			possibleSourceIds: [...new Set([sourceId, ...qualifiedAlternatives.map(entry => entry.access.id)])], uncertainOuter,
			...(uncertain && { problem: { kind: 'indeterminate' as const } }) };
	}
	const result = unknown(field, candidates, uncertainOuter, candidates.length || uncertainOuter || visible.uncertainSources ? 'indeterminate' : 'not-found');
	return result.problem?.kind === 'indeterminate' && path.length > width + 1 ? { ...result, unresolvedPath: true } : result;
}

function sourceField(source: Source, name: string): QueryPathProof {
	const schema = source.nestedSchema ?? source.access.schema;
	if (schema && !source.nestedSchema) {
		const column = source.metadataFields?.get(name);
		if (schema.nestedTables?.length) { return schemaField(schema, name); }
		if (column) { return { state: 'confirmed', type: column.type, field: column, schema, name: column.name, nameEn: column.nameEn }; }
		if (column === null) { return { state: 'possible' }; }
	}
	const detail = findColumnDetail(source.columns, name);
	const field = source.metadataFields?.get(name) ?? undefined;
	if (detail || hasColumn(source, name)) { return { state: 'confirmed', field, schema, type: detail?.type ?? field?.type,
		column: detail, valueType: detail?.valueType, origins: detail?.origins,
		name: detail?.name ?? field?.name, nameEn: detail?.nameEn ?? field?.nameEn }; }
	return { state: canProvide(source, name) ? 'possible' : 'impossible' };
}

export function findColumnDetail(columns: QueryColumns | undefined, name: string): QueryColumnDetail | undefined {
	return columns?.details?.find(column => column.name.toLowerCase() === name)
		?? columns?.details?.find(column => column.nameEn?.toLowerCase() === name);
}

function unknown(field: QueryName, candidates: readonly Source[], uncertainOuter: boolean,
	kind: 'not-found' | 'indeterminate'): FieldResolution {
	return {
		binding: { field, kind: 'unknown' },
		possibleSourceIds: candidates.length ? [...new Set(candidates.map(entry => entry.access.id))] : null,
		uncertainOuter,
		problem: { kind },
	};
}

function confirmedUnqualifiedSources(name: string, visible: Visibility): readonly Source[] {
	for (let scope: Visibility | undefined = visible; scope; scope = scope.outer) {
		const confirmed = confirmedSources(scope.sources, scope.sources, name);
		if (confirmed.length || scope.sources.some(entry => canProvide(entry, name))) { return confirmed; }
	}
	return [];
}

function confirmedSources(candidates: readonly Source[], scope: readonly Source[], name: string): readonly Source[] {
	const used = new Set<string>();
	const repeated = new Set<string>();
	for (const source of scope) {
		const key = source.qualifier.join('.');
		if (used.has(key)) { repeated.add(key); }
		used.add(key);
	}
	return candidates.filter(source => !repeated.has(source.qualifier.join('.')) &&
		(source.qualifier.length > 0 || source.access.source.kind !== 'subquery') &&
		sourceField(source, name).state === 'confirmed');
}

function hasColumn(source: Source, name: string): boolean {
	return source.columnNames?.has(name) === true && source.metadataFields?.get(name) !== null;
}

function nameCandidate(source: Source, interpretation: QueryNameCandidate['interpretation'], fieldPath: readonly string[]): QueryNameCandidate {
	const origin = source.access.source;
	const qualifier = sourceQualifier(origin).map(part => part.text);
	const range = origin.alias?.range ?? source.columns?.details?.find(column =>
		column.name.toLowerCase() === fieldPath[0]?.toLowerCase())?.declarationRange;
	return {
		interpretation, sourceId: source.access.id, sourceLabel: qualifier.join('.') || 'Вложенный запрос', fieldPath,
		...(interpretation === 'qualified' && { qualifier, qualifierKind: origin.alias ? 'explicit-alias' : 'source-name' }),
		...(range && { declarationRange: range }),
	};
}

function unqualifiedCandidates(name: string, visible: Visibility, local: readonly Source[]): readonly Source[] {
	const enclosing = visible.outer ?? visible.inherited;
	if (!enclosing || local.some(entry => hasColumn(entry, name))) { return local; }
	const candidates = [...local];
	for (let scope: Visibility | undefined = enclosing; scope; scope = scope.outer ?? scope.inherited) {
		const matches = scope.sources.filter(entry => canProvide(entry, name));
		candidates.push(...matches);
		if (matches.some(entry => hasColumn(entry, name))) { break; }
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
	return !source.columns?.complete || source.columnNames?.has(name) === true ||
		(!source.nestedSchema && source.access.schema?.kind === 'main' && source.access.schema.nestedTablesComplete !== true) ||
		(!source.nestedSchema && source.access.schema?.nestedTables?.some(table =>
			table.name.split('.').at(-1)?.toLowerCase() === name || table.nameEn?.split('.').at(-1)?.toLowerCase() === name) === true);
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
