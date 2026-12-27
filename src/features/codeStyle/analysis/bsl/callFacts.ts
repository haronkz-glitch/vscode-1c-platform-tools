import type { FlowProviderExport } from '../../contracts/bslFlow';
import type { BslCallFact, BslCallSide, BslExportFact } from '../../contracts/bslCalls';
import type { RangeDto } from '../../contracts/diagnostics';
import { metadataNameLiteral, platformMethod, type PlatformCall } from './platformCalls';
import { createBranchTracker } from './branchTracker';
import type { BslAnalysisResult, BslBody, BslModel, BslToken } from './types';

type Method = Extract<BslBody, { name: BslToken }>;
export type Side = BslCallSide;
export interface CallMethod { name: string; side: Side; noContext: boolean; exported: boolean; conditional: boolean; byValue: ReadonlySet<number>;
	parameters?: () => FlowProviderExport['parameters']; signature?: Omit<BslExportFact, 'name'>; explicitSide?: Side; availabilityGuard?: AvailabilityGuard; prospectiveSide?: Side; asynchronous?: true }
export type CallExpression = { type: 'unknown' } | { type: 'value'; name: string }
	| { type: 'path'; root: string; steps: readonly ({ field: string } | { index: true })[] };
export interface CallSite {
	key: string; method: string; side: Side; callee: string; receiver?: string; shadowed: boolean; computed: boolean;
	calleeToken: BslToken; calleeRange: RangeDto; argumentCount: number; receiverShadowed: boolean;
	loop?: BslCallFact['loop']; guardSide?: 'client' | 'server' | 'unknown';
	availabilityPath?: 'server' | 'non-mobile' | 'other';
	/** Legacy argument projection keeps its prior scope; these are not neutral direct call sites. */
	neutralExcluded?: true;
	platform?: PlatformCall;
	args: readonly { index: number; range: RangeDto; expression: CallExpression; literalString?: string }[];
}
export interface CallFacts {
	complete: boolean;
	calls: readonly CallSite[];
	methods: ReadonlyMap<string, readonly CallMethod[]>;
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
	const ts = model.codeTokens, pos = new Map<BslToken, number>(), pairs = new Map<number, number>();
	const stack: number[] = [], active: number[] = [], guardActive: number[] = [], condition: boolean[] = [];
	const availability = new Array<Availability>(ts.length);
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
	let mask = 3, guardMask = 7, depth = 0, complete = true;
	const parent = new Array<number>(ts.length);
	for (const [i, t] of ts.entries()) {
		check(); pos.set(t, i);
		if (t.kind === 'preprocessor') {
			const word = t.text.match(/^#\s*([\p{L}\p{M}\p{N}_]+)/u)?.[1].toLowerCase();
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
				// Invalidate the entire outer frame, including sites before a later Else/ElseIf.
				// An interior frame does not affect the guard on the method declaration.
				outerGuard.valid = false;
			}
			mask = track(t); guardMask = trackGuard(t);
		}
		active.push(mask); guardActive.push(guardMask); condition.push(depth > 0);
		// Store a reference to one frame per simple outer guard, not a copy per call site.
		// Finish/alternative-branch information is available only after the complete index pass.
		if (depth) { availability[i] = depth === 1 ? outerGuard ?? 'other' : 'other'; }
		parent[i] = stack.at(-1) ?? -1;
		if (t.text === '(' || t.text === '[') { stack.push(i); }
		else if (t.text === ')' || t.text === ']') {
			const start = stack.pop();
			if (start === undefined || (ts[start].text === '(') !== (t.text === ')')) { complete = false; stack.length = 0; }
			else { pairs.set(start, i); }
		} else if ((t.text === ';' || t.kind === 'preprocessor' || t.kind === 'annotation' || t.keyword?.startsWith('end')) && stack.length) {
			complete = false; stack.length = 0;
		}
	}
	return { ts, pos, pairs, parent, active, guardActive, condition, availability, complete: complete && !stack.length };
}
function expression(ts: readonly BslToken[], pairs: ReadonlyMap<number, number>, start: number, end: number): CallExpression {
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
	const { ts, pos, pairs, parent } = ix, from = pos.get(m.headerStart)!, head = pos.get(m.headerEnd)!, end = pos.get(m.boundary)!;
	const declared = new Set<string>(), params = new Set<string>(), bareWrites = new Set<string>();
	const byValue = new Set<number>();
	let nextName = true, arg = 0;
	for (let i = from + 3; i < head; i++) {
		if (parent[i] !== from + 2) { continue; }
		if (ts[i].text === ',') { nextName = true; arg++; }
		else if (nextName && /^(?:знач|val)$/iu.test(ts[i].text)) { byValue.add(arg); }
		else if (nextName && identifier(ts[i]) && !/^(?:знач|val)$/iu.test(ts[i].text)) { params.add(lower(ts[i])); nextName = false; }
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
	const method: CallMethod = { name: m.name.text, ...mode, exported: ts[head].keyword === 'export', conditional: ix.condition[from], byValue, ...(asynchronous && {asynchronous:true}),
		signature: signature(m.kind, ix, from + 2), ...(annotations.length && { explicitSide: mode.side, prospectiveSide:
			annotations.length === 1 && /^(?:atclientatserver|наклиентенасервере)$/u.test(directive) ? 'both' : mode.side }),
		...(ix.complete && availabilityPath(ix.availability[from]) === 'non-mobile' && { availabilityGuard: nonMobileGuard }) };
	if (method.signature) {
		const start=from+2, finish=pairs.get(start)!;
		const header=ts.slice(start,finish+1), kind=m.kind;
		method.parameters=() => { const out:NonNullable<FlowProviderExport['parameters']>[number][]=[];
			signature(kind,{ts:header,pairs:new Map([[0,header.length-1]])},0,out); return out; };
	}
	return { method, params, declared, bareWrites, head, end, pairs };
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

/** Common modules only need declarations, never their call graph or argument facts. */
export type CommonMethodIndex = Pick<CallFacts, 'methods' | 'complete'>;
export function commonMethodSnapshot(analysis: BslAnalysisResult, check: () => void): CommonMethodIndex | undefined {
	if (analysis.status !== 'ready') { return undefined; }
	const ix = indexModel(analysis.model, check), methods = new Map<string, CallMethod[]>();
	for (const body of analysis.model.bodies) {
		if (body.kind !== 'procedure' && body.kind !== 'function') { continue; }
		const m = methodScope(body as Method, ix, true).method, key = m.name.toLowerCase();
		methods.set(key, [...methods.get(key) ?? [], m]);
	}
	return { methods, complete: ix.complete };
}

export function commonMethodIndex(analysis: BslAnalysisResult, check: () => void): CallFacts['methods'] | undefined {
	return commonMethodSnapshot(analysis, check)?.methods;
}

/** Index call sites in the *existing* module token/body model. Delimiters and argument spans are local to each call. */
export function callFacts(analysis?: BslAnalysisResult, check: () => void = () => {}, prepared?: CallScopeIndex): CallFacts {
	const methods = new Map<string, CallMethod[]>(), calls: CallSite[] = [];
	if (!analysis || analysis.status !== 'ready') { return { complete: !analysis, methods, calls }; }
	const caller = prepared ?? createCallScopeIndex(analysis.model, check);
	const ix = caller.index, { ts, pos, pairs, parent } = ix;
	const scopes = analysis.model.bodies.filter((b): b is Method => b.kind === 'function' || b.kind === 'procedure').map(b => caller.scope(b));
	const moduleVars = new Set<string>(), strictModuleVars = new Set<string>(), spanEnds = new Map(scopes.map(s => [s.head, s.end]));
	for (let i = 0; i < ts.length; i++) {
		check(); if (spanEnds.has(i)) { i = spanEnds.get(i)!; continue; }
		if (/^(?:перем|var)$/iu.test(ts[i].text)) { variableNames(ts, i, moduleVars, strictModuleVars); }
	}
	const nested = new Set<number>(), nesting = new Int32Array(ts.length + 1);
	type Loop = NonNullable<CallSite['loop']>;
	const pushLoop = new Map<number, Loop>(), whileBody = new Map<number, Loop>(), popLoop = new Set<number>();
	// A straight-line alias is sound only outside branching/loops; invalidate after a potentially by-ref use.
	for (const b of analysis.model.bodies) {
		if (b.kind !== 'procedure' && b.kind !== 'function') {
			const start = pos.get(b.headerStart)!, end = pos.get(b.boundary)!;
			nested.add(start); nested.add(end); nesting[start]++; nesting[end]--;
			if (b.kind === 'for' || b.kind === 'while') {
				const body: Loop = { id: b.constructIndex, kind: b.kind, keywordRange: b.headerStart.range, phase: 'body' };
				const headerEnd = pos.get(b.headerEnd)!;
				if (b.kind === 'for') { pushLoop.set(headerEnd, body); }
				else { pushLoop.set(start, { ...body, phase: 'condition' }); whileBody.set(headerEnd, body); }
				popLoop.add(end);
			}
		}
	}
	for (let i = 1; i < ts.length; i++) { nesting[i] += nesting[i - 1]; }
	let complete = ix.complete;
	for (const {method} of scopes) {
		const key = method.name.toLowerCase(), defs = methods.get(key) ?? [];
		defs.push(method); methods.set(key, defs);
	}
	for (const s of scopes) {
		const { method, params, declared, bareWrites, head, end } = s;
		const moduleNames = method.noContext ? noNames : moduleVars;
		const writes = new Set<string>(), aliases = new Map<string, CallExpression>();
		const invalidate = new Map<number, Set<string>>();
		const loops: Loop[] = [];
		function bound(x: CallExpression): CallExpression {
			if (x.type !== 'path') { return x; }
			const root = x.root.toLowerCase(), alias = aliases.get(root);
			if (!x.steps.length && alias) { return alias; }
			return writes.has(root) || declared.has(root) || params.has(root) || moduleNames.has(root) || method.noContext ? unknown : x;
		}
		for (let i = head + 1; i < end; i++) {
			check(); const t = ts[i], prev = ts[i - 1];
			if (popLoop.has(i)) { loops.pop(); }
			const push = pushLoop.get(i), body = whileBody.get(i);
			if (push) { loops.push(push); }
			if (body) { loops[loops.length - 1] = body; }
			for (const v of invalidate.get(i) ?? []) { aliases.delete(v); }
			if (t.kind === 'preprocessor' || nested.has(i)) { aliases.clear(); }
			const first = i === head + 1 || statementBoundary(prev);
			if (t.keyword === 'for') {
				const v = /^(?:each|каждого)$/iu.test(ts[i + 1]?.text ?? '') ? ts[i + 2] : ts[i + 1];
				if (identifier(v)) { writes.add(lower(v)); aliases.delete(lower(v)); }
			}
			if (first && identifier(t) && ts[i + 1]?.text === '=') {
				const n = lower(t), reassigned = writes.has(n); writes.add(n); aliases.delete(n);
				if (!reassigned && !params.has(n) && !moduleNames.has(n) && !ix.condition[i] && !nesting[i]) {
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
			const mode: Side = method.conditional || ix.condition[i] && (ix.active[i] === 3 || !(sideMask(method.side) & ix.active[i])) ? 'unknown'
				: method.side === 'both' && ix.condition[i] ? (ix.active[i] === 1 ? 'client' : 'server') : method.side;
			const target = dotted ? undefined : methods.get(lower(t));
			const global = !dotted && !target?.length && !ix.condition[i] && !method.conditional &&
				!declared.has(lower(t)) && !params.has(lower(t)) && !moduleNames.has(lower(t)) && !bareWrites.has(lower(t)) &&
				!['.', '['].includes(ts[close + 1]?.text) ? platformMethod(t.text) : undefined;
			const platform: PlatformCall | undefined = global?.side === mode
				? global.kind === 'queryBox' ? { kind: 'queryBox' } : { kind: 'functionalOption',
					...(close === open + 2 && { optionName: metadataNameLiteral(ts[open + 1]) }) }
				: undefined;
			const byValue = target?.length === 1 && !target[0].conditional ? target[0].byValue : undefined;
			const args: CallSite['args'][number][] = [];
			let earlierCall = false, currentHasCall = false;
			let start = open + 1, index = 0;
			for (let at = start; at <= close; at++) {
				check();
				if (at !== close && (ts[at].text !== ',' || parent[at] !== open)) { if (ts[at].text === '(' && !newWord(ts[at - 1])) { currentHasCall = true; }
					at = pairs.get(at) ?? at; continue; }
				if (at > start) {
					const raw = expression(ts, pairs, start, at);
					const literal = at === start + 1 && ts[start].kind === 'string'
						&& /^"(?:[^"]|"")*"$/u.test(ts[start].text) ? ts[start].text.slice(1, -1).replaceAll('""', '"') : undefined;
					args.push({ index, ...(literal !== undefined && { literalString: literal }), range: { start: ts[start].range.start, end: ts[at - 1].range.end }, expression:
						earlierCall && raw.type === 'path' && aliases.has(raw.root.toLowerCase()) ? unknown : bound(raw) });
					if (raw.type === 'path' && !raw.steps.length && aliases.has(raw.root.toLowerCase()) && !byValue?.has(index)) {
						const escapes = invalidate.get(close + 1) ?? new Set<string>();
						escapes.add(raw.root.toLowerCase()); invalidate.set(close + 1, escapes);
					}
				}
				index++; start = at + 1; earlierCall ||= currentHasCall; currentHasCall = false;
			}
			const anchor = (receiver ?? t).range.start;
			const strictShadow = shadowed || !!root && (bareWrites.has(root) || strictModuleVars.has(root));
			const guardSide = method.conditional ? 'unknown' : !ix.condition[i] ? undefined : ix.guardActive[i] === 1 ? 'client'
				: ix.guardActive[i] === 2 ? 'server' : 'unknown';
			// A parenthesized collection/bound expression and dynamic execution are not calls
			// to a BSL method. Still retain nested real calls and the existing argument projection.
			const neutralExcluded = !dotted && excludedNeutralWord(t.text);
			calls.push({ key: 'call:' + anchor.line + ':' + anchor.character, method: method.name, side: mode, callee: t.text, calleeToken: t,
				receiver: receiver?.text, computed, shadowed, args, ...(platform && { platform }), calleeRange: t.range,
				argumentCount: close === open + 1 ? 0 : index, receiverShadowed: strictShadow, guardSide, loop: loops.at(-1),
				...(neutralExcluded && { neutralExcluded: true as const }),
				...(ix.condition[i] && { availabilityPath: ix.complete ? availabilityPath(ix.availability[i]) : 'other' as const }) });
		}
	}
	if (!complete) { for (const call of calls) { check(); delete call.platform; } }
	return { complete, calls, methods };
}
