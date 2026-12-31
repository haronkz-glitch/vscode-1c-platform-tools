import { identifier, methodKey, type FlowIndex } from '../bsl/flowIndex';
import { lower, type LocalValueFacts } from '../bsl/localValueFacts';
import type { FlowStatement } from '../bsl/statementLayout';
import { accepts, type FormCallIndex, type Scope, type CallingSide } from './formCallIndex';

export type Origin = Pick<FlowStatement, 'from' | 'end'>;
type Source = Origin | 'entry' | 'unknown';
type State = Map<string, readonly Source[]>;
interface Loop { breaks: State[]; continues: State[] }
const entry = ['entry'] as const;
const unknown = ['unknown'] as const;
const exits = /^(?:возврат|return|вызватьисключение|raise)$/iu;

function join(states: State[]): State {
	if (states.length === 1) { return states[0]; }
	const result: State = new Map();
	const names = new Set(states.flatMap(s => [...s.keys()]));
	for (const name of names) {
		const sources = new Set(states.flatMap(s => s.get(name) ?? entry));
		result.set(name, [...sources]);
	}
	return result;
}

function sameState(a: State, b: State) {
	if (a.size !== b.size) { return false; }
	for (const [name, sources] of a) {
		const other = b.get(name);
		if (!other || other.length !== sources.length || sources.some(s => !other.includes(s))) { return false; }
	}
	return true;
}

/** Store reaching definitions, not values. Only the origins of a requested receiver are evaluated. */
export function callOrigins(index: FormCallIndex, flow: FlowIndex, local: LocalValueFacts, check: () => void) {
	const { calls, ts, byName, source, guards } = index;
	const at = new Map(calls.map(c => [c.calleeToken.codeIndex, c]));
	const incoming = new Map<string, typeof calls[number][]>();
	for (const c of calls) {
		check();
		const key = lower(c.callee);
		if (!byName.has(key) || c.receiver || c.computed) { continue; }
		const entries = incoming.get(key) ?? [];
		entries.push(c);
		incoming.set(key, entries);
	}
	const methods = new Map<string, ReturnType<typeof analyze>>();
	function analyze(scope: Scope, side: CallingSide, worlds: number) {
		const method = index.body(scope), key = methodKey(method);
		const valid = flow.layout.valid.has(key) && !flow.layout.jumps.has(key) && !index.damaged.has(scope);
		const positions = new Map<number, readonly Source[]>(), returns = new Set<Origin>();
		const active = guards.side(side) & index.guard(scope) & worlds;
		const closeEffects = new Map<number, string[]>();
		const definitions = new Map<number, Origin>();
		// Bound repeated visits across the entire method, including nested loop back edges.
		let remaining = 24 * (scope.end - scope.head);
		const condition = (i: number) => guards.at(i) & active;
		function invalidate(state: State) {
			for (const n of state.keys()) { state.set(n, unknown); }
			for (const n of scope.params) { state.set(n, unknown); }
		}
		function visit(from: number, end: number, state: State) {
			for (let i = from; i < end; i++) {
				check();
				if (--remaining < 0) { return; }
				const t = ts[i];
				if (identifier(t) && ts[i - 1]?.text !== '.') {
					const name = lower(t.text);
					if (state.has(name)) { positions.set(i, state.get(name)!); }
					if (/^(?:выполнить|execute)$/u.test(name)) { invalidate(state); }
				}
				const site = at.get(i), close = site && index.pairs.get(i + 1);
				if (site && close && !closeEffects.has(close)) {
					const defs = !site.receiver && !site.computed && byName.get(lower(site.callee));
					const single = defs && defs.length === 1 && !defs[0].method.conditional ? defs[0].method : undefined;
					const formal = single && accepts(single, site) ? single : undefined;
					const names: string[] = [];
					for (const a of site.args) {
						if (a.from + 1 !== a.end || !identifier(ts[a.from]) || formal?.byValue.has(a.index) ||
							site.platform?.kind === 'unaryFunction' || !site.receiver && !site.computed && !defs &&
							/^(?:eval|вычислить)$/iu.test(site.callee)) { continue; }
						names.push(lower(ts[a.from].text));
					}
					closeEffects.set(close, names);
				}
				const writes = closeEffects.get(i);
				if (!writes) { continue; }
				for (const name of writes) { state.set(name, unknown); }
				for (const name of source.moduleVars) { if (state.has(name)) { state.set(name, unknown); } }
			}
		}
		function walk(body: number, state: State, depth = 0, loop?: Loop): State | undefined {
			if (depth > 96) { remaining = -1; return; }
			for (const item of flow.byBody.get(body) ?? []) {
				check();
				if (--remaining < 0) { return; }
				const from = 'from' in item ? item.from : flow.bodies[item.construct].headerStart.codeIndex;
				const here = condition(from);
				if (!here) { continue; }
				const sameBranch = source.caller.index.context[from] === source.caller.index.context[scope.head];
				const original = sameBranch || (guards.guaranteed(from) & active) === active ? undefined : new Map(state);
				if ('from' in item) {
					visit(item.from, item.end, state);
					if (exits.test(ts[from].text)) {
						if (/^(?:возврат|return)$/iu.test(ts[from].text)) { returns.add(item); }
						if (!original) { return; }
						state = original;
						continue;
					}
					if (identifier(ts[from]) && ts[from + 1]?.text === '=') {
						const origin = definitions.get(from) ?? { from: from + 2, end: item.end };
						definitions.set(from, origin);
						state.set(lower(ts[from].text), [origin]);
					}
					if (/^(?:break|прервать|continue|продолжить)$/iu.test(ts[from].text)) {
						if (!loop) { remaining = -1; return; }
						(/^(?:break|прервать)$/iu.test(ts[from].text) ? loop.breaks : loop.continues).push(state);
						if (!original) { return; }
						state = original;
						continue;
					}
				} else {
					const branches = flow.branches.get(item.construct)!;
					const first = flow.bodies[item.construct], paths: State[] = [];
					if (first.kind === 'while' || first.kind === 'for') {
						const end = first.headerEnd.codeIndex;
						if (first.kind === 'for') { visit(from, end, state); }
						let header = state;
						while (remaining >= 0) {
							check();
							const exits: Loop = { breaks: [], continues: [] };
							const input = new Map(header);
							if (first.kind === 'for') {
								const name = ts[from + (/^(?:each|каждого)$/iu.test(ts[from + 1].text) ? 2 : 1)];
								input.set(lower(name.text), unknown);
							} else { visit(from, end, input); }
							const after = new Map(input);
							const back = walk(item.construct, input, depth + 1, exits);
							if (back) { exits.continues.push(back); }
							const carried = join([state, ...exits.continues]);
							if (sameState(header, carried)) {
								paths.push(state, after, ...exits.breaks);
								break;
							}
							header = carried;
						}
					} else {
						for (const id of branches) {
							const branch = flow.bodies[id];
							visit(branch.headerStart.codeIndex, branch.headerEnd.codeIndex, state);
							const start = new Map(state);
							if (branch.kind === 'except') {
								// A failed operation can reach Except after any prefix of the protected body.
								const stop = first.boundary.codeIndex;
								for (let i = from; i < stop; i++) {
									check();
									if (--remaining < 0) { return; }
									if (/^(?:выполнить|execute)$/iu.test(ts[i].text)) { invalidate(start); }
									if (at.has(i)) { for (const n of source.moduleVars) { start.set(n, unknown); } }
									if (ts[i + 1]?.text === '=' && identifier(ts[i])) { start.set(lower(ts[i].text), unknown); }
									for (const name of closeEffects.get(i) ?? []) { start.set(name, unknown); }
								}
							}
							const path = walk(id, start, depth + 1, loop);
							if (path) { paths.push(path); }
						}
						if (first.kind === 'if' && flow.bodies[branches.at(-1)!].kind !== 'else') { paths.push(state); }
					}
					if (!paths.length) { if (!original) { return; } state = original; }
					else { state = join(paths); }
				}
				if (original) { state = join([original, state]); }
			}
			return state;
		}
		const fallthrough = !valid || !!walk(scope.bodyId, new Map());
		if (remaining < 0) { positions.clear(); returns.clear(); return { valid: false, positions, returns, fallthrough: true }; }
		return { valid, positions, returns, fallthrough };
	}
	function method(scope: Scope, side: CallingSide, worlds: number) {
		const conditional = flow.layout.unsafe.has(methodKey(index.body(scope)));
		const key = scope.bodyId + ':' + side + ':' + (conditional ? worlds : 0);
		let facts = methods.get(key);
		if (!facts) { methods.set(key, facts = analyze(scope, side, conditional ? worlds : guards.all)); }
		return facts;
	}
	return { method, incoming, at, local, flow };
}
