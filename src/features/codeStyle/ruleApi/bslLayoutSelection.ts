import type { BslBodiesSelection, BslBodyKind, BslToken, BslTokensSelection } from '../contracts/bslLayout';
import type { BslVariablesSelection, MethodRegion } from '../contracts/bslNames';
import { names, object } from './bslSelection';

const tokenKinds: readonly BslToken['kind'][] = ['word', 'symbol', 'string', 'date', 'comment', 'preprocessor', 'annotation'];
const bodyKinds: readonly BslBodyKind[] = ['procedure', 'function', 'if', 'elsif', 'else', 'for', 'while', 'try', 'except'];
const regions: readonly MethodRegion[] = ['public', 'internal', 'private', 'other'];

function kinds<T extends string>(input: unknown, allowed: readonly T[]): readonly T[] {
	return names(input, allowed) as T[];
}

function mask<T extends string>(values: readonly T[] | undefined, allowed: readonly T[]): number {
	return values?.reduce((bits, value) => bits | (1 << allowed.indexOf(value)), 0) ?? -1;
}

export function tokenKey({ filter }: BslTokensSelection): number {
	return mask(filter?.kinds, tokenKinds);
}

export function bodyKey({ filter, include }: BslBodiesSelection): string {
	return [mask(filter?.kinds, bodyKinds), mask(filter?.regions, regions), filter?.exported, filter?.hasSpacing,
		include?.layout, include?.naming].join('/');
}

export function normalizeBslTokensSelection(input: unknown = {}): BslTokensSelection {
	const x = object(input, ['filter']);
	if (!('filter' in x)) { return {}; }
	const f = object(x.filter, ['kinds'], true);
	return { filter: { kinds: kinds(f.kinds, tokenKinds) } };
}

function boolean(value: unknown): boolean {
	if (typeof value !== 'boolean') { throw new TypeError('Ожидается логическое значение.'); }
	return value;
}

export function normalizeBslBodiesSelection(input: unknown = {}): BslBodiesSelection {
	const x = object(input, ['filter', 'include']);
	const f = 'filter' in x && object(x.filter, ['kinds', 'regions', 'exported', 'hasSpacing'], true);
	const i = 'include' in x && object(x.include, ['layout', 'naming'], true);
	if (i && Object.values(i).some(value => value !== true)) { throw new TypeError('Ожидается true в include.'); }
	return {
		...(f && { filter: {
			...('kinds' in f && { kinds: kinds(f.kinds, bodyKinds) }),
			...('regions' in f && { regions: kinds(f.regions, regions) }),
			...('exported' in f && { exported: boolean(f.exported) }),
			...('hasSpacing' in f && { hasSpacing: boolean(f.hasSpacing) }),
		} }),
		...(i && { include: { ...('layout' in i && { layout: true }), ...('naming' in i && { naming: true }) } }),
	};
}

export function normalizeBslVariablesSelection(input: unknown = {}): Required<BslVariablesSelection> {
	const x = object(input, ['names', 'rhs']);
	return { names: !('names' in x) || boolean(x.names), rhs: !('rhs' in x) || boolean(x.rhs) };
}
