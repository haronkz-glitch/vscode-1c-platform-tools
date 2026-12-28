import type { AssignmentRhsForm, VariableAssignmentNameFact, VariableDeclarationFact } from '../../contracts/bslNames';
import { callFacts, type CallFacts } from './callFacts';
import { platformMethod } from './platformCalls';
import { identifierWords } from './identifierWords';
import type { RangeDto } from '../../contracts/diagnostics';
import { createBranchTracker } from './branchTracker';
import type { BslAnalysisResult, BslToken } from './types';
import { buildVariableScopes, isNameToken, scanAssignments, type Context, type GetVariableScopes } from './assignmentScopes';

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
const constructors = new Map([
	['array', 'Array'], ['массив', 'Array'], ['structure', 'Structure'], ['структура', 'Structure'],
	['fixedstructure', 'FixedStructure'], ['фиксированнаяструктура', 'FixedStructure'],
]);
const lower = (t: Pick<BslToken, 'text'>) => t.text.toLowerCase();
const mask = (context?: Context) => context === 'client' ? client : context === 'server' ? server : both;
const dangling = (t: BslToken) => /^(?:[+*/%=<>.?-]|and|or|not|new|и|или|не|новый)$/iu.test(t.text);
const binaryWord = /^(?:and|or|и|или)$/iu;
const prefixWord = /^(?:not|new|await|не|новый|ждать)$/iu;
const valueToken = (t: BslToken) => t.kind === 'word' || t.kind === 'string' || t.kind === 'date';

/** Only a complete expression can prove its type. Paired brackets also distinguish a constructor from a chained call. */
interface ExpressionFact {
	readonly valid: boolean;
	readonly type?: string;
	readonly form?: AssignmentRhsForm;
	readonly bareCallKey?: string;
}

/** Consume a complete ordinary access chain using the same balanced pairs as expression(). */
function terminalForm(tokens: readonly BslToken[], start: number, end: number, pairs: ReadonlyMap<number, number>, check: () => void): AssignmentRhsForm | undefined {
	if (!isNameToken(tokens[start]) || /^(?:новый|new|не|not|ждать|await)$/iu.test(tokens[start].text)) { return; }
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
		if (tokens[i].text !== '.' || !isNameToken(tokens[i + 1])) { return; }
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
	if (/^(?:новый|new)$/iu.test(first.text) && isNameToken(tokens[start + 1])
		&& (end === start + 2 || (tokens[start + 2]?.text === '(' && pairs.get(start + 2) === end - 1))) {
		return { valid: true, ...(legacyTypes ? { type: constructors.get(lower(tokens[start + 1])) } : {}),
			...(rhsForm ? { form: { kind: 'constructor', name: tokens[start + 1].text } as const } : {}) };
	}
	if (legacyTypes && isNameToken(first) && platformMethod(first.text)?.kind === 'functionalOption' &&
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

/** Form assignments have independent side masks, types and completeness. */
export function assignmentFacts(analysis: BslAnalysisResult | undefined, check: () => void = () => {}, getCalls?: () => CallFacts): BslAssignmentFacts {
	check();
	if (!analysis || analysis.status !== 'ready') { return { complete: !analysis, assignments: [] }; }
	const module = scope('unknown'), pending: Pending[] = [];
	let active = both, valid = true;
	// In file mode several compiler flags can be set together. Do not infer exclusivity from "Client"/"Server".
	const track = createBranchTracker(both, flag =>
		/^(?:тонкийклиент|thinclient|вебклиент|webclient)$/u.test(flag) ? [client, both] : undefined);
	const boundaries = scanAssignments(analysis.model, check, {
		module,
		preprocessor(token) { active = track(token); },
		method(body, _depth, context) { return scope(context, body.name.text); },
		parameter(scope, token) { scope.params.add(lower(token)); },
		variable(scope, token, depth, annotation) {
			if (!active) { return; }
			// Form module variables without a compilation directive are server variables.
			const sides = active & mask(annotation ?? (scope === module ? 'server' : scope.context));
			const key = lower(token), defs = scope.variables.get(key) ?? [];
			defs.push({ sides, uncertain: !!depth || annotation === 'unknown' });
			scope.variables.set(key, defs);
		},
		assignment(scope, lhs, from, end, depth) {
			if (!active) { return; }
			const rhs = expression(analysis.model.codeTokens, from, end, check);
			if (!rhs.valid) { valid = false; return; }
			const sides = active & mask(scope.context);
			if (!sides) { return; }
			let context = scope.context;
			if (scope !== module && context !== 'unknown' && context !== 'no-context' && depth) {
				context = active === client ? 'client' : active === server ? 'server' : 'unknown';
			}
			pending.push({ scope, lhs, context, sides, rhsType: rhs.type, bareCallKey: rhs.bareCallKey });
		},
	});
	const complete = boundaries && valid;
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
	return { complete, assignments: pending.map(p => {
		check();
		const { range, text } = p.lhs, explicitBinding = explicit(p, module);
		const rhsFunctionalOption = p.context === 'server' && p.bareCallKey ? optionCalls.get(p.bareCallKey) : undefined;
		return { key: 'assign:' + range.start.line + ':' + range.start.character, name: text, range,
			methodName: p.scope.methodName, context: p.context, explicitBinding, rhsType: p.rhsType, rhsCertain: !!p.rhsType,
			...(rhsFunctionalOption && { rhsFunctionalOption }) };
	}) };
}

export interface VariableNameParts {
	declarations?: readonly VariableDeclarationFact[];
	base?: readonly VariableAssignmentNameFact[];
	withRhs?: readonly VariableAssignmentNameFact[];
}

export function collectVariableNameFacts(analysis: BslAnalysisResult, selection: NamingSelection, check: () => void,
	getScopes?: GetVariableScopes, parts: VariableNameParts = {}): VariableNameFactsResult {
	check();
	if (!selection.names && !selection.rhs) { return { status: 'ready', declarations: [], assignments: [] }; }
	if (analysis.status !== 'ready') { return { status: 'skipped', reason: analysis.reason }; }
	const scopes = getScopes ? getScopes(analysis.model) : buildVariableScopes(analysis.model, check);
	if (!scopes.complete) { return { status: 'skipped', reason: 'incomplete' }; }
	if (!parts.base || selection.rhs && !parts.withRhs) {
		const base: VariableAssignmentNameFact[] = [], withRhs: VariableAssignmentNameFact[] = [];
		for (const [index, { scope, token, from, end }] of scopes.assignments.entries()) {
			check();
			const rhs = expression(analysis.model.codeTokens, from, end, check, selection.rhs, false);
			if (!rhs.valid) { return { status: 'skipped', reason: 'incomplete' }; }
			let fact = parts.base?.[index];
			if (!fact) {
				const { owner, kind } = scopes.resolve(scope, token);
				fact = { scopeKey: owner.key, name: token.text, range: token.range, explicitBinding: kind,
					interceptedParameter: kind === 'parameter' && owner.intercepted };
				base.push(fact);
			}
			if (selection.rhs) {
				withRhs.push({ ...fact, nameWords: identifierWords(token.text), ...(rhs.form && { rhsForm: rhs.form }) });
			}
		}
		parts.base ??= base;
		if (selection.rhs) { parts.withRhs = withRhs; }
	}
	if (selection.names && !parts.declarations) {
		const declarations: VariableDeclarationFact[] = [];
		// Iterators and ordinary declarations were recorded together in source order.
		for (const { scope, token, kind } of scopes.declarations) {
			check();
			const resolved = kind === 'iterator' ? scopes.resolve(scope, token) : { owner: scope, kind };
			if (resolved.kind === 'unknown') { continue; }
			declarations.push({ scopeKey: resolved.owner.key, name: token.text, range: token.range, kind,
				interceptedParameter: resolved.kind === 'parameter' && resolved.owner.intercepted });
		}
		parts.declarations = declarations;
	}
	return { status: 'ready', declarations: selection.names ? parts.declarations! : [],
		assignments: selection.rhs ? parts.withRhs! : parts.base };
}
