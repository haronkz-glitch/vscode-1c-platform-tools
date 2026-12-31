import type { FlowProviderExport } from '../../contracts/bslFlow';
import type { BslCallFact, BslCallSide, BslExportFact } from '../../contracts/bslCalls';
import type { RangeDto } from '../../contracts/diagnostics';
import { metadataNameLiteral, platformMethod, type PlatformCall } from './platformCalls';
import { createBranchTracker } from './branchTracker';
import { appendGroup } from './orderedGroups';
import { tokenStructure } from './tokenStructure';
import { providerBody, providerReader, type ProviderBody, type ProviderResult } from './providerReturn';
import { compilationConditions } from './compilationConditions';
import type { BslAnalysisResult, BslCodeBody, BslCodeToken, BslModel, BslToken } from './types';

type Method = Extract<BslCodeBody, { name: BslToken }>;
export type Side = BslCallSide;
export interface CallMethod { name: string; side: Side; noContext: boolean; exported: boolean; conditional: boolean; byValue: ReadonlySet<number>;
	compileMask?: number; guaranteedMask?: number; defaults?: ReadonlySet<number>;
	parameters?: () => FlowProviderExport['parameters']; signature?: Omit<BslExportFact, 'name'>; explicitSide?: Side; availabilityGuard?: AvailabilityGuard; prospectiveSide?: Side; asynchronous?: true }
export type CallExpression = { type: 'unknown' } | { type: 'value'; name: string }
	| { type: 'path'; root: string; steps: readonly ({ field: string } | { index: true })[] };
export interface CallSite {
	key: string; method: string; side: Side; callee: string; receiver?: string; shadowed: boolean; computed: boolean;
	calleeToken: BslCodeToken; calleeRange: RangeDto; argumentCount: number; receiverShadowed: boolean;
	loop?: BslCallFact['loop']; guardSide?: 'client' | 'server' | 'unknown';
	availabilityPath?: 'server' | 'non-mobile' | 'other';
	/** Legacy argument projection keeps its prior scope; these are not neutral direct call sites. */
	neutralExcluded?: true;
	ambiguousArguments?: true;
	platform?: PlatformCall;
	args: readonly { index: number; from: number; end: number; range: RangeDto; expression: CallExpression; literalString?: string }[];
}
export interface CallFacts {
	complete: boolean;
	calls: readonly CallSite[];
	methods: ReadonlyMap<string, readonly CallMethod[]>;
	source?: { model: BslModel; caller: CallScopeIndex; moduleVars: ReadonlySet<string> };
}

const lower = (t: BslToken) => t.text.toLowerCase();
const identifier = (t?: BslToken) => !!t && t.kind === 'word' && !t.keyword && /^[\p{L}_]/u.test(t.text);
export const excludedCallWord = (word: string) =>
	/^(?:возврат|return|новый|new|не|not|и|and|или|or|иначе|else|вызватьисключение|raise|ждать|await)$/iu.test(word);
export const excludedNeutralWord = (word: string) => /^(?:из|по|in|to|выполнить|execute)$/iu.test(word);
const newWord = (t?: BslToken) => !!t && /^(?:новый|new)$/iu.test(t.text);
const unknown: CallExpression = { type: 'unknown' };
const noNames = new Set<string>();
const constructors = new Map([['SpreadsheetDocument', 'ТабличныйДокумент'], ['Array', 'Массив'], ['Structure', 'Структура'],
	['FixedStructure', 'ФиксированнаяСтруктура'], ['ValueTree', 'ДеревоЗначений'], ['ValueTable', 'ТаблицаЗначений']]
	.flatMap(([en, ru]) => [en, ru].map(v => [v.toLowerCase(), en] as const)));
function compileSide(text: string): { side: Side; noContext: boolean } {
	switch (text) {
		case 'atclient': case 'наклиенте': return { side: 'client', noContext: false };
		case 'atserver': case 'насервере': case '': return { side: 'server', noContext: false };
		case 'atservernocontext': case 'насерверебезконтекста': return { side: 'server', noContext: true };
		case 'atclientatservernocontext': case 'наклиентенасерверебезконтекста': return { side: 'both', noContext: true };
		default: return { side: 'unknown', noContext: false };
	}
}
type AvailabilityGuard = Readonly<{ symbol: 'mobile-standalone-server'; negated: true }>;
const nonMobileGuard: AvailabilityGuard = Object.freeze({ symbol: 'mobile-standalone-server', negated: true });
type AvailabilityFrame = { path: 'server' | 'non-mobile'; closed: boolean; valid: boolean };
type Availability = AvailabilityFrame | 'other' | undefined;
function singleGuard(text: string): AvailabilityFrame | undefined {
	const path = /^#\s*(?:if\s+not\s+mobilestandaloneserver\s+then|если\s+не\s+мобильныйавтономныйсервер\s+тогда)\s*(?:\/\/.*)?$/iu.test(text) ? 'non-mobile'
		: /^#\s*(?:if\s+server\s+then|если\s+сервер\s+тогда)\s*(?:\/\/.*)?$/iu.test(text) ? 'server' : undefined;
	return path && { path, closed: false, valid: true };
}
function availabilityPath(frame: Availability): CallSite['availabilityPath'] {
	return frame === undefined ? undefined : frame !== 'other' && frame.valid && frame.closed ? frame.path : 'other';
}
export function indexModel(model: BslModel, check: () => void) {
	const ts = model.codeTokens;
	const { withinStatement: pairs, directives, complete } = tokenStructure(model, check);
	const context = new Array<{ mask: number; guardMask: number; availability: Availability } | undefined>(directives.length ? ts.length : 0);
	let outerGuard: AvailabilityFrame | undefined;
	const track = createBranchTracker(3, flag => {
		if (/^(клиент|client)$/u.test(flag)) { return [1, 2]; }
		if (/^(сервер|server)$/u.test(flag)) { return [2, 1]; }
		return /^(тонкийклиент|thinclient|вебклиент|webclient)$/u.test(flag) ? [1, 3] : undefined;
	});
	// Legacy form analysis assumes two sides. Keep that tracker unchanged. General BSL
	// includes external/other execution, where "not client" need not mean server.
	const trackGuard = createBranchTracker(7, flag => {
		if (/^(клиент|client)$/u.test(flag)) { return [1, 6]; }
		if (/^(сервер|server)$/u.test(flag)) { return [2, 5]; }
		if (/^(внешнеесоединение|externalconnection)$/u.test(flag)) { return [4, 7]; }
		return /^(тонкийклиент|thinclient|вебклиент|webclient)$/u.test(flag) ? [1, 7] : undefined;
	});
	let depth = 0;
	for (const [index, from] of directives.entries()) {
		check();
		const t = ts[from], word = t.text.match(/^#\s*([\p{L}\p{M}\p{N}_]+)/u)?.[1].toLowerCase();
		if (word === 'если' || word === 'if') {
			if (depth === 0) { outerGuard = singleGuard(t.text); }
			depth++;
		} else if (word === 'endif' || word === 'конецесли') {
			if (depth === 1 && outerGuard) {
				outerGuard.closed = /^#\s*(?:endif|конецесли)\s*(?:\/\/.*)?$/iu.test(t.text);
				outerGuard = undefined;
			}
			depth--;
		} else if (depth === 1 && outerGuard && !['region','область','endregion','конецобласти'].includes(word ?? '')) {
			// A later alternative invalidates earlier sites in the same outer guard.
			outerGuard.valid = false;
		}
		const mask = track(t), guardMask = trackGuard(t);
		if (depth > 0) { context.fill({ mask, guardMask, availability: depth === 1 ? outerGuard ?? 'other' : 'other' }, from, directives[index + 1] ?? ts.length); }
	}
	return { ts, pairs, context, complete };
}
export function expression(ts: readonly BslToken[], pairs: ReadonlyMap<number, number>, start: number, end: number): CallExpression {
	while (ts[start]?.text === '(' && pairs.get(start) === end - 1) { start++; end--; }
	if (start >= end) { return unknown; }
	const t = ts[start], single = end === start + 1;
	if (single && t.kind === 'string') { return { type: 'value', name: 'String' }; }
	if (single && t.kind === 'date') { return { type: 'value', name: 'Date' }; }
	if (single && /^(?:истина|ложь|true|false)$/iu.test(t.text)) { return { type: 'value', name: 'Boolean' }; }
	const n = start + Number(t.text === '+' || t.text === '-');
	if (n < end && /^\d+$/u.test(ts[n].text) && (n + 1 === end ||
		(n + 3 === end && ts[n + 1].text === '.' && /^\d+$/u.test(ts[n + 2].text)))) { return { type: 'value', name: 'Number' }; }
	if (newWord(t) && identifier(ts[start + 1]) && (end === start + 2 || ts[start + 2]?.text === '(' && pairs.get(start + 2) === end - 1)) {
		const type = constructors.get(lower(ts[start + 1])); return type ? { type: 'value', name: type } : unknown;
	}
	if (!identifier(t)) { return unknown; }
	const steps: ({ field: string } | { index: true })[] = [];
	for (let i = start + 1; i < end; i++) {
		if (ts[i].text === '.' && identifier(ts[i + 1]) && i + 1 < end) { steps.push({ field: ts[++i].text }); }
		else if (ts[i].text === '[' && pairs.has(i) && pairs.get(i)! > i + 1 && pairs.get(i)! < end) {
			steps.push({ index: true }); i = pairs.get(i)!;
		} else { return unknown; }
	}
	return { type: 'path', root: t.text, steps };
}

function variableNames(ts: readonly BslToken[], index: number, names: Set<string>, strictModuleNames?: Set<string>) {
	let legacy = true;
	for (let i = index + 1; identifier(ts[i]); i += 2) {
		if (legacy) { names.add(lower(ts[i])); }
		strictModuleNames?.add(lower(ts[i]));
		// Module-level Export qualifies one declaration, not the whole list.
		if (strictModuleNames && ts[i + 1]?.keyword === 'export') { i++; legacy = false; }
		if (ts[i + 1]?.text !== ',') { break; }
	}
}
type Index = ReturnType<typeof indexModel>;
// The binding is structural: count top-level positional slots, never evaluate a default or infer its type.
// Ill-formed, duplicate or unrecognised parameters are not evidence of a compatible interface.
function signature(kind: Method['kind'], ix: Pick<Index,'ts'|'pairs'>, open: number, formals?: NonNullable<FlowProviderExport['parameters']>[number][]): CallMethod['signature'] {
	const { ts, pairs } = ix, close = pairs.get(open);
	if (close === undefined) { return; }
	const names = new Set<string>();
	let parameterCount = 0, requiredParameterCount = 0;
	for (let i = open + 1; i < close;) {
		const byValue = /^(?:знач|val)$/iu.test(ts[i].text);
		if (byValue) { i++; }
		if (i >= close || !identifier(ts[i]) || names.has(lower(ts[i]))) { return; }
		names.add(lower(ts[i++])); parameterCount++;
		let defaultValue: NonNullable<FlowProviderExport['parameters']>[number]['defaultValue'];
		if (ts[i]?.text === '=') {
			i++;
			if (formals) {
				const t=ts[i]; defaultValue=t?.kind==='string' && /^"(?:[^"]|"")*"$/u.test(t.text) ? {kind:'string',value:t.text.slice(1,-1).replaceAll('""','"')} : /^(?:true|false|истина|ложь)$/iu.test(t?.text??'') ? {kind:'boolean',value:/^(?:true|истина)$/iu.test(t.text)} : /^(?:undefined|неопределено)$/iu.test(t?.text??'') ? {kind:'undefined'} : {kind:'unknown'};
			}
			// BSL formal defaults are literal values. Reject a missing/malformed expression rather than guess.
			if (/^[+-]$/u.test(ts[i]?.text ?? '') && /^\d+$/u.test(ts[i + 1]?.text ?? '')) { i++; }
			if (/^\d+$/u.test(ts[i]?.text ?? '')) {
				i++;
				if (ts[i]?.text === '.' && /^\d+$/u.test(ts[i + 1]?.text ?? '')) { i += 2; }
			} else if (ts[i]?.kind === 'string' || ts[i]?.kind === 'date'
				|| /^(?:истина|ложь|true|false|неопределено|undefined|null)$/iu.test(ts[i]?.text ?? '')) { i++; }
			else { return; }
		} else { requiredParameterCount = parameterCount; }
		formals?.push({index:parameterCount-1,byValue,...(defaultValue && {defaultValue})});
		if (i !== close && (ts[i++].text !== ',' || i === close)) { return; }
	}
	return { kind, parameterCount, requiredParameterCount };
}

export function methodScope(m: Method, ix: Index, signatureOnly = false) {
	const { ts, pairs } = ix, from = m.headerStart.codeIndex, head = m.headerEnd.codeIndex, end = m.boundary.codeIndex;
	const declared = new Set<string>(), params = new Set<string>(), bareWrites = new Set<string>();
	const byValue = new Set<number>();
	let defaults: Set<number> | undefined;
	let nextName = true, arg = 0;
	const parameterEnd = pairs.get(from + 2) ?? head;
	for (let i = from + 3; i < parameterEnd; i++) {
		if (ts[i].text === ',') { nextName = true; arg++; }
		else if (ts[i].text === '=') { (defaults ??= new Set()).add(arg); }
		else if (nextName && /^(?:знач|val)$/iu.test(ts[i].text)) { byValue.add(arg); }
		else if (nextName && identifier(ts[i]) && !/^(?:знач|val)$/iu.test(ts[i].text)) { params.add(lower(ts[i])); nextName = false; }
		i = pairs.get(i) ?? i;
	}
	for (let i = head + 1; !signatureOnly && i < end; i++) {
		const t = ts[i];
		if (/^(?:перем|var)$/iu.test(t.text)) { variableNames(ts, i, declared); }
		// A later assignment/loop declaration can also shadow a bare global method.
		if ((i === head + 1 || statementBoundary(ts[i - 1]) ||
			(ts[i - 1]?.text === ':' && identifier(ts[i - 2]) && ts[i - 3]?.text === '~')) &&
			identifier(t) && ts[i + 1]?.text === '=') {
			bareWrites.add(lower(t));
		}
		if (t.keyword === 'for') {
			const v = /^(?:each|каждого)$/iu.test(ts[i + 1]?.text ?? '') ? ts[i + 2] : ts[i + 1];
			if (identifier(v)) { bareWrites.add(lower(v)); }
		}
	}
	let i = from - 1;
	const asynchronous = ts[i]?.keyword === 'async';
	if (asynchronous) { i--; }
	const annotations: string[] = [];
	while (i >= 0 && ts[i].kind === 'annotation') {
		annotations.push(ts[i--].text.match(/^&\s*([\p{L}_]+)/u)?.[1].toLowerCase() ?? '?');
	}
	const [directive = ''] = annotations;
	const mode = compileSide(annotations.length <= 1 ? directive : '?');
	const method: CallMethod = { name: m.name.text, ...mode, exported: ts[head].keyword === 'export', conditional: !!ix.context[from], byValue, ...(asynchronous && {asynchronous:true}),
		...(defaults && { defaults }), ...(ix.context[from] && { compileMask: ix.context[from]!.mask }),
		signature: signature(m.kind, ix, from + 2), ...(annotations.length && { explicitSide: mode.side, prospectiveSide:
			annotations.length === 1 && /^(?:atclientatserver|наклиентенасервере)$/u.test(directive) ? 'both' : mode.side }),
		...(ix.complete && availabilityPath(ix.context[from]?.availability) === 'non-mobile' && { availabilityGuard: nonMobileGuard }) };
	if (method.signature) {
		const start=from+2, finish=pairs.get(start)!;
		const header=ts.slice(start,finish+1), kind=m.kind;
		method.parameters=() => { const out:NonNullable<FlowProviderExport['parameters']>[number][]=[];
			signature(kind,{ts:header,pairs:new Map([[0,header.length-1]])},0,out); return out; };
	}
	return { method, params, declared, bareWrites, head, end, bodyId: m.constructIndex };
}
export const statementBoundary = (t?: BslToken) => !t || t.text === ';' || t.kind === 'preprocessor' || t.kind === 'annotation' ||
	!!t.keyword && ['then', 'else', 'do', 'try', 'except', 'endif', 'enddo', 'endtry'].includes(t.keyword);
const sideMask = (side: Side) => side === 'client' ? 1 : side === 'server' ? 2 : 3;

// A caller's old call projection and prospective name lookup share these lexical facts.
export function createCallScopeIndex(model: BslModel, check: () => void) {
	const index = indexModel(model, check);
	const scopes = new Map<Method, ReturnType<typeof methodScope>>();
	return {
		index,
		scope(method: Method) {
			let value = scopes.get(method);
			if (!value) {
				check();
				value = methodScope(method, index);
				scopes.set(method, value);
			}
			return value;
		},
	};
}

export type CallScopeIndex = ReturnType<typeof createCallScopeIndex>;

/** Keep declarations and compact exported return values, never the provider's call graph. */
export type CommonMethodIndex = Pick<CallFacts, 'methods' | 'complete'> & {
	readResult?: (name: string, check: () => void) => ProviderResult | undefined;
};
export function commonMethodSnapshot(analysis: BslAnalysisResult, check: () => void): CommonMethodIndex | undefined {
	if (analysis.status !== 'ready') { return undefined; }
	const ix = indexModel(analysis.model, check), methods = new Map<string, CallMethod[]>();
	const model = analysis.model;
	let guards: ReturnType<typeof compilationConditions> | undefined;
	const bodies = new Map<string, ProviderBody>(), moduleVars = new Set<string>();
	let from = 0;
	for (const body of analysis.model.bodies) {
		if (body.kind !== 'procedure' && body.kind !== 'function') { continue; }
		for (; from < body.headerStart.codeIndex; from++) {
			check();
			if (/^(?:перем|var)$/iu.test(ix.ts[from].text)) { variableNames(ix.ts, from, moduleVars, moduleVars); }
		}
		from = body.boundary.codeIndex + 1;
		const scope = methodScope(body as Method, ix, true), m = scope.method, key = m.name.toLowerCase();
		if (ix.complete && m.exported && m.signature?.kind === 'function') {
			const candidate = providerBody(scope, ix, check);
			if (candidate) { bodies.set(key, candidate); }
		}
		if (m.conditional) {
			guards ??= compilationConditions(model, check);
			const mask = guards.at(body.headerStart.codeIndex), client = guards.side('client'), server = guards.side('server');
			m.compileMask = (mask & client ? 1 : 0) | (mask & server ? 2 : 0);
			const certain = guards.guaranteed(body.headerStart.codeIndex);
			m.guaranteedMask = ((certain & client) === client ? 1 : 0) | ((certain & server) === server ? 2 : 0);
		}
		methods.set(key, [...methods.get(key) ?? [], m]);
	}
	return { methods, complete: ix.complete, ...(bodies.size && { readResult: providerReader(bodies, methods, moduleVars) }) };
}

export function commonMethodIndex(analysis: BslAnalysisResult, check: () => void): CallFacts['methods'] | undefined {
	return commonMethodSnapshot(analysis, check)?.methods;
}

/** Index call sites in the *existing* module token/body model. Delimiters and argument spans are local to each call. */
export function callFacts(analysis?: BslAnalysisResult, check: () => void = () => {}, prepared?: CallScopeIndex): CallFacts {
	const methods = new Map<string, CallMethod[]>(), calls: CallSite[] = [];
	if (!analysis || analysis.status !== 'ready') { return { complete: !analysis, methods, calls }; }
	const caller = prepared ?? createCallScopeIndex(analysis.model, check);
	const ix = caller.index, { ts, pairs, context } = ix;
	const { bodies } = analysis.model;
	const scopes: ReturnType<typeof methodScope>[] = [];
	for (const body of bodies) {
		check();
		if (!('name' in body)) { continue; }
		const scope = caller.scope(body);
		scopes.push(scope);
		appendGroup(methods, scope.method.name.toLowerCase(), scope.method);
	}
	const moduleVars = new Set<string>(), strictModuleVars = new Set<string>();
	let nextScope = 0;
	for (let i = 0; i < ts.length; i++) {
		check();
		const scope = scopes[nextScope];
		if (scope?.head === i) { i = scope.end; nextScope++; continue; }
		if (/^(?:перем|var)$/iu.test(ts[i].text)) { variableNames(ts, i, moduleVars, strictModuleVars); }
	}
	type Loop = NonNullable<CallSite['loop']>;
	let complete = ix.complete;
	for (const s of scopes) {
		const { method, params, declared, bareWrites, head, end } = s;
		const moduleNames = method.noContext ? noNames : moduleVars;
		const writes = new Set<string>(), aliases = new Map<string, CallExpression>();
		const invalidate = new Map<number, Set<string>>();
		const loops: Loop[] = [];
		let depth = 0, nextBody = s.bodyId + 1;
		function bound(x: CallExpression): CallExpression {
			if (x.type !== 'path') { return x; }
			const root = x.root.toLowerCase(), alias = aliases.get(root);
			if (!x.steps.length && alias) { return alias; }
			return writes.has(root) || declared.has(root) || params.has(root) || moduleNames.has(root) || method.noContext ? unknown : x;
		}
		for (let i = head + 1; i < end; i++) {
			check(); const t = ts[i], prev = ts[i - 1];
			if (prev.text === ')' && invalidate.size) {
				const escapes = invalidate.get(i);
				if (escapes) {
					for (const v of escapes) { aliases.delete(v); }
					invalidate.delete(i);
				}
			}
			if (t.keyword) {
				switch (t.keyword) {
					case 'if': case 'for': case 'while': case 'try':
						if (t.keyword === 'while') {
							loops.push({ id: nextBody, kind: 'while', keywordRange: t.range, phase: 'condition' });
						} else if (t.keyword === 'for') {
							const v = /^(?:each|каждого)$/iu.test(ts[i + 1]?.text ?? '') ? ts[i + 2] : ts[i + 1];
							if (identifier(v)) { writes.add(lower(v)); }
						}
						nextBody++; depth++; aliases.clear(); break;
					case 'elsif': case 'else': case 'except':
						nextBody++; aliases.clear(); break;
					case 'do': {
						// No other body can open between the loop keyword and Do.
						const id = nextBody - 1, body = bodies[id], keywordRange = body.headerStart.range;
						if (body.kind === 'for') { loops.push({ id, kind: 'for', keywordRange, phase: 'body' }); }
						else { loops[loops.length - 1] = { id, kind: 'while', keywordRange, phase: 'body' }; }
						break;
					}
					case 'endif': case 'enddo': case 'endtry':
						if (t.keyword === 'enddo') { loops.pop(); }
						depth--; aliases.clear(); break;
				}
			} else if (t.kind === 'preprocessor') {
				aliases.clear();
			}
			const first = i === head + 1 || statementBoundary(prev);
			if (first && identifier(t) && ts[i + 1]?.text === '=') {
				const n = lower(t), reassigned = writes.has(n); writes.add(n); aliases.delete(n);
				if (!reassigned && !params.has(n) && !moduleNames.has(n) && !context[i] && depth === 0) {
					let tail = i + 2;
					// Find a statement terminator without traversing nested expressions.
					while (tail < end && ts[tail].text !== ';' && !ts[tail].keyword && ts[tail].kind !== 'preprocessor' &&
						ts[tail].kind !== 'annotation') { tail = (pairs.get(tail) ?? tail) + 1; }
					const value = bound(expression(ts, pairs, i + 2, tail));
					if (value.type !== 'unknown') { aliases.set(n, value); }
				}
			}
			if (!identifier(t) || ts[i + 1]?.text !== '(' || newWord(prev) ||
				excludedCallWord(t.text)) { continue; }
			const open = i + 1, close = pairs.get(open);
			if (close === undefined || close >= end) { complete = false; continue; }
			const dotted = prev?.text === '.', receiver = dotted && identifier(ts[i - 2]) ? ts[i - 2] : undefined;
			const computed = dotted && (!receiver || ts[i - 3]?.text === '.');
			const root = receiver ? lower(receiver) : undefined;
			const shadowed = !!root && (writes.has(root) || params.has(root) || declared.has(root) || moduleNames.has(root));
			const conditional = context[i];
			const mode: Side = method.conditional || conditional && (conditional.mask === 3 || !(sideMask(method.side) & conditional.mask)) ? 'unknown'
				: method.side === 'both' && conditional ? (conditional.mask === 1 ? 'client' : 'server') : method.side;
			const target = dotted ? undefined : methods.get(lower(t));
			const global = !dotted && !target?.length && !conditional && !method.conditional &&
				!declared.has(lower(t)) && !params.has(lower(t)) && !moduleNames.has(lower(t)) && !bareWrites.has(lower(t)) &&
				!['.', '['].includes(ts[close + 1]?.text) ? platformMethod(t.text) : undefined;
			const byValue = target?.length === 1 && !target[0].conditional ? target[0].byValue : undefined;
			const args: CallSite['args'][number][] = [];
			let earlierCall = false, currentHasCall = false;
			let start = open + 1, index = 0;
			for (let at = start; at <= close; at++) {
				check();
				if (at !== close && ts[at].text !== ',') { if (ts[at].text === '(' && !newWord(ts[at - 1])) { currentHasCall = true; }
					at = pairs.get(at) ?? at; continue; }
				if (at > start) {
					const raw = expression(ts, pairs, start, at);
					const literal = at === start + 1 && ts[start].kind === 'string'
						&& /^"(?:[^"]|"")*"$/u.test(ts[start].text) ? ts[start].text.slice(1, -1).replaceAll('""', '"') : undefined;
					args.push({ index, from: start, end: at, ...(literal !== undefined && { literalString: literal }), range: { start: ts[start].range.start, end: ts[at - 1].range.end }, expression:
						earlierCall && raw.type === 'path' && aliases.has(raw.root.toLowerCase()) ? unknown : bound(raw) });
					if (raw.type === 'path' && !raw.steps.length && aliases.has(raw.root.toLowerCase()) && !byValue?.has(index)) {
						const escapes = invalidate.get(close + 1) ?? new Set<string>();
						escapes.add(raw.root.toLowerCase()); invalidate.set(close + 1, escapes);
					}
				}
				index++; start = at + 1; earlierCall ||= currentHasCall; currentHasCall = false;
			}
			let platform: PlatformCall | undefined;
			if (global && (mode === 'client' || mode === 'server') && (global.side === mode || global.side === 'both')) {
				if (global.kind === 'functionalOption') {
					platform = { kind: 'functionalOption', ...(close === open + 2 && { optionName: metadataNameLiteral(ts[open + 1]) }) };
				} else if (global.kind === 'queryBox') {
					platform = { kind: 'queryBox' };
				} else if (index === 1 && args.length === 1 && !strictModuleVars.has(lower(t)) &&
					methods.get(method.name.toLowerCase())?.length === 1) {
					platform = { kind: global.kind };
				}
			}
			const anchor = (receiver ?? t).range.start;
			const strictShadow = shadowed || !!root && (bareWrites.has(root) || strictModuleVars.has(root));
			const guardSide = method.conditional ? 'unknown' : !conditional ? undefined : conditional.guardMask === 1 ? 'client'
				: conditional.guardMask === 2 ? 'server' : 'unknown';
			// A parenthesized collection/bound expression and dynamic execution are not calls
			// to a BSL method. Still retain nested real calls and the existing argument projection.
			const neutralExcluded = !dotted && excludedNeutralWord(t.text);
			calls.push({ key: 'call:' + anchor.line + ':' + anchor.character, method: method.name, side: mode, callee: t.text, calleeToken: t,
				receiver: receiver?.text, computed, shadowed, args, ...(platform && { platform }), calleeRange: t.range,
				argumentCount: close === open + 1 ? 0 : index, receiverShadowed: strictShadow, guardSide, loop: loops.at(-1),
				...(neutralExcluded && { neutralExcluded: true as const }),
				...(conditional && { availabilityPath: ix.complete ? availabilityPath(conditional.availability) : 'other' as const }) });
		}
	}
	if (!complete) { for (const call of calls) { check(); delete call.platform; } }
	return { complete, calls, methods, source: { model: analysis.model, caller, moduleVars: strictModuleVars } };
}
