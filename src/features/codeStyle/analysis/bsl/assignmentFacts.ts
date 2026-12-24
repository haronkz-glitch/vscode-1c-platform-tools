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
const lower = (t: BslToken) => t.text.toLowerCase();
const name = (t?: BslToken) => t?.kind === 'word' && !t.keyword && /^[\p{L}_]/u.test(t.text);
const mask = (context?: Context) => context === 'client' ? client : context === 'server' ? server : both;
const dangling = (t: BslToken) => /^(?:[+*/%=<>.?-]|and|or|not|new|и|или|не|новый)$/iu.test(t.text);
const binaryWord = /^(?:and|or|и|или)$/iu;
const prefixWord = /^(?:not|new|await|не|новый|ждать)$/iu;
const valueToken = (t: BslToken) => t.kind === 'word' || t.kind === 'string' || t.kind === 'date';
const directive = (t: BslToken) => /^[#&]\s*([\p{L}\p{M}\p{N}_]+)/u.exec(t.text)?.[1].toLowerCase();

/** Only a complete expression can prove its type. Paired brackets also distinguish a constructor from a chained call. */
function expression(tokens: readonly BslToken[], start: number, end: number, check: () => void) {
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
	if (end === start + 1) {
		if (/^(?:истина|ложь|true|false)$/iu.test(first.text)) { return { valid: true, type: 'Boolean' }; }
		if (first.kind === 'date' && /^'\d{4}(?:\d{2}){2,5}'$/u.test(first.text)) { return { valid: true, type: 'Date' }; }
	}
	if (first.kind === 'string' && tokens[end - 1].text.endsWith('"')
		&& tokens.slice(start + 1, end).every(t => t.kind === 'string' && t.text.startsWith('|'))) {
		return { valid: true, type: 'String' };
	}
	const n = start + Number(first.text === '-' || first.text === '+');
	if (n < end && /^\d+$/u.test(tokens[n].text) && (end === n + 1 ||
		(end === n + 3 && tokens[n + 1].text === '.' && /^\d+$/u.test(tokens[n + 2].text)))) {
		return { valid: true, type: 'Number' };
	}
	if (/^(?:новый|new)$/iu.test(first.text) && name(tokens[start + 1])
		&& (end === start + 2 || (tokens[start + 2]?.text === '(' && pairs.get(start + 2) === end - 1))) {
		return { valid: true, type: constructors.get(lower(tokens[start + 1])) };
	}
	return { valid: true };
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
function methodParameters(s: Scope, ts: readonly BslToken[], start: number, end: number, check: () => void) {
	// Header already balanced by analyzeBsl. Commas inside a parameter's default expression are not delimiters.
	let depth = 0, expectName = true;
	for (let i = start; i < end; i++) {
		check();
		const t = ts[i];
		if (!depth && expectName && name(t) && !/^(?:знач|val)$/iu.test(t.text)) {
			s.params.add(lower(t)); expectName = false;
		}
		if (t.text === '(' || t.text === '[') { depth++; }
		if (t.text === ')' || t.text === ']') { depth--; }
		if (!depth && t.text === ',') { expectName = true; }
	}
}
interface Pending {
	scope: Scope; sides: number; context: Context; lhs: BslToken; rhsType?: string;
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

/** Lexical BSL facts, independent of the caller's rule. No file reads, form data, or new parse. */
export function assignmentFacts(analysis: BslAnalysisResult | undefined, check: () => void = () => {}): BslAssignmentFacts {
	check();
	if (!analysis || analysis.status !== 'ready') { return { complete: !analysis, assignments: [] }; }
	const { codeTokens: ts, bodies } = analysis.model;
	const headers = new Map<BslToken, BslBody>(), ends = new Set<BslToken>();
	for (const b of bodies) { check(); headers.set(b.headerStart, b); ends.add(b.boundary); }
	const module = scope('unknown'), pending: Pending[] = [];
	let current = module, start = 0, conditionDepth = 0, active = both, complete = true;
	let annotation: Context | undefined, interrupted = false, depth = 0;
	// In file mode several compiler flags can be set together. Do not infer exclusivity from "Client"/"Server".
	const track = createBranchTracker(both, flag =>
		/^(?:тонкийклиент|thinclient|вебклиент|webclient)$/u.test(flag) ? [client, both] : undefined);
	function consume(end: number) {
		check();
		const first = ts[start];
		if (interrupted || end <= start || !first || !active) { return; }
		if (/^(?:перем|var)$/iu.test(first.text)) {
			// Form module variables without a compilation directive are server variables.
			const sides = active & mask(annotation ?? (current === module ? 'server' : current.context));
			for (let i = start + 1; i < end; i++) {
				check();
				if ((i === start + 1 || ts[i - 1].text === ',') && name(ts[i])) {
					const k = lower(ts[i]), defs = current.variables.get(k) ?? [];
					defs.push({ sides, uncertain: !!conditionDepth || annotation === 'unknown' });
					current.variables.set(k, defs);
				}
			}
			return;
		}
		if (!name(first) || ts[start + 1]?.text !== '=') { return; }
		const rhs = expression(ts, start + 2, end, check);
		if (!rhs.valid) { complete = false; return; }
		const sides = active & mask(current.context);
		if (!sides) { return; }
		let context = current.context;
		if (current !== module && context !== 'unknown' && context !== 'no-context' && conditionDepth) {
			context = active === client ? 'client' : active === server ? 'server' : 'unknown';
		}
		pending.push({ scope: current, lhs: first, context, sides, rhsType: rhs.type });
	}
	for (let i = 0; i <= ts.length; i++) {
		check();
		const t = ts[i], header = headers.get(t);
		if (t?.text === ';' && depth > 0) {
			// A separator in an unfinished call is not a new statement. Resume at the next reliable boundary.
			interrupted = true; complete = false; continue;
		}
		if (!t || header || ends.has(t) || t.text === ';') {
			consume(i); interrupted = false; depth = 0;
			if (header) {
				let end = i;
				while (ts[end] !== header.headerEnd) { check(); end++; }
				if (header.kind === 'procedure' || header.kind === 'function') {
					current = scope(annotation ?? 'server', header.name.text);
					methodParameters(current, ts, i + 3, ts[end].keyword === 'export' ? end - 1 : end, check);
				}
				i = end; // header comparisons, loop variables, defaults never become assignments
			} else if (t?.keyword === 'endprocedure' || t?.keyword === 'endfunction') { current = module; }
			annotation = undefined; start = i + 1;
		} else if (t.kind === 'preprocessor' || t.kind === 'annotation') {
			if (i !== start) { interrupted = true; complete = false; } // directive splits an expression, not a new statement
			if (t.kind === 'preprocessor') {
				const word = directive(t);
				if (word === 'если' || word === 'if') { conditionDepth++; }
				if (word === 'конецесли' || word === 'endif') { conditionDepth--; }
				active = track(t);
				if (annotation !== undefined) { annotation = 'unknown'; }
			} else {
				const next = aliases.get(directive(t) ?? '') ?? 'unknown';
				annotation = annotation !== undefined && annotation !== next ? 'unknown' : next;
			}
			start = i + 1;
		} else if (i === start && (t.keyword === 'async' || (t.text === '~' && name(ts[i + 1]) && ts[i + 2]?.text === ':'))) {
			i += t.keyword === 'async' ? 0 : 2; start = i + 1;
		} else if (t.text === '(' || t.text === '[') { depth++; }
		else if (t.text === ')' || t.text === ']') { depth = Math.max(depth - 1, 0); }
	}
	return { complete, assignments: pending.map(p => {
		check();
		const { range, text } = p.lhs, explicitBinding = explicit(p, module);
		return { key: 'assign:' + range.start.line + ':' + range.start.character, name: text, range,
			methodName: p.scope.methodName, context: p.context, explicitBinding, rhsType: p.rhsType, rhsCertain: !!p.rhsType };
	}) };
}
