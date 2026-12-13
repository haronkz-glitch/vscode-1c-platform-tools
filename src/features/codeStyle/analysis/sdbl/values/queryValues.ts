import { resolveValueType, unionTypes, valueType } from '../../metadata/resolveTypes';
import type { MetadataValueType } from '../../metadata/valueTypes';
import { followQueryPath, queryLiteralColumnType, queryNullType, queryPathStep, queryPathType, unknownQueryType, type QueryPath } from './queryFieldPath';
import type { QueryMetadata } from '../queryMetadata';
import { findColumnDetail } from './queryColumnIndex';
import { QueryTypeRestrictions, type QueryGuard } from './queryTypeRestrictions';
import type { QueryColumnOrigin, QueryExplicitCast, QueryExpressionBinding, QueryMemberAccess, QueryValueBasis } from './queryValueFacts';
import type { FieldResolution, Source, Visibility } from '../resolution/resolveQueryFields';
import type { QueryCondition } from '../resolution/sourceResolutionTypes';
import type { QueryBranch, QueryExpression, QueryIdentifier, QueryName } from '../syntax/types';

const [nullAlternative] = queryNullType.alternatives;

export class QueryValues {
	readonly bindings = new Map<QueryExpression, QueryExpressionBinding>();
	readonly accesses = new Map<string, QueryMemberAccess>();
	private readonly readers = new Map<QueryExpression, () => Promise<QueryExpressionBinding>>();
	private readonly pending = new Map<QueryExpression, Promise<QueryExpressionBinding>>();
	private readonly keys = new Map<QueryExpression, string>();
	private readonly where = new Map<QueryBranch, QueryCondition>();
	private readonly restrictions: QueryTypeRestrictions;

	constructor(private readonly metadata: QueryMetadata, private readonly checkCancellation: () => void,
		private readonly memberAccesses: boolean, private readonly originsEnabled: boolean) {
		this.restrictions = new QueryTypeRestrictions(metadata, node => this.bindings.get(node)?.key ?? this.keys.get(node), checkCancellation);
	}

	get(expression: QueryExpression): Promise<QueryExpressionBinding | undefined> {
		const ready = this.bindings.get(expression);
		if (ready) { return Promise.resolve(ready); }
		let pending = this.pending.get(expression);
		if (!pending) {
			pending = this.readers.get(expression)?.();
			if (pending) { this.pending.set(expression, pending); }
		}
		return pending ?? Promise.resolve(undefined);
	}

	deferField(expression: QueryName, visible: Visibility, resolution: FieldResolution, typedPath: boolean): void {
		const { basis } = resolution;
		if (basis) {
			const { source, width, root, path } = basis;
			this.keys.set(expression, this.pathKey(source, [...source.pathPrefix ?? [], root.name ?? expression.segments[width].text,
				...path?.steps.map(step => step.name) ?? []]));
		}
		this.readers.set(expression, () => this.field(expression, visible, resolution, typedPath));
	}

	deferDerived(expression: QueryExpression, visible: Visibility): void {
		this.readers.set(expression, () => this.derive(expression, visible));
	}

	setWhere(branch: QueryBranch, condition: QueryCondition | undefined): void {
		if (condition) { this.where.set(branch, condition); }
	}

	async conditionOperand(input: QueryExpressionBinding, condition: QueryExpression): Promise<QueryExpressionBinding> {
		const retained = await this.restrictions.narrow(input.allowedType, input.key, [{ expression: condition }]);
		const binding = { ...input, allowedType: retained.type, narrowing: {
			evidence: [...input.narrowing.evidence, ...retained.narrowing.evidence],
			excluded: [...input.narrowing.excluded, ...retained.narrowing.excluded],
			contradictory: input.narrowing.contradictory || retained.narrowing.contradictory,
		} };
		this.bindings.set(input.expression, binding);
		return binding;
	}

	private async field(expression: QueryName, visible: Visibility, resolution: FieldResolution, typedPath: boolean): Promise<QueryExpressionBinding> {
		const basis = resolution.basis;
		if (!basis) {
			return this.record(expression, visible, this.basis(expression, expression.segments.map(part => part.text)),
				unknownQueryType, undefined, resolution.problem?.kind);
		}
		const { source, width, root } = basis;
		const identifier = expression.segments[width];
		const path = [...source.pathPrefix ?? [], root.name ?? identifier.text];
		const raw = await queryPathType(root, this.metadata);
		const origins = this.originsEnabled ? this.origins(source, path, raw,
			root.origins ?? (root.column && (await this.metadata.columns.read(root.column))?.origins)) : [];
		const head = this.basis(expression, path, source, origins, identifier);
		const initial = this.nullable(raw, source, visible);
		const names = expression.segments.slice(width + 1);
		return names.length && basis.path ? this.path(expression, visible, head, initial, names, typedPath ? basis.path :
			await followQueryPath(root, names.map(field => field.text.toLowerCase()), this.metadata)) :
			this.record(expression, visible, head, initial);
	}

	private async derive(expression: QueryExpression, visible: Visibility): Promise<QueryExpressionBinding> {
		const existing = this.bindings.get(expression);
		if (existing) { return existing; }
		let type = unknownQueryType;
		let base = this.basis(expression, []);
		let cast: QueryExplicitCast | undefined;
		const literal = queryLiteralColumnType(expression);
		if (literal) { type = await resolveValueType(literal); }
		else if (expression.kind === 'group') {
			const inner = await this.get(expression.expression);
			if (inner) { type = inner.type; base = { ...inner, expression, range: expression.range }; cast = inner.explicitCast; }
		} else if (expression.kind === 'cast') {
			const goal = await this.restrictions.target(expression.targetType);
			const inner = this.memberAccesses || this.originsEnabled ? await this.get(expression.value) : undefined;
			const nullable = expression.targetType.typeKind === 'reference' && (!inner?.allowedType.complete ||
				inner.allowedType.alternatives.some(value => !goal.alternatives.some(target => target.key === value.key)));
			type = nullable ? { ...valueType(goal.declaration, [...goal.alternatives, nullAlternative], goal.incomplete), origins: goal.origins } : goal;
			base = { ...base, displayName: `ВЫРАЗИТЬ(${inner?.displayName || '…'} КАК ${expression.targetType.name.segments.map(part => part.text).join('.')})`,
				origins: inner?.origins ?? [], sourceId: inner?.sourceId };
			cast = { expression, type: goal };
		} else if (expression.kind === 'case') {
			const results = await Promise.all([...expression.branches.map(branch => this.get(branch.result)),
				...(expression.otherwise ? [this.get(expression.otherwise)] : [])]);
			const alternatives = results.flatMap(result => result?.allowedType ?? unknownQueryType);
			if (!expression.otherwise) { alternatives.push(queryNullType); }
			type = unionTypes(alternatives);
			base = { ...base, displayName: 'ВЫБОР … КОНЕЦ', origins: results.flatMap(result => result?.origins ?? []) };
		} else if (expression.kind === 'call' && ['естьnull', 'isnull'].includes(expression.name.text.toLowerCase()) && expression.arguments.length === 2) {
			const [first, second] = await Promise.all(expression.arguments.map(argument => this.get(argument)));
			if (first?.allowedType.complete && first.allowedType.alternatives.every(value => value.kind !== 'null')) { type = first.allowedType; }
			else if (first?.allowedType.complete && first.allowedType.alternatives.every(value => value.kind === 'null') && second) { type = second.allowedType; }
			else if (first && second) {
				const selected = first.allowedType.alternatives.filter(value => value.kind !== 'null');
				const fallback = second.allowedType;
				// ЕСТЬNULL converts the replacement to the first argument's type.
				if (fallback.complete && fallback.alternatives.every(value => value.kind === 'null' || selected.some(other => other.key === value.key))) {
					type = unionTypes([valueType(first.type.declaration, selected, first.type.incomplete), fallback]);
				}
			}
			base = { ...base, displayName: expression.name.text + '(…)', origins: [...first?.origins ?? [], ...second?.origins ?? []] };
		}
		return this.record(expression, visible, base, type, cast);
	}

	async dereference(expression: Extract<QueryExpression, { kind: 'dereference' }>, visible: Visibility, typed: boolean): Promise<QueryPath | undefined> {
		const inner = await this.get(expression.value);
		if (!inner || !inner.type.alternatives.length && !inner.type.complete) {
			await this.record(expression, visible, this.basis(expression, expression.fields.map(field => field.text)), unknownQueryType);
			return undefined;
		}
		const start = { state: 'confirmed', valueType: inner.type } as const;
		const names = expression.fields.map(field => field.text.toLowerCase());
		const path = await followQueryPath(start, names, this.metadata, typed);
		const read = async () => this.path(expression, visible, inner, inner.type, expression.fields,
			typed ? path : await followQueryPath(start, names, this.metadata), inner.explicitCast);
		if (typed) { await read(); } else { this.readers.set(expression, read); }
		return path;
	}

	async projectionAlias(expression: QueryName, visible: Visibility, type: MetadataValueType, origins: readonly QueryColumnOrigin[]): Promise<void> {
		await this.record(expression, visible, this.basis(expression, expression.segments.map(part => part.text), undefined, origins), type);
	}

	async expanded(source: Source, field: QueryIdentifier, visible: Visibility): Promise<QueryColumnOrigin> {
		const key = field.text.toLowerCase();
		const column = source.metadataFields?.get(key);
		const declaration = findColumnDetail(source.columns, key, true);
		const detail = declaration && await this.metadata.columns.read(declaration);
		const nested = !column && source.access.schema?.nestedTables?.find(table => table.name.split('.').at(-1)?.toLowerCase() === key);
		const raw = column ? await this.metadata.fieldType(source.access.schema, column) : detail?.valueType ?? (nested ?
			await queryPathType({ state: 'confirmed', nested }, this.metadata) : unknownQueryType);
		const type = this.nullable(raw, source, visible);
		const path = [...source.pathPrefix ?? [], column?.name ?? detail?.name ?? field.text];
		const binding = await this.restrictions.narrow(type, this.pathKey(source, path), this.guards(visible, source.access.id));
		return { ...(this.originsEnabled && this.origins(source, path, binding.type, detail?.origins)[0]), branch: visible.branch, type: binding.type };
	}

	private async path(expression: QueryExpression, visible: Visibility, initial: QueryValueBasis, input: MetadataValueType,
		names: readonly QueryIdentifier[], potential: QueryPath, cast?: QueryExplicitCast): Promise<QueryExpressionBinding> {
		let basis = initial;
		const initialNarrowing = await this.restrictions.narrow(input, initial.key, this.guards(visible, initial.sourceId));
		let allowed = initialNarrowing.type;
		let inherited = initialNarrowing.narrowing;
		let type = input;
		for (const [index, step] of potential.steps.entries()) {
			this.checkCancellation();
			const name = names[index];
			const potentialCoverage = sameAlternatives(type, step.input) ? step.resolution :
				(await queryPathStep(type, name.text.toLowerCase(), this.metadata)).resolution;
			const coverage = sameAlternatives(allowed, type) ? potentialCoverage :
				(await queryPathStep(allowed, name.text.toLowerCase(), this.metadata)).resolution;
			const id = `${name.range.start.line}:${name.range.start.character}`;
			if (this.memberAccesses) { this.accesses.set(id, { expression, scope: visible.branch, section: visible.section ?? 'select', range: name.range, name, basis,
				potentialType: type, allowedType: allowed, potentialCoverage, coverage, type: coverage.type,
				narrowing: inherited, ...(cast && index === 0 && { explicitCast: cast }) }); }
			const path = [...basis.path, step.name];
			basis = { ...basis, range: { start: basis.range.start, end: name.range.end }, path, displayName: `${basis.displayName}.${name.text}`,
				key: basis.key ? JSON.stringify([basis.sourceId, ...path.map(part => part.toLowerCase())]) : undefined };
			type = potentialCoverage.type;
			const next = await this.restrictions.narrow(coverage.type, basis.key, this.guards(visible, basis.sourceId));
			allowed = next.type;
			inherited = { evidence: [...inherited.evidence, ...next.narrowing.evidence],
				excluded: step.resolution.type.alternatives.filter(value => !allowed.alternatives.some(other => other.key === value.key)),
				contradictory: inherited.contradictory || next.narrowing.contradictory };
		}
		return this.save(expression, visible, basis, type, allowed, inherited);
	}

	private guards(visible: Visibility, sourceId?: number): QueryGuard[] {
		const guards = [...visible.guards ?? []];
		if (sourceId === undefined || visible.section === 'virtual-argument') { return guards; }
		const where = visible.branch && this.where.get(visible.branch);
		if (where && visible.section !== 'where' && visible.section !== 'join') { guards.push({ expression: where.expression }); }
		const path = visible.sources.find(source => source.access.id === sourceId)?.access.joinPath ?? [];
		const on = visible.join ? path.findIndex(step => step.join === visible.join) : -1;
		const previous = on < 0 ? path : path.slice(0, on);
		for (const [index, step] of previous.entries()) {
			const { joinKind, condition } = step.join;
			const constrained = joinKind === 'inner' || joinKind === 'left' && step.side === 'right' ||
				joinKind === 'right' && step.side === 'left';
			if (constrained) { guards.push({ expression: condition, allowNull: previous.slice(index).some(outer => outer.nullable) }); }
		}
		return guards;
	}

	private nullable(type: MetadataValueType, source: Source, visible: Visibility): MetadataValueType {
		if (visible.section === 'virtual-argument') { return type; }
		const path = source.access.joinPath ?? [];
		const on = visible.join ? path.findIndex(step => step.join === visible.join) : -1;
		if (!(on < 0 ? path : path.slice(0, on)).some(step => step.nullable)) { return type; }
		return { ...valueType(type.declaration, [...type.alternatives, nullAlternative], type.incomplete), origins: type.origins };
	}

	private origins(source: Source, path: readonly string[], type: MetadataValueType, upstream?: readonly QueryColumnOrigin[]): readonly QueryColumnOrigin[] {
		return [{ sourceId: source.access.id, name: (source.nestedSchema ?? source.access.schema)?.name, path, type,
			tempTableStateId: source.access.tempTableStateId,
			...(upstream?.length && { projection: { name: path[0], valueType: type, origins: upstream } }) }];
	}

	private pathKey(source: Source, path: readonly string[]): string {
		return JSON.stringify([source.access.id, ...path.map(part => part.toLowerCase())]);
	}

	private basis(expression: QueryExpression, path: readonly string[], source?: Source, origins: readonly QueryColumnOrigin[] = [],
		last?: QueryIdentifier): QueryValueBasis {
		return { expression, path, displayName: expression.kind === 'name' ?
			expression.segments.filter(segment => !last || segment.range.end.line < last.range.end.line ||
				segment.range.end.line === last.range.end.line && segment.range.end.character <= last.range.end.character)
				.map(segment => segment.text).join('.') : path.join('.'),
			range: last ? { start: expression.range.start, end: last.range.end } : expression.range, origins,
			...(source && { sourceId: source.access.id, key: this.pathKey(source, path) }) };
	}

	private async record(expression: QueryExpression, visible: Visibility, basis: QueryValueBasis, type: MetadataValueType,
		cast?: QueryExplicitCast, reason?: string): Promise<QueryExpressionBinding> {
		const narrowed = await this.restrictions.narrow(type, basis.key, this.guards(visible, basis.sourceId));
		return this.save(expression, visible, basis, type, narrowed.type, narrowed.narrowing, cast, reason);
	}

	private save(expression: QueryExpression, visible: Visibility, basis: QueryValueBasis, type: MetadataValueType, allowedType: MetadataValueType,
		narrowing: QueryExpressionBinding['narrowing'], explicitCast?: QueryExplicitCast, reason?: string): QueryExpressionBinding {
		const binding = { ...basis, expression, range: expression.range, type, allowedType, narrowing, section: visible.section ?? 'select',
			scope: visible.branch, incomplete: reason ? { key: reason, reason: 'Привязка выражения не установлена.' } : type.incomplete[0],
			...(explicitCast && { explicitCast }) };
		this.bindings.set(expression, binding);
		return binding;
	}
}

function sameAlternatives(left: MetadataValueType, right: MetadataValueType): boolean {
	return left === right || left.complete === right.complete && left.alternatives.length === right.alternatives.length &&
		left.alternatives.every((value, i) => value.key === right.alternatives[i].key) &&
		left.incomplete.length === right.incomplete.length && left.incomplete.every((value, i) => value.key === right.incomplete[i].key);
}
