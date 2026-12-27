import type { BslLocalLiteral, BslLocalProof, LocalObjectKind, LocalScalarKind } from '../../contracts/bslFlow';
import type { RangeDto } from '../../contracts/diagnostics';
import type { QueryAnalysisResult } from '../sdbl/syntax/types';
import { identifier, methodKey, type FlowIndex, type Method } from './flowIndex';
import type { FlowStatement } from './statementLayout';
import type { BslBody } from './types';

export const lower = (name: string) => name.toLowerCase();
export const isName = (name: string) => /^[_\p{L}][\p{L}\p{M}\p{N}_]*$/u.test(name);
const localKey = (method: string, name: string) => method + ':' + name;
export const bodyIdFor = (ix: FlowIndex, body: BslBody) => ix.bodyByToken[ix.pos.get(body.headerStart)!];
export function localExceptionBody(ix: FlowIndex, body: number, check: () => void): boolean {
	if (ix.inTry[body]) { return true; }
	// Except is a sibling branch of Try, not a descendant in the BSL body model.
	for (let current: number | null = body; current !== null; current = ix.bodies[current].parentIndex) {
		check();
		if (ix.bodies[current].kind === 'except') { return true; }
	}
	return false;
}
export const rangeFor = (ix: FlowIndex, from: number, end: number): RangeDto => ({ start: ix.ts[from].range.start, end: ix.ts[end - 1].range.end });
export const statementRange = (ix: FlowIndex, st: FlowStatement) => rangeFor(ix, st.from, st.end + Number(ix.ts[st.end]?.text === ';'));

// These shapes are bounded views over the existing lexical spans, not a second BSL model.
export type LocalPathSpan = { kind: 'path'; at: number; member?: string };
type LocalLiteralSpan = BslLocalLiteral & { range: RangeDto };
export type LocalCallSpan = { kind: 'call'; receiver: LocalPathSpan; name: string; args: ExprSpan[] };
export type ExprSpan = LocalPathSpan | LocalLiteralSpan | LocalCallSpan
	| { kind: 'constructor'; at: number; name: string; objectKind: LocalObjectKind; args: ExprSpan[] }
	| { kind: 'compare'; operator: '=' | '<>'; left: ExprSpan; right: ExprSpan }
	| { kind: 'and'; items: ExprSpan[] }
	| { kind: 'not'; value: ExprSpan };
export type SimpleSpan = { kind: 'assign'; st: FlowStatement; target: LocalPathSpan; value: ExprSpan }
	| { kind: 'call'; st: FlowStatement; expression: LocalCallSpan };

const constructors = new Map<string, LocalObjectKind>([
	['array', 'array'], ['массив', 'array'], ['structure', 'structure'], ['структура', 'structure'],
	['valuetable', 'valueTable'], ['таблицазначений', 'valueTable'], ['map', 'map'], ['соответствие', 'map'],
]);
const scalarTypes = new Map<string, LocalScalarKind>([
	['number', 'number'], ['число', 'number'], ['boolean', 'boolean'], ['булево', 'boolean'],
	['string', 'string'], ['строка', 'string'], ['date', 'date'], ['дата', 'date'],
]);

export function localSyntax(ix: FlowIndex, check: () => void) {
	const { ts, closing } = ix;
	const word = (at: number) => lower(ts[at]?.text ?? '');
	const path = (from: number, end: number): LocalPathSpan | undefined => {
		if (!identifier(ts[from]) || !isName(ts[from].text) || /^(?:новый|new|истина|ложь|true|false|неопределено|undefined|null|не|not|ждать|await)$/u.test(word(from))) { return; }
		if (end === from + 1) { return { kind: 'path', at: from }; }
		if (end === from + 3 && ts[from + 1].text === '.' && identifier(ts[from + 2])) { return { kind: 'path', at: from, member: ts[from + 2].text }; }
	};
	const stringRange = (from: number, end: number): RangeDto | undefined => {
		if (from >= end || ts[from].kind !== 'string' || !ts[from].text.startsWith('"') || !ts[end - 1].text.endsWith('"')) { return; }
		for (let i = from + 1; i < end; i++) {
			check(); if (ts[i].kind !== 'string' || !ts[i].text.startsWith('|')) { return; }
		}
		return rangeFor(ix, from, end);
	};
	function literal(from: number, end: number): LocalLiteralSpan | undefined {
		const range = rangeFor(ix, from, end), first = ts[from], text = first.text;
		if (first.kind === 'string' && stringRange(from, end)) {
			const parts: string[] = [], decoded: string[] = [];
			for (let i = from; i < end; i++) {
				check(); const part = ts[i].text; parts.push(part); decoded.push(part.slice(1, i === end - 1 ? -1 : undefined).replaceAll('""', '"'));
			}
			return { kind: 'literal', scalarKind: 'string', text: parts.join('\n'), value: decoded.join('\n'), range };
		}
		if (first.kind === 'date' && end === from + 1 && /^'\d{8}(?:\d{6})?'$/u.test(text)) { return { kind: 'literal', scalarKind: 'date', text, range }; }
		if (end === from + 1) {
			const name = word(from);
			if (name === 'undefined' || name === 'неопределено') { return { kind: 'literal', scalarKind: 'undefined', text, range }; }
			if (/^(?:истина|ложь|true|false)$/u.test(name)) { return { kind: 'literal', scalarKind: 'boolean', text, value: /^(?:истина|true)$/u.test(name), range }; }
		}
		if (end - from <= 4 && range.start.line === range.end.line) {
			const number = ix.model.lines[range.start.line].slice(range.start.character, range.end.character);
			if (/^[+-]?\d+(?:\.\d+)?$/u.test(number)) { return { kind: 'literal', scalarKind: 'number', text: number, range }; }
		}
	}
	function split(from: number, end: number, isDelimiter: (at: number) => boolean): [number, number][] {
		const ranges: [number, number][] = []; let start = from;
		for (let i = from; i < end; i++) {
			check(); const close = closing.get(i);
			if (close !== undefined && close < end) { i = close; }
			else if (isDelimiter(i)) { ranges.push([start, i]); start = i + 1; }
		}
		ranges.push([start, end]); return ranges;
	}
	function argumentsAt(open: number, end: number): [number, number][] | undefined {
		if (ts[open]?.text !== '(' || closing.get(open) !== end - 1) { return; }
		return open + 2 === end ? [] : split(open + 1, end - 1, i => ts[i].text === ',');
	}
	function args(open: number, end: number, depth: number): ExprSpan[] | undefined {
		const inputs = argumentsAt(open, end); if (!inputs) { return; }
		const values: ExprSpan[] = [];
		for (const [a, b] of inputs) { const value = expression(a, b, depth + 1); if (!value) { return; } values.push(value); }
		return values;
	}
	function expression(from: number, end: number, depth = 0): ExprSpan | undefined {
		if (from >= end || depth > 32) { return; }
		check();
		while (ts[from]?.text === '(' && closing.get(from) === end - 1) { check(); from++; end--; }
		if (from >= end) { return; }
		if (end - from <= 4 || ts[from].kind === 'string') {
			const value = literal(from, end) ?? path(from, end); if (value) { return value; }
		}
		const conjunction = split(from, end, i => ts[i - 1]?.text !== '.' && (word(i) === 'и' || word(i) === 'and'));
		if (conjunction.length > 1) {
			const items: ExprSpan[] = [];
			for (const [a, b] of conjunction) { const v = expression(a, b, depth + 1); if (!v) { return; } items.push(v); }
			return { kind: 'and', items };
		}
		if (word(from) === 'not' || word(from) === 'не') {
			const value = expression(from + 1, end, depth + 1); return value && { kind: 'not', value };
		}
		const compare = split(from, end, i => ts[i].text === '=' || (ts[i].text === '<' && ts[i + 1]?.text === '>'));
		if (compare.length === 2) {
			const op = compare[0][1], operator = ts[op].text === '=' ? '=' : '<>';
			const left = expression(from, op, depth + 1), right = expression(op + operator.length, end, depth + 1);
			return left && right && { kind: 'compare', operator, left, right };
		}
		if (word(from) === 'new' || word(from) === 'новый') {
			const objectKind = constructors.get(word(from + 1));
			if (!objectKind) { return; }
			const values = from + 2 === end ? [] : args(from + 2, end, depth);
			return values && { kind: 'constructor', at: from, name: ts[from + 1].text, objectKind, args: values };
		}
		const receiver = path(from, from + 1);
		if (receiver && end > from + 4 && ts[from + 1]?.text === '.' && identifier(ts[from + 2])) {
			const values = args(from + 3, end, depth);
			return values && { kind: 'call', receiver, name: ts[from + 2].text, args: values };
		}
	}
	function target(st: FlowStatement): { target: LocalPathSpan; from: number } | undefined {
		const at = st.from;
		for (const eq of [at + 1, at + 3]) {
			if (eq + 1 >= st.end || ts[eq].text !== '=') { continue; }
			const receiver = path(at, eq); if (receiver) { return { target: receiver, from: eq + 1 }; }
		}
	}
	function simple(st: FlowStatement): SimpleSpan | undefined {
		const lhs = target(st);
		const value = expression(lhs?.from ?? st.from, st.end);
		if (!value) { return; }
		if (lhs) { return { kind: 'assign', st, target: lhs.target, value }; }
		if (value.kind === 'call' && value.receiver.at === st.from) { return { kind: 'call', st, expression: value }; }
	}
	function foreach(body: BslBody) {
		const at = ix.pos.get(body.headerStart)!;
		if (body.kind !== 'for' || ix.pos.get(body.headerEnd) !== at + 5 || !/^(?:каждого|each)$/u.test(word(at + 1)) || !/^(?:из|in)$/u.test(word(at + 3))) { return; }
		const iterator = path(at + 2, at + 3), collection = path(at + 4, at + 5);
		return iterator && collection && { iterator, collection };
	}
	return { word, expression, simple, target, foreach, argumentsAt, stringRange };
}
export type LocalSyntax = ReturnType<typeof localSyntax>;

type Column = { readonly columnTyping: 'untyped' | 'unknown' }
	| { readonly columnTyping: 'scalar'; readonly scalarKind: LocalScalarKind };
type Member = { readonly from: number; readonly column?: Column };
type Shape = { readonly body: number; readonly members: Map<string, Member> };
type Identity = { readonly key: string };
type Table = Identity & { readonly kind: 'valueTable'; readonly shape: Shape; readonly query?: RangeDto };
type Value = { readonly kind: 'scalar'; readonly scalarKind: LocalScalarKind }
	| (Identity & { readonly kind: 'query'; readonly literal?: RangeDto })
	| Table
	| (Identity & { readonly kind: 'structure'; readonly shape: Shape })
	| (Identity & { readonly kind: 'map' })
	| (Identity & { readonly kind: 'array'; readonly elementKinds?: readonly LocalScalarKind[] })
	| (Identity & { readonly kind: 'valueTableRow' | 'pair'; readonly owner: string });
type State = { values: Map<string, Value>; locals: Set<string>; invalid: Set<string> };
type Observation = { readonly key: string; readonly proof?: BslLocalProof; readonly query?: RangeDto };
const state = (parent?: State): State => ({ values: new Map(parent?.values), locals: new Set(parent?.locals), invalid: new Set(parent?.invalid) });
const namePair = (value: string, english: string, russian: string) => value === english || value === russian;
const startOf = (range: RangeDto) => `${range.start.line}:${range.start.character}`;
const rangeKey = (range: RangeDto) => `${startOf(range)}:${range.end.line}:${range.end.character}`;

function memberList(text: string): string[] | undefined {
	if (text === '') { return []; }
	const names = text.split(',').map(name => name.trim().toLowerCase());
	return names.every(isName) && new Set(names).size === names.length ? names : undefined;
}

function querySchemas(result: QueryAnalysisResult, check: () => void) {
	const aliases = new Map<string, ReadonlySet<string>>();
	if (result.status !== 'ready') { return aliases; }
	for (const item of result.model.packages) {
		check(); const [select] = item.instructions;
		if (item.instructions.length !== 1 || select.kind !== 'select' || select.target || select.unions.length
			|| [...select.additionalClauses, ...select.first.additionalClauses].some(c => c.kind === 'totals')) { continue; }
		const names = new Set<string>();
		for (const field of select.first.fields) {
			check(); const alias = field.alias?.text;
			if (!alias || !isName(alias) || field.expression.kind === 'wildcard' || names.has(lower(alias))) { break; }
			names.add(lower(alias));
		}
		if (names.size && names.size === select.first.fields.length) { aliases.set(rangeKey(item.range), names); }
	}
	return aliases;
}

/** One lazy target index; a queried method is walked once, in existing immediate-body order. */
export function createLocalValueFacts(ix: FlowIndex, implicitLocal: boolean, check: () => void) {
	const { ts, pos, byBody, branches } = ix, syntax = localSyntax(ix, check);
	const methods = new Map<string, ReturnType<typeof buildMethod>>();
	let queryAliases: Promise<ReturnType<typeof querySchemas>> | undefined;
	// A conditional surrounding the method is not represented as an ordinary body entry.
	const covered = new Set<number>(); let conditionalDepth = 0;
	for (const [at, token] of ts.entries()) {
		check();
		if (token.kind === 'preprocessor') {
			const directive = /^#\s*(\p{L}+)/u.exec(token.text.toLowerCase())?.[1];
			if (directive === 'if' || directive === 'если') { conditionalDepth++; }
			else if (directive === 'endif' || directive === 'конецесли') { conditionalDepth--; }
		} else if (conditionalDepth && (token.keyword === 'procedure' || token.keyword === 'function')) { covered.add(at); }
	}

	function buildMethod(method: Method) {
		const key = methodKey(method), positions = new Map<string, number[]>(), paths = new Map<number, Observation>();
		const countReads = new Set<number>();
		const header = pos.get(method.headerStart)!;
		let unsafe = covered.has(header) || ts[header - 1]?.keyword === 'async';
		for (let i = pos.get(method.headerEnd)! + 1; i < pos.get(method.boundary)!; i++) {
			check(); const token = ts[i];
			if (token.kind === 'preprocessor' || token.kind === 'annotation') { unsafe = true; }
			if (!identifier(token) || ['.', '~'].includes(ts[i - 1]?.text ?? '') || /^(?:new|новый)$/u.test(syntax.word(i - 1))) { continue; }
			const name = syntax.word(i);
			if (/^(?:execute|выполнить|eval|вычислить|await|ждать)$/u.test(name)) { unsafe = true; }
			if (ts[i + 1]?.text === '(') { continue; }
			const entries = positions.get(name) ?? []; entries.push(i); positions.set(name, entries);
		}
		function binding(span: LocalPathSpan, s: State, introduce = false) {
			const b = ix.binding(key, ts[span.at]);
			const name = syntax.word(span.at);
			return b === 'local' || b === 'none' && implicitLocal && (introduce || s.locals.has(name)) ? name : undefined;
		}
		function current(name: string, s: State) {
			const v = s.values.get(name);
			return v && (!('key' in v) || !s.invalid.has(v.key) && (!('owner' in v) || !s.invalid.has(v.owner)))
				&& (v.kind !== 'valueTableRow' || s.values.has(v.owner)) ? v : undefined;
		}
		function observe(span: LocalPathSpan, s: State, introduce = false, override?: Value) {
			const name = binding(span, s, introduce); if (!name) { return; }
			const val = override ?? current(name, s), bindingKey = localKey(key, name);
			const member = span.member === undefined ? undefined : lower(span.member);
			const put = (proof?: BslLocalProof, query?: RangeDto) => paths.set(span.at, { key: bindingKey, proof, query });
			if (!val || val.kind === 'query') { put(); return; }
			if (val.kind === 'scalar') { put(member === undefined ? { scalarKind: val.scalarKind } : undefined); return; }
			if (val.kind === 'pair') {
				put({ ownerKey: val.owner, ...(member && /^(?:key|ключ|value|значение)$/u.test(member) && { memberKnown: true }) }); return;
			}
			const proof = { objectKind: val.kind, allocationKey: val.key };
			if (val.kind === 'valueTableRow') {
				const owner = s.values.get(val.owner);
				const table = owner?.kind === 'valueTable' ? owner : undefined;
				const column = member && table?.shape.members.get(member);
				put({ ...proof, ownerKey: val.owner, ...(column && column.from < span.at && { memberKnown: true, ...column.column }) }, table?.query);
			} else if (val.kind === 'structure') {
				const property = member && val.shape.members.get(member);
				put({ ...proof, ...(property && property.from < span.at && { memberKnown: true }) });
			} else if (val.kind === 'array') {
				put({ ...proof, ...(val.elementKinds?.length && { elementKinds: val.elementKinds }) });
			} else { put(proof, val.kind === 'valueTable' ? val.query : undefined); }
		}
		function observeExpression(expr: ExprSpan, s: State) {
			check();
			switch (expr.kind) {
				case 'path': observe(expr, s); break;
				case 'call': observe(expr.receiver, s); break;
				case 'compare': observeExpression(expr.left, s); observeExpression(expr.right, s); break;
				case 'and': for (const item of expr.items) { observeExpression(item, s); } break;
				case 'not': observeExpression(expr.value, s); break;
			}
			if (expr.kind === 'call' || expr.kind === 'constructor') { for (const arg of expr.args) { observeExpression(arg, s); } }
		}
		const allocation = (at: number) => 'allocation:' + at;
		function invalidate(v: Value | undefined, s: State) {
			if (!v || !('key' in v)) { return; }
			s.invalid.add(v.key);
			if ('owner' in v) { s.invalid.add(v.owner); }
		}
		function poison(s: State, from: number, end: number, except?: number) {
			for (let i = from; i < end; i++) {
				check(); if (i === except || !identifier(ts[i]) || ts[i - 1]?.text === '.') { continue; }
				const name = syntax.word(i); invalidate(current(name, s), s); s.values.delete(name);
			}
		}
		function define(name: string, value: Value | undefined, s: State) {
			const old = current(name, s);
			if (old?.kind === 'valueTable') { s.values.delete(old.key); }
			s.locals.add(name);
			if (value) {
				s.values.set(name, value);
				if (value.kind === 'valueTable') { s.values.set(value.key, value); }
			} else { s.values.delete(name); }
		}
		function addMember(v: Table | Extract<Value, { kind: 'structure' }>, name: string, prop: Member, body: number, s: State, root: string) {
			const shape = v.shape.body === body ? v.shape : { body, members: new Map(v.shape.members) };
			// Existing observations are already recorded, and a member can only be introduced once.
			if (!shape.members.has(name)) { shape.members.set(name, prop); }
			const updated = { ...v, shape };
			s.values.set(root, updated);
			if (updated.kind === 'valueTable') { s.values.set(updated.key, updated); }
		}
		function valueFrom(expr: ExprSpan, s: State, body: number): Value | undefined {
			if (expr.kind === 'literal') { return { kind: 'scalar', scalarKind: expr.scalarKind }; }
			if (expr.kind === 'path' && !expr.member) {
				const v = current(syntax.word(expr.at), s); return v?.kind === 'scalar' ? v : undefined;
			}
			if (expr.kind === 'call' && !expr.args.length && namePair(lower(expr.name), 'add', 'добавить')) {
				const table = current(syntax.word(expr.receiver.at), s);
				return table?.kind === 'valueTable' ? { kind: 'valueTableRow', key: allocation(expr.receiver.at), owner: table.key } : undefined;
			}
			if (expr.kind !== 'constructor') { return; }
			const fresh = { key: allocation(expr.at) }, args = expr.args;
			switch (expr.objectKind) {
				case 'array':
					return args.every(arg => arg.kind === 'literal' && arg.scalarKind === 'number')
						? { ...fresh, kind: 'array', ...(!args.length && { elementKinds: [] }) } : undefined;
				case 'map':
					return !args.length ? { ...fresh, kind: 'map' } : undefined;
				case 'valueTable':
					return !args.length ? { ...fresh, kind: 'valueTable', shape: { body, members: new Map() } } : undefined;
				case 'structure': {
					const input = args[0], names = !args.length ? [] : input.kind === 'literal' && typeof input.value === 'string' ? memberList(input.value) : undefined;
					if (names && args.length <= names.length + 1) {
						return { ...fresh, kind: 'structure', shape: { body, members: new Map(names.map(n => [n, { from: expr.at }])) } };
					}
				}
			}
		}
		function transferSpecial(st: FlowStatement, lhs: ReturnType<LocalSyntax['target']>, s: State): boolean {
			const { end, from, bodyId } = st;
			const root = syntax.word(from), prior = current(root, s);
			if (!lhs && prior?.kind === 'valueTable' && ts[from + 1]?.text === '.' && namePair(syntax.word(from + 2), 'columns', 'колонки')
				&& ts[from + 3]?.text === '.' && namePair(syntax.word(from + 4), 'add', 'добавить')) {
				const inputs = syntax.argumentsAt(from + 5, end);
				if (!inputs?.length || inputs.length > 4) { return false; }
				const [a,b] = inputs[0], v = syntax.expression(a,b);
				if (v?.kind !== 'literal' || typeof v.value !== 'string' || !isName(v.value)) { return false; }
				const type = inputs[1]; let column: Column = { columnTyping: 'unknown' };
				if (!type || type[0] === type[1]) { column = { columnTyping: 'untyped' }; }
				else {
					const [c,d] = type;
					const typeArgs = namePair(syntax.word(c), 'new', 'новый') && namePair(syntax.word(c + 1), 'typedescription', 'описаниетипов')
						? syntax.argumentsAt(c + 2,d) : undefined;
					const typeName = typeArgs?.length === 1 ? syntax.expression(...typeArgs[0]) : undefined;
					const kind = typeName?.kind === 'literal' && typeof typeName.value === 'string' && scalarTypes.get(lower(typeName.value));
					if (kind) { column = { columnTyping: 'scalar', scalarKind: kind }; }
				}
				for (const [a,b] of inputs.slice(1)) {
					// Dynamic type/title expressions might receive the table by reference.
					poison(s, a, b);
				}
				if (current(root, s)?.kind === 'valueTable') { addMember(prior, lower(v.value), { from, column }, bodyId, s, root); }
				return true;
			}
			if (!lhs) { return false; }
			const name = binding(lhs.target, s, !lhs.target.member); if (!name) { return false; }
			const rhs = lhs.from, receiver = current(syntax.word(rhs), s);
			if (!lhs.target.member && namePair(syntax.word(rhs), 'new', 'новый') && namePair(syntax.word(rhs + 1), 'query', 'запрос')) {
				const inputs = rhs + 2 === end ? [] : syntax.argumentsAt(rhs + 2, end);
				const literal = inputs?.length === 1 ? syntax.stringRange(...inputs[0]) : undefined;
				if (inputs && (!inputs.length || literal)) {
					define(name, { kind: 'query', key: allocation(rhs), literal }, s); observe(lhs.target, s); return true;
				}
			}
			if (!lhs.target.member && namePair(syntax.word(rhs), 'new', 'новый') && namePair(syntax.word(rhs + 1), 'structure', 'структура')) {
				const inputs = syntax.argumentsAt(rhs + 2,end), first = inputs?.length ? syntax.expression(...inputs[0]) : undefined;
				const names = first?.kind === 'literal' && typeof first.value === 'string' ? memberList(first.value) : undefined;
				if (names && inputs && inputs.length <= names.length + 1) {
					for (const [a,b] of inputs.slice(1)) { poison(s,a,b); }
					define(name,{kind:'structure',key:allocation(rhs),shape:{body:bodyId,members:new Map(names.map(n=>[n,{from:rhs}]))}},s);
					observe(lhs.target,s); return true;
				}
			}
			if (namePair(lower(lhs.target.member ?? ''), 'text', 'текст') && prior?.kind === 'query' && !prior.literal) {
				const literal = syntax.stringRange(rhs, end);
				if (literal) { s.values.set(name, { ...prior, literal }); observe(lhs.target, s); return true; }
			}
			if (!lhs.target.member && receiver?.kind === 'query' && receiver.literal && end === rhs + 9
				&& ts[rhs + 1]?.text === '.' && namePair(syntax.word(rhs + 2), 'execute', 'выполнить')
				&& ts[rhs + 3]?.text === '(' && ix.closing.get(rhs + 3) === rhs + 4
				&& ts[rhs + 5]?.text === '.' && namePair(syntax.word(rhs + 6), 'unload', 'выгрузить')
				&& ts[rhs + 7]?.text === '(' && ix.closing.get(rhs + 7) === rhs + 8) {
				define(name, { kind: 'valueTable', key: allocation(rhs), shape: { body: bodyId, members: new Map() }, query: receiver.literal }, s);
				observe(lhs.target, s); return true;
			}
			return false;
		}
		function applyOperation(st: FlowStatement, s: State) {
			const { from, end, bodyId } = st, lhs = syntax.target(st);
			if (transferSpecial(st, lhs, s)) { return; }
			const op = syntax.simple(st);
			if (op?.kind === 'assign') {
				observeExpression(op.value, s);
				const name = binding(op.target, s, !op.target.member);
				const value = !op.target.member && name ? valueFrom(op.value, s, bodyId) : undefined;
				const source = op.value.kind === 'path' ? current(syntax.word(op.value.at),s) : undefined;
				const directValue = op.value.kind === 'path' && op.value.member && (source?.kind === 'structure' || source?.kind === 'valueTableRow' || source?.kind === 'pair');
				if (!value && op.value.kind !== 'literal' && !directValue) {
					poison(s, lhs!.from, end);
				} else if (op.value.kind === 'constructor') {
					// A structure constructor can retain objects passed as initial values.
					poison(s, op.value.at + 2, end, op.target.at);
				}
				const receiver = name && op.target.member ? current(name,s) : undefined;
				if (receiver && !['structure','valueTableRow'].includes(receiver.kind)) { invalidate(receiver,s); }
				if (name && !op.target.member) { define(name, value, s); }
				observe(op.target, s, !op.target.member);
				const count = countReceiver(op.value);
				if (name && !op.target.member && count && name !== syntax.word(count.at) && paths.has(count.at) && !ix.inLoop[bodyId]) {
					countReads.add(count.at);
				}
				return;
			}
			if (op?.kind === 'call') {
				const e = op.expression, name = syntax.word(e.receiver.at), v = current(name, s), call = lower(e.name), [arg] = e.args;
				observeExpression(e, s);
				if (v?.kind === 'valueTable' && namePair(call, 'add', 'добавить') && !e.args.length) { return; }
				if (v?.kind === 'array' && namePair(call, 'add', 'добавить') && e.args.length === 1) {
					poison(s, from + 4, end - 1);
					if (current(name, s)?.kind === 'array') {
						const elementKinds = v.elementKinds && arg.kind === 'literal' ? [...new Set([...v.elementKinds, arg.scalarKind])] : undefined;
						s.values.set(name, { ...v, elementKinds });
					}
					return;
				}
				if (v?.kind === 'map' && namePair(call, 'insert', 'вставить') && e.args.length === 2) {
					// Insertion changes entries, not the map identity. Keys/values may retain aliases.
					poison(s, from + 4, end - 1);
					return;
				}
				if (v?.kind === 'structure' && namePair(call, 'insert', 'вставить') && e.args.length <= 2 && arg?.kind === 'literal'
					&& typeof arg.value === 'string' && isName(arg.value)) {
					poison(s, from + 4, end - 1);
					if (current(name, s)?.kind === 'structure') { addMember(v, lower(arg.value), { from }, bodyId, s, name); }
					return;
				}
				if (v?.kind === 'query' && namePair(call, 'setparameter', 'установитьпараметр') && e.args.length === 2
					&& e.args.every(a => a.kind === 'path' || a.kind === 'literal')) {
					poison(s, from + 4, end - 1); return;
				}
				poison(s,from,end); return;
			}
			if (namePair(syntax.word(from), 'return', 'возврат')) {
				const e = syntax.expression(from + 1, end), count = e && countReceiver(e);
				if (count) {
					observe(count, s); if (paths.has(count.at) && !ix.inLoop[bodyId]) { countReads.add(count.at); }
				}
				s.values.clear(); return;
			}
			if (/^(?:break|continue|raise|прервать|продолжить|вызватьисключение)$/u.test(syntax.word(from))) {
				s.values.clear(); return;
			}
			poison(s, lhs?.from ?? from, end);
			if (lhs) {
				const name = binding(lhs.target, s, !lhs.target.member);
				if (name && !lhs.target.member) { define(name, undefined, s); }
				else if (name) {
					const v = current(name,s);
					if (v && !['structure','valueTableRow'].includes(v.kind)) { invalidate(v,s); }
				}
			}
		}
		function conditionPure(e: ExprSpan, s: State): boolean {
			check();
			switch (e.kind) {
				case 'literal': return true;
				case 'path': return !!binding(e, s);
				case 'compare': return conditionPure(e.left, s) && conditionPure(e.right, s);
				case 'and': return e.items.every(a => conditionPure(a, s));
				case 'not': return conditionPure(e.value, s);
				case 'call': {
					const v = current(syntax.word(e.receiver.at), s), name = lower(e.name);
					return e.args.length === 1 && (v?.kind === 'array' && namePair(name,'find','найти') || v?.kind === 'structure' && namePair(name,'property','свойство'))
						&& conditionPure(e.args[0], s);
				}
				default: return false;
			}
		}
		function walk(body: number, s: State) {
			if (localExceptionBody(ix,body,check)) { return; }
			for (const entry of byBody.get(body) ?? []) {
				check();
				if ('from' in entry) { applyOperation(entry, s); continue; }
				const bs = branches.get(entry.construct)!, first = bs[0];
				const loop = syntax.foreach(first);
				if (loop && !ix.inLoop[body]) {
					const iter = binding(loop.iterator, s, true), col = binding(loop.collection, s);
					const parent = col ? current(col, s) : undefined;
					observe(loop.collection, s);
					const next = state(s);
					if (iter && iter !== col) {
						const iterator = allocation(loop.iterator.at);
						const value = parent?.kind === 'valueTable' ? { kind:'valueTableRow' as const, key:iterator, owner:parent.key }
							: parent?.kind === 'structure' || parent?.kind === 'map' ? { kind:'pair' as const, key:iterator, owner:parent.key }
								: parent?.kind === 'array' && parent.elementKinds?.length === 1 ? { kind:'scalar' as const, scalarKind:parent.elementKinds[0] } : undefined;
						define(iter, value, next); observe(loop.iterator, next);
						s.locals.add(iter);
					}
					walk(bodyIdFor(ix,first), next);
				} else if (first.kind === 'if' && bs.length <= 2 && !bs.some(b => b.kind === 'elsif')) {
					const expr = syntax.expression(pos.get(first.headerStart)! + 1, pos.get(first.headerEnd)!);
					if (expr) { observeExpression(expr, s); }
					const inherit = expr && conditionPure(expr, s);
					for (const b of bs) { walk(bodyIdFor(ix,b), state(inherit ? s : undefined)); }
				} else {
					for (const b of bs) { walk(bodyIdFor(ix,b), state()); }
				}
				// Never propagate state across a choice, a loop or an exception boundary.
				s.values.clear(); s.invalid.clear();
			}
		}
		if (!unsafe) { walk(bodyIdFor(ix,method), state()); }
		function usesAfter(name: string, after: number) {
			const values = positions.get(lower(name)) ?? [];
			let lo = 0, hi = values.length;
			while (lo < hi) { const mid = (lo + hi) >>> 1; if (values[mid] <= after) { lo = mid + 1; } else { hi = mid; } }
			const count = values.length - lo;
			return { bindingKey: localKey(key,lower(name)), count, ...(count === 1 && countReads.has(values[lo]) && { onlyCountRead: true as const }) };
		}
		return { unsafe, paths, usesAfter };
	}
	const method = (owner: Method) => {
		const key = methodKey(owner), found = methods.get(key); if (found) { return found; }
		const facts = buildMethod(owner); methods.set(key, facts); return facts;
	};
	function needQuery(owner: Method, path: LocalPathSpan) {
		return path.member !== undefined && !!method(owner).paths.get(path.at)?.query;
	}
	function getQuerySchemas(getQuery: () => Promise<QueryAnalysisResult>) {
		return queryAliases ??= getQuery().then(result => querySchemas(result,check));
	}
	function read(owner: Method, span: LocalPathSpan, schema?: ReadonlyMap<string, ReadonlySet<string>>) {
		const o = method(owner).paths.get(span.at); if (!o) { return; }
		let proof = o.proof;
		if (o.query) {
			const fields = schema?.get(rangeKey(o.query));
			if (!fields) { proof = undefined; }
			else if (span.member && fields.has(lower(span.member)) && proof?.objectKind === 'valueTableRow') {
				proof = { ...proof, memberKnown: true, columnTyping: 'unknown' };
			}
		}
		return { kind: 'path' as const, root: ts[span.at].text, bindingKey: o.key,
			...(span.member !== undefined && { member: span.member }), ...(proof && { proof }) };
	}
	return { read, method, needQuery, getQuerySchemas };
}

function countReceiver(expr: ExprSpan) {
	return expr.kind === 'call' && !expr.args.length && namePair(lower(expr.name), 'count', 'количество') ? expr.receiver : undefined;
}
export type LocalValueFacts = ReturnType<typeof createLocalValueFacts>;
