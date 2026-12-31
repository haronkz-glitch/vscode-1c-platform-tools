import { isNameToken } from './assignmentScopes';
import type { CallMethod, indexModel, methodScope } from './callFacts';

/** Small summaries survive the provider index cache without retaining a module token graph. */
export type ProviderResult =
	| { kind: 'constructor' | 'module' | 'literal'; name: string }
	| { kind: 'argument'; index: number }
	| { kind: 'eval'; source: ProviderResult; excluded: readonly string[] };

// Keep only lexical facts needed for a simple return. No model, ranges, source text,
// consumer or cancellation callback is retained by the shared declarations cache.
type Step = { text: string; name: boolean; conditional: boolean; keyword?: string };
export interface ProviderBody { tokens: Step[]; pairs: Map<number, number>; params: string[] }

export function providerBody(scope: ReturnType<typeof methodScope>, ix: ReturnType<typeof indexModel>,
	check: () => void): ProviderBody | undefined {
	const { ts } = ix;
	let end = scope.end;
	if (ts[end - 1].text === ';') { end--; }
	let start = end - 1;
	while (start > scope.head && ts[start - 1].text !== ';' && ts[start - 1].kind !== 'preprocessor' &&
		!ts[start - 1].keyword) { check(); start--; }
	if (!/^(?:return|возврат)$/iu.test(ts[start].text)) { return; }
	const value = ts[start + 1];
	if (end - start !== 2 && !/^(?:new|новый|eval|вычислить)$/iu.test(value?.text)) { return; }
	const tokens: Step[] = [], pairs = new Map<number, number>();
	for (let i = scope.head; i < scope.end; i++) {
		check();
		const t = ts[i], close = ix.pairs.get(i);
		if (close !== undefined) { pairs.set(i - scope.head, close - scope.head); }
		tokens.push({ text: t.kind === 'preprocessor' ? '#' : t.text, name: isNameToken(t),
			conditional: ix.context[i] !== ix.context[scope.head], keyword: t.keyword });
	}
	return { tokens, pairs, params: [...scope.params] };
}

export function providerReader(bodies: Map<string, ProviderBody>, methods: ReadonlyMap<string, readonly CallMethod[]>,
	moduleVars: ReadonlySet<string>) {
	const results = new Map<string, ProviderResult | undefined>();
	return (name: string, check: () => void) => {
		check();
		const body = bodies.get(name);
		if (body && methods.get(name)?.length === 1) {
			const value = providerResult(body, methods, moduleVars, check);
			check();
			results.set(name, value);
			bodies.delete(name);
		}
		return results.get(name);
	};
}

const lower = (t: Step) => t.text.toLowerCase();
function providerResult(body: ProviderBody, methods: ReadonlyMap<string, readonly CallMethod[]>,
	moduleVars: ReadonlySet<string>, check: () => void): ProviderResult | undefined {
	const { tokens: ts, pairs, params: names } = body;
	const locals = new Map<string, ProviderResult>();
	const blocked = new Set<string>([...names, ...moduleVars, ...methods.keys()]);
	for (let i = 1; i < ts.length; i++) {
		check();
		if (/^(?:перем|var)$/iu.test(ts[i].text)) {
			for (let j = i + 1; ts[j]?.name; j += 2) {
				blocked.add(lower(ts[j]));
				if (ts[j + 1]?.text !== ',') { break; }
			}
		}
		if (ts[i].name && ts[i + 1]?.text === '=' && ts[i - 1].text !== '.') { blocked.add(lower(ts[i])); }
		if (ts[i].keyword === 'for') { return; }
	}
	function read(from: number, end: number): ProviderResult | undefined {
		while (ts[from]?.text === '(' && pairs.get(from) === end - 1) { from++; end--; }
		if (from >= end) { return; }
		const t = ts[from], name = lower(t);
		if (end === from + 1) {
			if (/^"[\p{L}_][\p{L}\p{M}\p{N}_]*"$/u.test(t.text)) {
				return { kind: 'literal', name: t.text.slice(1, -1) };
			}
			if (!t.name) { return; }
			if (locals.has(name)) { return locals.get(name); }
			const index = names.indexOf(name);
			if (index >= 0) { return { kind: 'argument', index }; }
			if (!blocked.has(name)) { return { kind: 'module', name: t.text }; }
		}
		if (/^(?:new|новый)$/u.test(name) && ts[from + 1]?.name &&
			(end === from + 2 || ts[from + 2]?.text === '(' && pairs.get(from + 2) === end - 1)) {
			for (let i = from + 3; i < end; i++) {
				check();
				if (ts[i].text === '(' && ts[i - 1].name) { return; }
			}
			return { kind: 'constructor', name: ts[from + 1].text };
		}
		if (/^(?:eval|вычислить)$/u.test(name) && !blocked.has(name) &&
			ts[from + 1]?.text === '(' && pairs.get(from + 1) === end - 1 && end === from + 4) {
			const source = read(from + 2, end - 1);
			if (source) { return { kind: 'eval', source, excluded: [...blocked] }; }
		}
	}
	let depth = 0, raising = false, result: ProviderResult | undefined;
	for (let i = 1; i < ts.length; i++) {
		check();
		const t = ts[i], word = lower(t);
		if (t.text === '#') { continue; }
		if (t.text === ';' || t.keyword) { raising = false; }
		if (/^(?:raise|вызватьисключение)$/u.test(word)) { raising = true; }
		if (t.keyword && ['if', 'try', 'for', 'while'].includes(t.keyword)) { depth++; }
		if (t.keyword?.startsWith('end')) { depth--; }
		if (/^(?:выполнить|execute|перейти|goto)$/u.test(word)) { return; }
		const assignment = t.name && ts[i + 1]?.text === '=' && ts[i - 1]?.text !== '.';
		const returning = /^(?:return|возврат)$/u.test(word) && ts[i - 1]?.text !== '.';
		if (assignment || returning) {
			if (depth || t.conditional || result) { return; }
			const start = i + (returning ? 1 : 2);
			let end = start;
			while (end < ts.length && ts[end].text !== ';' && ts[end].text !== '#' && !ts[end].keyword) {
				end = (pairs.get(end) ?? end) + 1;
			}
			const value = read(start, end);
			if (!value) { return; }
			if (returning) { result = value; }
			else { locals.set(word, value); }
			i = end - 1;
		} else if ((locals.has(word) || names.includes(word)) && ['(', ','].includes(ts[i - 1]?.text) &&
			[',', ')'].includes(ts[i + 1]?.text) &&
			(!/^(?:typeof|типзнч)$/iu.test(ts[i - 2]?.text) || blocked.has(lower(ts[i - 2])) || ts[i - 3]?.text === '.')) {
			// Passing a tracked name by reference can replace it unless this path necessarily raises.
			if (!raising || methods.has(lower(ts[i - 2]))) { return; }
		}
	}
	return result;
}
