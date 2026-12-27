import { QUERY_SEMANTIC_FACTS } from '../analysis/sdbl/semanticTypes';
import type { QueryInstruction, QuerySemanticFact, QuerySemanticOptions } from '../contracts/query';
import { names, object } from './bslSelection';

function normalizeQuerySemantics(value: unknown): QuerySemanticOptions {
	const options = object(value, ['metadata', 'facts'], true);
	if ('metadata' in options) {
		if (options.metadata !== true || 'facts' in options) {
			throw new TypeError('Некорректный набор фактов семантики запроса.');
		}
		return { metadata: true };
	}
	return { facts: names(options.facts, QUERY_SEMANTIC_FACTS) as QuerySemanticFact[] };
}

function instructionKind(input: unknown): QueryInstruction['kind'] | 'all' | 'none' {
	if (input === undefined) { return 'all'; }
	const kinds = names(input, ['select', 'destroy']);
	if (kinds.length === 2) { return 'all'; }
	if (!kinds.length) { return 'none'; }
	return kinds[0] === 'select' ? 'select' : 'destroy';
}

export function normalizeQueryPackagesSelection(input: unknown = {}) {
	const options = object(input, ['filter', 'include']);
	const filter = 'filter' in options ? object(options.filter, ['instructionKinds', 'hasLayout'], true) : undefined;
	const include = 'include' in options ? object(options.include, ['layout', 'summary', 'semantics'], true) : undefined;
	const { hasLayout, instructionKinds } = filter ?? {};
	const { layout, summary, semantics: requested } = include ?? {};
	if (hasLayout !== undefined && typeof hasLayout !== 'boolean'
		|| layout !== undefined && layout !== true || summary !== undefined && summary !== true) {
		throw new TypeError('Недопустимые параметры оформления или сводки запроса.');
	}
	const kind = instructionKind(instructionKinds);
	const semantics = requested === undefined ? undefined : normalizeQuerySemantics(requested);
	const mode = semantics?.metadata ? 'full' : semantics?.facts.reduce((bits, fact) =>
		bits | (1 << QUERY_SEMANTIC_FACTS.indexOf(fact)), 0);
	return { kind, hasLayout, layout, summary, semantics, needsLayout: layout || hasLayout !== undefined,
		key: [kind, layout, summary, mode ?? 'none'].join('/') };
}

export type QuerySelection = ReturnType<typeof normalizeQueryPackagesSelection>;
