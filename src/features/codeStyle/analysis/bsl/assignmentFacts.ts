import type { AssignmentRhsForm, VariableAssignmentNameFact, VariableBinding, VariableDeclarationFact } from '../../contracts/bslNames';
import { callFacts, type CallFacts } from './callFacts';
import { platformMethod } from './platformCalls';
import { identifierWords } from './identifierWords';
import type { RangeDto } from '../../contracts/diagnostics';
import { createBranchTracker } from './branchTracker';
import type { BslAnalysisResult, BslBody, BslToken } from './types';

type Context = 'client' | 'server' | 'client-server-context' | 'no-context' | 'unknown';
type Binding = 'parameter' | 'module-variable' | 'local-variable' | 'none' | 'unknown';
export interface BslAssignmentFact {
	readonly key: string;
	readonly name: string;
	readonly range: RangeDto;
	readonly methodName?: string;
	readonly context: Context;
	readonly explicitBinding: Binding;
	readonly rhsType?: string;
	readonly rhsCertain: boolean;
	readonly rhsFunctionalOption?: string;
}
export interface BslAssignmentFacts {
	readonly complete: boolean;
	readonly assignments: readonly BslAssignmentFact[];
}

const client = 1, server = 2, both = client | server;
const aliases = new Map<string, Context>([
	['наклиенте', 'client'], ['atclient', 'client'], ['насервере', 'server'], ['atserver', 'server'],
	// AtClientAtServer is valid in a command module, not in a managed form (§4.8.1.3).
	['наклиентенасерверебезконтекста', 'no-context'], ['atclientatservernocontext', 'no-context'],
	['насерверебезконтекста', 'no-context'], ['atservernocontext', 'no-context'],
]);
const constructors = new Map([
	['array', 'Array'], ['массив', 'Array'], ['structure', 'Structure'], ['структура', 'Structure'],
	['fixedstructure', 'FixedStructure'], ['фиксированнаяструктура', 'FixedStructure'],
]);
const lower = (t: Pick<BslToken, 'text'>) => t.text.toLowerCase();
const name = (t?: BslToken) => t?.kind === 'word' && !t.keyword && /^[\p{L}_]/u.test(t.text);
const mask = (context?: Context) => context === 'client' ? client : context === 'server' ? server : both;
const dangling = (t: BslToken) => /^(?:[+*/%=<>.?-]|and|or|not|new|и|или|не|новый)$/iu.test(t.text);
const binaryWord = /^(?:and|or|и|или)$/iu;
const prefixWord = /^(?:not|new|await|не|новый|ждать)$/iu;
const valueToken = (t: BslToken) => t.kind === 'word' || t.kind === 'string' || t.kind === 'date';
const directive = (t: BslToken) => /^[#&]\s*([\p{L}\p{M}\p{N}_]+)/u.exec(t.text)?.[1].toLowerCase();

/** Only a complete expression can prove its type. Paired brackets also distinguish a constructor from a chained call. */
interface ExpressionFact {
	readonly valid: boolean;
	readonly type?: string;
	readonly form?: AssignmentRhsForm;
	readonly bareCallKey?: string;
}

/** Consume a complete ordinary access chain using the same balanced pairs as expression(). */
function terminalForm(tokens: readonly BslToken[], start: number, end: number, pairs: ReadonlyMap<number, number>, check: () => void): AssignmentRhsForm | undefined {
	if (!name(tokens[start]) || /^(?:новый|new|не|not|ждать|await)$/iu.test(tokens[start].text)) { return; }
	let i = start + 1;
	let plainPath: string[] | undefined = [tokens[start].text];
	let form: AssignmentRhsForm | undefined;
	if (tokens[i]?.text === '(') {
		const close = pairs.get(i);
		if (close === undefined) { return; }
		i = close + 1; plainPath = undefined;
	}
	while (i < end) {
		check();
		if (tokens[i].text === '[') {
			const close = pairs.get(i);
			if (close === undefined || close === i + 1) { return; }
			i = close + 1; plainPath = undefined; form = undefined;
			continue;
		}
		if (tokens[i].text !== '.' || !name(tokens[i + 1])) { return; }
		const member = tokens[i + 1].text;
		i += 2;
		if (tokens[i]?.text === '(') {
			const close = pairs.get(i);
			if (close === undefined) { return; }
			form = { kind: 'terminalCall', name: member, hasArguments: close > i + 1,
				...(plainPath?.length === 2 ? { directReceiverPath: [plainPath[0], plainPath[1]] as const } : {}) };
			i = close + 1; plainPath = undefined;
		} else {
			form = { kind: 'terminalProperty', name: member };
			plainPath?.push(member);
		}
	}
	return i === end ? form : undefined;
}

function expression(tokens: readonly BslToken[], start: number, end: number, check: () => void, rhsForm = false, legacyTypes = true): ExpressionFact {
	const pairs = new Map<number, number>(), stack: number[] = [];
	if (start >= end) { return { valid: false }; }
	for (let i = start; i < end; i++) {
		check();
		const token = tokens[i], { text } = token;
		if (i > start) {
			const previous = tokens[i - 1];
			if ((text === ',' || text === ')' || text === ']') && dangling(previous)) { return { valid: false }; }
			// Adjacent values need a separator even in a balanced constructor argument list.
			if (valueToken(token) && !binaryWord.test(text) &&
				(valueToken(previous) || previous.text === ')' || previous.text === ']') &&
				!binaryWord.test(previous.text) && !prefixWord.test(previous.text) &&
				!(previous.kind === 'string' && token.kind === 'string' && text.startsWith('|'))) {
				return { valid: false };
			}
		}
		if (text === '(' || text === '[') { stack.push(i); }
		if (text === ')' || text === ']') {
			const open = stack.pop();
			if (open === undefined || (tokens[open].text === '(') !== (text === ')')) { return { valid: false }; }
			pairs.set(open, i);
		}
		if (text === ',' && !stack.length) { return { valid: false }; }
	}
	// The enclosing method may close without a semicolon, but a dangling operator is not an assignment.
	const last = tokens[end - 1];
	if (stack.length || (last.kind === 'symbol' && last.text !== ')' && last.text !== ']')
		|| dangling(last)) { return { valid: false }; }
	while (tokens[start]?.text === '(' && pairs.get(start) === end - 1) { start++; end--; }
	if (start >= end) { return { valid: false }; }
	const first = tokens[start];
	if (!legacyTypes && !rhsForm) { return { valid: true }; }
	if (legacyTypes && end === start + 1) {
		if (/^(?:истина|ложь|true|false)$/iu.test(first.text)) { return { valid: true, type: 'Boolean' }; }
		if (first.kind === 'date' && /^'\d{4}(?:\d{2}){2,5}'$/u.test(first.text)) { return { valid: true, type: 'Date' }; }
	}
	if (legacyTypes && first.kind === 'string' && tokens[end - 1].text.endsWith('"')
		&& tokens.slice(start + 1, end).every(t => t.kind === 'string' && t.text.startsWith('|'))) {
		return { valid: true, type: 'String' };
	}
	const n = start + Number(first.text === '-' || first.text === '+');
	if (legacyTypes && n < end && /^\d+$/u.test(tokens[n].text) && (end === n + 1 ||
		(end === n + 3 && tokens[n + 1].text === '.' && /^\d+$/u.test(tokens[n + 2].text)))) {
		return { valid: true, type: 'Number' };
	}
	if (/^(?:новый|new)$/iu.test(first.text) && name(tokens[start + 1])
		&& (end === start + 2 || (tokens[start + 2]?.text === '(' && pairs.get(start + 2) === end - 1))) {
		return { valid: true, ...(legacyTypes ? { type: constructors.get(lower(tokens[start + 1])) } : {}),
			...(rhsForm ? { form: { kind: 'constructor', name: tokens[start + 1].text } as const } : {}) };
	}
	if (legacyTypes && name(first) && platformMethod(first.text)?.kind === 'functionalOption' &&
		tokens[start + 1]?.text === '(' && pairs.get(start + 1) === end - 1) {
		const { line, character } = first.range.start;
		return { valid: true, bareCallKey: 'call:' + line + ':' + character };
	}
	return { valid: true, ...(rhsForm ? { form: terminalForm(tokens, start, end, pairs, check) } : {}) };
}

interface Declaration { sides: number; uncertain: boolean }
interface Scope {
	methodName?: string;
	context: Context;
	params: Set<string>;
	variables: Map<string, Declaration[]>;
}
function scope(context: Context, methodName?: string): Scope {
	return { context, methodName, params: new Set(), variables: new Map() };
}
function methodParameters(s: Scope, ts: readonly BslToken[], start: number, end: number, check: () => void, observe?: (t: BslToken) => void) {
	// Header already balanced by analyzeBsl. Commas inside a parameter's default expression are not delimiters.
	let depth = 0, expectName = true;
	for (let i = start; i < end; i++) {
		check();
		const t = ts[i];
		if (!depth && expectName && name(t) && !/^(?:знач|val)$/iu.test(t.text)) {
			s.params.add(lower(t)); observe?.(t); expectName = false;
		}
		if (t.text === '(' || t.text === '[') { depth++; }
		if (t.text === ')' || t.text === ']') { depth--; }
		if (!depth && t.text === ',') { expectName = true; }
	}
}
interface Pending {
	scope: Scope; sides: number; context: Context; lhs: BslToken; rhsType?: string; bareCallKey?: string;
}
function explicit(p: Pending, module: Scope): Binding {
	const key = lower(p.lhs);
	if (p.scope.params.has(key)) { return 'parameter'; }
	for (const s of p.scope === module || p.context === 'no-context' ? [p.scope] : [p.scope, module]) {
		const declarations = s.variables.get(key)?.filter(d => d.sides & p.sides);
		if (declarations?.length) {
			return declarations.some(d => !d.uncertain && (p.sides & d.sides) === p.sides)
				? s === module ? 'module-variable' : 'local-variable' : 'unknown';
		}
	}
	return p.context === 'unknown' ? 'unknown' : 'none';
}

interface NamingSelection { readonly names: boolean; readonly rhs: boolean }
export type VariableNameFactsResult =
	| { readonly status: 'ready'; readonly declarations: readonly VariableDeclarationFact[]; readonly assignments: readonly VariableAssignmentNameFact[] }
	| { readonly status: 'skipped'; readonly reason: string };
interface NamingScope {
	key: string;
	baseDepth: number;
	noContext: boolean;
	intercepted: boolean;
	parameters: Set<string>;
	variables: Map<string, boolean[]>;
}
function namingScope(key: string, baseDepth = 0, noContext = false, intercepted = false): NamingScope {
	return { key, baseDepth, noContext, intercepted, parameters: new Set(), variables: new Map() };
}
interface NamingPending {
	scope: NamingScope; token: BslToken; form?: AssignmentRhsForm;
}
const regularAnnotations = new Set([
	...aliases.keys(), 'наклиентенасервере', 'atclientatserver',
]);
function binding(p: {scope:NamingScope;token:Pick<BslToken, 'text'>}, module: NamingScope): { owner: NamingScope; kind: VariableBinding } {
	const k = lower(p.token);
	if (p.scope.parameters.has(k)) { return { owner: p.scope, kind: 'parameter' }; }
	for (const owner of p.scope === module ? [module] : [p.scope, module]) {
		const defs = owner.variables.get(k);
		if (!defs?.length) { continue; }
		if (defs.length !== 1 || defs[0] || (owner === module && p.scope.noContext)) {
			return { owner: p.scope, kind: 'unknown' };
		}
		return { owner, kind: owner === module ? 'module-variable' : 'local-variable' };
	}
	return { owner: p.scope, kind: 'none' };
}
function byPosition(a: { range: RangeDto }, b: { range: RangeDto }): number {
	return a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;
}

/** Lexical BSL facts, independent of the caller's rule. No file reads, form data, or new parse. */
export function assignmentFacts(analysis: BslAnalysisResult | undefined, check: () => void = () => {}, getCalls?: () => CallFacts): BslAssignmentFacts {
	check();
	if (!analysis || analysis.status !== 'ready') { return { complete: !analysis, assignments: [] }; }
	return scanAssignments(analysis, check, undefined, getCalls).legacy;
}

export function collectVariableNameFacts(analysis: BslAnalysisResult, selection: NamingSelection, check: () => void): VariableNameFactsResult {
	check();
	if (!selection.names && !selection.rhs) { return { status: 'ready', declarations: [], assignments: [] }; }
	if (analysis.status !== 'ready') { return { status: 'skipped', reason: analysis.reason }; }
	return scanAssignments(analysis, check, selection).naming!;
}

/** The two projections share statement boundaries, declarations and expression validation.
 * The legacy form projection keeps its original side masks and its independent completeness status. */
function scanAssignments(analysis: Extract<BslAnalysisResult, { status: 'ready' }>, check: () => void, selection?: NamingSelection, getCalls?: () => CallFacts, onScope?: (scope:NamingScope, module:NamingScope) => void):
	{ legacy: BslAssignmentFacts; naming?: VariableNameFactsResult } {
	const { codeTokens: ts, bodies } = analysis.model;
	const headers = new Map<BslToken, BslBody>(), ends = new Set<BslToken>();
	for (const b of bodies) { check(); headers.set(b.headerStart, b); ends.add(b.boundary); }
	const module = scope('unknown'), pending: Pending[] = [];
	let current = module, start = 0, conditionDepth = 0, active = both, complete = true;
	let annotation: Context | undefined, interrupted = false, depth = 0;
	const nm = selection && namingScope('module'), namedPending: NamingPending[] = [], iterations: NamingPending[] = [];
	const declarations: VariableDeclarationFact[] = [];
	if (nm) { onScope?.(nm,nm); }
	let lexical = nm, namingComplete = true, intercepted = false, noContext = false;
	function observeDeclaration(t: BslToken, kind: VariableDeclarationFact['kind']) {
		if (!lexical) { return; }
		const k = lower(t);
		if (kind === 'parameter') { lexical.parameters.add(k); }
		else {
			const defs = lexical.variables.get(k) ?? [];
			defs.push(conditionDepth !== lexical.baseDepth);
			lexical.variables.set(k, defs);
		}
		if (selection?.names) {
			declarations.push({ scopeKey: lexical.key, name: t.text, range: t.range, kind,
				interceptedParameter: kind === 'parameter' && lexical.intercepted });
		}
	}
	// In file mode several compiler flags can be set together. Do not infer exclusivity from "Client"/"Server".
	const track = createBranchTracker(both, flag =>
		/^(?:тонкийклиент|thinclient|вебклиент|webclient)$/u.test(flag) ? [client, both] : undefined);
	function consume(end: number) {
		check();
		const first = ts[start];
		if (interrupted || end <= start || !first || (!active && !selection)) { return; }
		if (/^(?:перем|var)$/iu.test(first.text)) {
			// Form module variables without a compilation directive are server variables.
			const sides = active & mask(annotation ?? (current === module ? 'server' : current.context));
			for (let i = start + 1; i < end; i++) {
				check();
				if ((i === start + 1 || ts[i - 1].text === ',') && name(ts[i])) {
					observeDeclaration(ts[i], current === module ? 'module-variable' : 'local-variable');
					if (active && !selection) {
						const k = lower(ts[i]), defs = current.variables.get(k) ?? [];
						defs.push({ sides, uncertain: !!conditionDepth || annotation === 'unknown' });
						current.variables.set(k, defs);
					}
				}
			}
			return;
		}
		if (!name(first) || ts[start + 1]?.text !== '=') { return; }
		const rhs = expression(ts, start + 2, end, check, selection?.rhs, !selection);
		if (!rhs.valid) {
			if (active && !selection) { complete = false; }
			if (selection) { namingComplete = false; }
			return;
		}
		if (lexical) { namedPending.push({ scope: lexical, token: first, form: rhs.form }); }
		if (selection || !active) { return; }
		const sides = active & mask(current.context);
		if (!sides) { return; }
		let context = current.context;
		if (current !== module && context !== 'unknown' && context !== 'no-context' && conditionDepth) {
			context = active === client ? 'client' : active === server ? 'server' : 'unknown';
		}
		pending.push({ scope: current, lhs: first, context, sides, rhsType: rhs.type, bareCallKey: rhs.bareCallKey });
	}
	for (let i = 0; i <= ts.length; i++) {
		check();
		const t = ts[i], header = headers.get(t);
		if (t?.text === ';' && depth > 0) {
			// A separator in an unfinished call is not a new statement. Resume at the next reliable boundary.
			interrupted = true; complete = false; namingComplete = false; continue;
		}
		if (!t || header || ends.has(t) || t.text === ';') {
			consume(i); interrupted = false; depth = 0;
			if (header) {
				let end = i;
				while (ts[end] !== header.headerEnd) { check(); end++; }
				if (header.kind === 'procedure' || header.kind === 'function') {
					current = scope(annotation ?? 'server', header.name.text);
					if (nm) {
						const point = header.headerStart.range.start;
						lexical = namingScope('method:' + point.line + ':' + point.character, conditionDepth, noContext, intercepted);
						onScope?.(lexical,nm);
					}
					methodParameters(current, ts, i + 3, ts[end].keyword === 'export' ? end - 1 : end, check,
						nm ? t => observeDeclaration(t, 'parameter') : undefined);
				} else if (selection?.names && lexical && header.kind === 'for') {
					const each = /^(?:каждого|each)$/iu.test(ts[i + 1]?.text ?? '');
					const at = i + (each ? 2 : 1), candidate = ts[at];
					if (name(candidate) && (each ? /^(?:из|in)$/iu.test(ts[at + 1]?.text ?? '') : ts[at + 1]?.text === '=')) {
						iterations.push({ scope: lexical, token: candidate });
					}
				}
				i = end; // header comparisons, loop variables, defaults never become assignments
			} else if (t?.keyword === 'endprocedure' || t?.keyword === 'endfunction') { current = module; lexical = nm; }
			annotation = undefined; intercepted = false; noContext = false; start = i + 1;
		} else if (t.kind === 'preprocessor' || t.kind === 'annotation') {
			if (i !== start) { interrupted = true; complete = false; namingComplete = false; } // directive splits an expression, not a new statement
			if (t.kind === 'preprocessor') {
				const word = directive(t);
				if (word === 'если' || word === 'if') { conditionDepth++; }
				if (word === 'конецесли' || word === 'endif') { conditionDepth--; }
				if (!selection) { active = track(t); }
				if (annotation !== undefined) { annotation = 'unknown'; }
			} else {
				const tag = directive(t) ?? '';
				const next = aliases.get(tag) ?? 'unknown';
				if (selection) { intercepted ||= !regularAnnotations.has(tag); noContext ||= next === 'no-context'; }
				annotation = annotation !== undefined && annotation !== next ? 'unknown' : next;
			}
			start = i + 1;
		} else if (i === start && (t.keyword === 'async' || (t.text === '~' && name(ts[i + 1]) && ts[i + 2]?.text === ':'))) {
			i += t.keyword === 'async' ? 0 : 2; start = i + 1;
		} else if (t.text === '(' || t.text === '[') { depth++; }
		else if (t.text === ')' || t.text === ']') { depth = Math.max(depth - 1, 0); }
	}
	const optionCalls = new Map<string, string>();
	if (complete && pending.some(p => p.bareCallKey)) {
		const facts = getCalls ? getCalls() : callFacts(analysis, check);
		if (facts.complete) {
			for (const site of facts.calls) {
				check();
				if (site.platform?.kind === 'functionalOption' && site.platform.optionName) {
					optionCalls.set(site.key, site.platform.optionName);
				}
			}
		}
	}
	const legacy = { complete, assignments: pending.map(p => {
		check();
		const { range, text } = p.lhs, explicitBinding = explicit(p, module);
		const rhsFunctionalOption = p.context === 'server' && p.bareCallKey ? optionCalls.get(p.bareCallKey) : undefined;
		return { key: 'assign:' + range.start.line + ':' + range.start.character, name: text, range,
			methodName: p.scope.methodName, context: p.context, explicitBinding, rhsType: p.rhsType, rhsCertain: !!p.rhsType,
			...(rhsFunctionalOption && { rhsFunctionalOption }) };
	}) };
	if (!nm || !selection) { return { legacy }; }
	if (!namingComplete) { return { legacy, naming: { status: 'skipped', reason: 'incomplete' } }; }
	// Bind after all declarations have been observed (including subsequent explicit declarations).
	for (const p of iterations) {
		check();
		const { owner, kind } = binding(p, nm);
		if (kind === 'unknown') { continue; }
		declarations.push({ scopeKey: owner.key, name: p.token.text, range: p.token.range, kind:'iterator',
			interceptedParameter: kind === 'parameter' && owner.intercepted });
	}
	declarations.sort(byPosition);
	const assignments: VariableAssignmentNameFact[] = namedPending.map(p => {
		check();
		const { owner, kind } = binding(p, nm);
		return {
			scopeKey: owner.key, name: p.token.text, range: p.token.range, explicitBinding: kind,
			interceptedParameter: kind === 'parameter' && owner.intercepted,
			...(selection.rhs ? { nameWords: identifierWords(p.token.text), ...(p.form ? { rhsForm: p.form } : {}) } : {}),
		};
	});
	return { legacy, naming: { status:'ready', declarations, assignments } };
}


/** Flow queries need to resolve arbitrary identifiers, not just assignment targets. */
export function flowBindings(model: import('./types').BslModel, check:()=>void) {
	const scopes = new Map<string,NamingScope>();
	let root: NamingScope | undefined;
	scanAssignments({status:'ready',model},check,{names:false,rhs:false},undefined,(s,m) => { scopes.set(s.key,s); root = m; });
	const resolve = (scopeKey:string | undefined, token:Pick<BslToken, 'text'>): 'local'|'module'|'parameter'|'none'|'unknown' => {
		const scope = scopeKey === undefined ? root : scopes.get(scopeKey);
		if (!scope || !root) { return 'unknown'; }
		const {kind} = binding({scope, token},root);
		return kind === 'local-variable' ? 'local' : kind === 'module-variable' ? 'module' : kind;
	};
	const plainMethod = (key: string) => {
		const scope = scopes.get(key);
		return !!scope && scope.baseDepth === 0 && !scope.intercepted;
	};
	return { binding: resolve, plainMethod };
}
