import type { VariableBinding, VariableDeclarationFact } from '../../contracts/bslNames';
import type { BslBody, BslModel, BslToken } from './types';

export type Context = 'client' | 'server' | 'client-server-context' | 'no-context' | 'unknown';
const aliases = new Map<string, Context>([
	['наклиенте', 'client'], ['atclient', 'client'], ['насервере', 'server'], ['atserver', 'server'],
	// AtClientAtServer is valid in a command module, not in a managed form (§4.8.1.3).
	['наклиентенасерверебезконтекста', 'no-context'], ['atclientatservernocontext', 'no-context'],
	['насерверебезконтекста', 'no-context'], ['atservernocontext', 'no-context'],
]);
const regularAnnotations = new Set([
	...aliases.keys(), 'наклиентенасервере', 'atclientatserver',
]);
const lower = (t: Pick<BslToken, 'text'>) => t.text.toLowerCase();
export const isNameToken = (t?: BslToken) => t?.kind === 'word' && !t.keyword && /^[\p{L}_]/u.test(t.text);
const directive = (t: BslToken) => /^[#&]\s*([\p{L}\p{M}\p{N}_]+)/u.exec(t.text)?.[1].toLowerCase();

function methodParameters(ts: readonly BslToken[], start: number, end: number, check: () => void, observe: (t: BslToken) => void) {
	// Header already balanced by analyzeBsl. Commas inside a parameter's default expression are not delimiters.
	let depth = 0, expectName = true;
	for (let i = start; i < end; i++) {
		check();
		const t = ts[i];
		if (!depth && expectName && isNameToken(t) && !/^(?:знач|val)$/iu.test(t.text)) {
			observe(t); expectName = false;
		}
		if (t.text === '(' || t.text === '[') { depth++; }
		if (t.text === ')' || t.text === ']') { depth--; }
		if (!depth && t.text === ',') { expectName = true; }
	}
}

type Method = Extract<BslBody, { name: BslToken }>;
interface AssignmentReader<S> {
	readonly module: S;
	method(body: Method, depth: number, context: Context, noContext: boolean, intercepted: boolean): S;
	parameter(scope: S, token: BslToken): void;
	variable(scope: S, token: BslToken, depth: number, annotation?: Context): void;
	iterator?(scope: S, token: BslToken): void;
	assignment(scope: S, token: BslToken, from: number, end: number, depth: number): void;
	preprocessor?(token: BslToken): void;
}

/** One boundary scanner. Form side masks and RHS validation belong to the respective readers. */
export function scanAssignments<S>(model: BslModel, check: () => void, reader: AssignmentReader<S>): boolean {
	const { codeTokens: ts, bodies } = model;
	const headers = new Map<BslToken, BslBody>(), ends = new Set<BslToken>();
	for (const b of bodies) { check(); headers.set(b.headerStart, b); ends.add(b.boundary); }
	let current = reader.module, start = 0, conditionDepth = 0, complete = true;
	let annotation: Context | undefined, interrupted = false, depth = 0, intercepted = false, noContext = false;
	function consume(end: number) {
		check();
		const first = ts[start];
		if (interrupted || end <= start || !first) { return; }
		if (/^(?:перем|var)$/iu.test(first.text)) {
			for (let i = start + 1; i < end; i++) {
				check();
				if ((i === start + 1 || ts[i - 1].text === ',') && isNameToken(ts[i])) {
					reader.variable(current, ts[i], conditionDepth, annotation);
				}
			}
		} else if (isNameToken(first) && ts[start + 1]?.text === '=') {
			reader.assignment(current, first, start + 2, end, conditionDepth);
		}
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
					current = reader.method(header, conditionDepth, annotation ?? 'server', noContext, intercepted);
					methodParameters(ts, i + 3, ts[end].keyword === 'export' ? end - 1 : end, check, t => reader.parameter(current, t));
				} else if (reader.iterator && header.kind === 'for') {
					const each = /^(?:каждого|each)$/iu.test(ts[i + 1]?.text ?? '');
					const at = i + (each ? 2 : 1), candidate = ts[at];
					if (isNameToken(candidate) && (each ? /^(?:из|in)$/iu.test(ts[at + 1]?.text ?? '') : ts[at + 1]?.text === '=')) {
						reader.iterator(current, candidate);
					}
				}
				i = end; // header comparisons, loop variables, defaults never become assignments
			} else if (t?.keyword === 'endprocedure' || t?.keyword === 'endfunction') { current = reader.module; }
			annotation = undefined; intercepted = false; noContext = false; start = i + 1;
		} else if (t.kind === 'preprocessor' || t.kind === 'annotation') {
			if (i !== start) { interrupted = true; complete = false; } // directive splits an expression, not a new statement
			if (t.kind === 'preprocessor') {
				const word = directive(t);
				if (word === 'если' || word === 'if') { conditionDepth++; }
				if (word === 'конецесли' || word === 'endif') { conditionDepth--; }
				reader.preprocessor?.(t);
				if (annotation !== undefined) { annotation = 'unknown'; }
			} else {
				const tag = directive(t) ?? '';
				const next = aliases.get(tag) ?? 'unknown';
				intercepted ||= !regularAnnotations.has(tag); noContext ||= next === 'no-context';
				annotation = annotation !== undefined && annotation !== next ? 'unknown' : next;
			}
			start = i + 1;
		} else if (i === start && (t.keyword === 'async' || (t.text === '~' && isNameToken(ts[i + 1]) && ts[i + 2]?.text === ':'))) {
			i += t.keyword === 'async' ? 0 : 2; start = i + 1;
		} else if (t.text === '(' || t.text === '[') { depth++; }
		else if (t.text === ')' || t.text === ']') { depth = Math.max(depth - 1, 0); }
	}
	return complete;
}

interface Scope {
	key: string;
	baseDepth: number;
	noContext: boolean;
	intercepted: boolean;
	parameters: Set<string>;
	variables: Map<string, boolean>;
}

function scope(key: string, baseDepth = 0, noContext = false, intercepted = false): Scope {
	return { key, baseDepth, noContext, intercepted, parameters: new Set(), variables: new Map() };
}

type Position = { scope: Scope; token: BslToken };

/** Capture positions only. A bad RHS does not invalidate bindings in other methods. */
export function buildVariableScopes(model: BslModel, check: () => void) {
	const module = scope('module'), scopes = new Map([[module.key, module]]);
	const declarations: (Position & { kind: VariableDeclarationFact['kind'] })[] = [];
	const assignments: (Position & { from: number; end: number })[] = [];
	const complete = scanAssignments(model, check, {
		module,
		method(body, depth, _context, noContext, intercepted) {
			const { line, character } = body.headerStart.range.start;
			const method = scope('method:' + line + ':' + character, depth, noContext, intercepted);
			scopes.set(method.key, method);
			return method;
		},
		parameter(scope, token) {
			scope.parameters.add(lower(token));
			declarations.push({ scope, token, kind: 'parameter' });
		},
		variable(scope, token, depth) {
			const key = lower(token);
			scope.variables.set(key, scope.variables.has(key) || depth !== scope.baseDepth);
			declarations.push({ scope, token, kind: scope === module ? 'module-variable' : 'local-variable' });
		},
		iterator(scope, token) { declarations.push({ scope, token, kind: 'iterator' }); },
		assignment(scope, token, from, end) { assignments.push({ scope, token, from, end }); },
	});

	function resolve(scope: Scope, token: Pick<BslToken, 'text'>): { owner: Scope; kind: VariableBinding } {
		const key = lower(token);
		if (scope.parameters.has(key)) { return { owner: scope, kind: 'parameter' }; }
		for (const owner of scope === module ? [module] : [scope, module]) {
			const ambiguous = owner.variables.get(key);
			if (ambiguous === undefined) { continue; }
			if (ambiguous || owner === module && scope.noContext) { return { owner: scope, kind: 'unknown' }; }
			return { owner, kind: owner === module ? 'module-variable' : 'local-variable' };
		}
		return { owner: scope, kind: 'none' };
	}
	function binding(scopeKey: string | undefined, token: Pick<BslToken, 'text'>): 'local' | 'module' | 'parameter' | 'none' | 'unknown' {
		const scope = scopeKey === undefined ? module : scopes.get(scopeKey);
		if (!scope) { return 'unknown'; }
		const { kind } = resolve(scope, token);
		return kind === 'local-variable' ? 'local' : kind === 'module-variable' ? 'module' : kind;
	}
	function plainMethod(key: string) {
		const scope = scopes.get(key);
		return !!scope && scope.baseDepth === 0 && !scope.intercepted;
	}
	return { model, declarations, assignments, complete, resolve, binding, plainMethod };
}

export type GetVariableScopes = (model: BslModel) => ReturnType<typeof buildVariableScopes>;
