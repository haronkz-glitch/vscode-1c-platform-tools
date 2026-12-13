import { queryTableObjectKind } from '../../../../metadata/queryObjectKinds';
import { objectType, resolveValueType, unknownType, valueType } from '../../metadata/resolveTypes';
import type { MetadataTypeAlternative, MetadataTypeDescription, MetadataValueType } from '../../metadata/valueTypes';
import { queryNullType, unknownQueryType } from './queryFieldPath';
import type { QueryMetadata } from '../queryMetadata';
import type { QueryNarrowing } from './queryValueFacts';
import { unwrapGroups } from '../syntax/queryExpressions';
import type { QueryExpression, QueryName } from '../syntax/types';

export type QueryGuard = { readonly expression: QueryExpression; readonly negated?: boolean; readonly allowNull?: boolean };
type QueryType = Extract<QueryExpression, { kind: 'cast' }>['targetType'];
type Constraint = {
	readonly allowed?: readonly MetadataTypeAlternative[];
	readonly excluded: ReadonlySet<string>;
	readonly evidence: readonly QueryExpression[];
};

const unrestricted: Constraint = { excluded: new Set(), evidence: [] };

export class QueryTypeRestrictions {
	private readonly references = new Map<string, Promise<MetadataValueType>>();

	constructor(private readonly metadata: QueryMetadata,
		private readonly bindingKey: (node: QueryExpression) => string | undefined,
		private readonly checkCancellation: () => void) {}

	async target(type: QueryType): Promise<MetadataValueType> {
		const { typeKind, name, length, precision } = type;
		if (typeKind === 'reference') { return this.reference(name); }
		const number = (value?: string) => value === undefined ? undefined : Number(value);
		const primitives: Record<Exclude<QueryType['typeKind'], 'reference'>, MetadataTypeDescription> = {
			boolean: { types: ['xs:boolean'] }, date: { types: ['xs:dateTime'] },
			number: { types: ['xs:decimal'], numberQualifiers: { digits: number(length?.lexeme), fractionDigits: number(precision?.lexeme) } },
			string: { types: ['xs:string'], stringQualifiers: { length: number(length?.lexeme) } },
		};
		return resolveValueType(primitives[typeKind]);
	}

	reference(name: QueryName): Promise<MetadataValueType> {
		const parts = name.segments.map(segment => segment.text);
		const key = parts.join('.').toLowerCase();
		let pending = this.references.get(key);
		if (!pending) {
			pending = (async () => {
				const kind = queryTableObjectKind(parts[0]);
				if (!kind?.ref || parts.length !== 2) { return unknownQueryType; }
				const schema = await this.metadata.loadSchema(parts);
				if (!schema || schema.kind !== 'main') { return unknownQueryType; }
				const type = await resolveValueType({ types: [`cfg:${kind.ref}.${parts[1]}`] });
				return schema.owner ? valueType(type.declaration, [objectType('reference', schema.owner)]) : type;
			})();
			this.references.set(key, pending);
		}
		return pending;
	}

	async narrow(type: MetadataValueType, key: string | undefined, guards: readonly QueryGuard[]):
		Promise<{ readonly type: MetadataValueType; readonly narrowing: QueryNarrowing }> {
		let constraint = unrestricted;
		for (const guard of guards) {
			let term = await this.constraint(guard.expression, key, guard.negated === true);
			if (guard.allowNull && term.evidence.length) {
				term = combine(term, { ...unrestricted, allowed: queryNullType.alternatives, evidence: term.evidence }, false);
			}
			constraint = combine(constraint, term, true);
		}
		const { allowed, excluded, evidence } = constraint;
		const accepts = (value: MetadataTypeAlternative) => !excluded.has(value.key) &&
			(!allowed || allowed.some(candidate => candidate.key === value.key));
		const removed = type.alternatives.filter(value => !accepts(value));
		const remaining = type.alternatives.filter(accepts);
		// A finite domain can account for an unknown value type. Conflicts and missing member evidence still matter.
		const incomplete = allowed ? type.incomplete.filter(({ key }) => key !== unknownType.key &&
			!key.startsWith('type-id:') && !key.startsWith('type-definition:')) : type.incomplete;
		if (incomplete.length < type.incomplete.length && allowed) {
			remaining.push(...allowed.filter(accepts));
		}
		const scoped = removed.length || !type.complete && allowed ?
			{ ...valueType(type.declaration, remaining, incomplete), origins: type.origins } : type;
		const contradictory = allowed?.some(accepts) === false || scoped.complete && scoped.alternatives.length === 0;
		return { type: scoped, narrowing: { evidence, excluded: removed, contradictory } };
	}

	private async constraint(input: QueryExpression, key: string | undefined, negated: boolean): Promise<Constraint> {
		this.checkCancellation();
		const node = unwrapGroups(input, this.checkCancellation);
		if (node.kind === 'unary' && node.operator === 'not') { return this.constraint(node.argument, key, !negated); }
		if (node.kind === 'binary' && (node.operator === 'and' || node.operator === 'or')) {
			const left = await this.constraint(node.left, key, negated);
			const right = await this.constraint(node.right, key, negated);
			return combine(left, right, (node.operator === 'and') !== negated);
		}
		const comparison = node.kind === 'binary' && (node.operator === '=' || node.operator === '<>');
		const typedOperand = (expression: QueryExpression): QueryExpression | undefined => {
			expression = unwrapGroups(expression, this.checkCancellation);
			return expression.kind === 'call' && ['типзначения', 'valuetype'].includes(expression.name.text.toLowerCase()) &&
				expression.arguments.length === 1 ? expression.arguments[0] : undefined;
		};
		let target: MetadataValueType | undefined;
		if (node.kind === 'reference-check' && this.hasKey(node.left, key)) {
			target = await this.reference(node.table);
		} else if (node.kind === 'null-check' && this.hasKey(node.left, key)) {
			target = queryNullType;
			negated = negated !== node.negated;
		} else if (comparison) {
			const left = typedOperand(node.left), right = typedOperand(node.right);
			const other = left && this.hasKey(left, key) ? unwrapGroups(node.right, this.checkCancellation) :
				right && this.hasKey(right, key) ? unwrapGroups(node.left, this.checkCancellation) : undefined;
			if (other?.kind === 'literal' && other.literalKind === 'type') {
				target = await this.target(other.type);
				negated = negated !== (node.operator === '<>');
			}
		} else if (node.kind === 'literal' && node.literalKind === 'boolean') {
			return node.value !== negated ? unrestricted : { ...unrestricted, allowed: [], evidence: [node] };
		}
		if (!target?.single) { return unrestricted; }
		return negated ? { excluded: new Set(target.alternatives.map(value => value.key)), evidence: [node] } :
			{ ...unrestricted, allowed: target.alternatives, evidence: [node] };
	}

	private hasKey(node: QueryExpression, key: string | undefined): boolean {
		return key !== undefined && this.bindingKey(unwrapGroups(node, this.checkCancellation)) === key;
	}
}

function combine(a: Constraint, b: Constraint, intersection: boolean): Constraint {
	if (!a.evidence.length) { return intersection ? b : a; }
	if (!b.evidence.length) { return intersection ? a : b; }
	let allowed: readonly MetadataTypeAlternative[] | undefined;
	let excluded: Set<string>;
	if (intersection) {
		allowed = a.allowed && b.allowed ? a.allowed.filter(value => b.allowed!.some(other => other.key === value.key)) : a.allowed ?? b.allowed;
		excluded = new Set([...a.excluded, ...b.excluded]);
	} else {
		const finiteA = a.allowed?.filter(value => !a.excluded.has(value.key));
		const finiteB = b.allowed?.filter(value => !b.excluded.has(value.key));
		allowed = finiteA && finiteB ? [...finiteA, ...finiteB] : undefined;
		excluded = finiteA && finiteB ? new Set() :
			finiteA ? new Set([...b.excluded].filter(key => !finiteA.some(value => value.key === key))) :
			finiteB ? new Set([...a.excluded].filter(key => !finiteB.some(value => value.key === key))) :
			new Set([...a.excluded].filter(key => b.excluded.has(key)));
	}
	return { allowed, excluded, evidence: [...new Set([...a.evidence, ...b.evidence])] };
}
