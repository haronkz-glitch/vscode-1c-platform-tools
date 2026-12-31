import { compilationConditions } from '../bsl/compilationConditions';
import { excludedCallWord, excludedNeutralWord, expression, type CallFacts, type CallMethod, type CallSite, type Side } from '../bsl/callFacts';
import { isNameToken } from '../bsl/assignmentScopes';
import { tokenStructure } from '../bsl/tokenStructure';
import { appendGroup } from '../bsl/orderedGroups';
import type { Method } from '../bsl/flowIndex';

export type Scope = ReturnType<NonNullable<CallFacts['source']>['caller']['scope']>;
export type CallingSide = 'client' | 'server';
export const sideBit = (side: Side) => side === 'client' ? 1 : side === 'server' ? 2 : 3;

export function accepts(method: CallMethod, site: CallSite) {
	const sig = method.signature;
	if (!sig || site.ambiguousArguments || site.argumentCount > sig.parameterCount) { return false; }
	for (let i = 0; i < sig.parameterCount; i++) {
		if (!method.defaults?.has(i) && !site.args.some(a => a.index === i)) { return false; }
	}
	return true;
}

export function formCallIndex(facts: CallFacts, check: () => void) {
	const source = facts.source!;
	const { caller, model, moduleVars } = source, { ts, pairs, context } = caller.index;
	const byName = new Map<string, Scope[]>(), scopes: Scope[] = [];
	const guards = compilationConditions(model, check);
	for (const b of model.bodies) {
		if (!('name' in b)) { continue; }
		const scope = caller.scope(b);
		scopes.push(scope);
		appendGroup(byName, scope.method.name.toLowerCase(), scope);
	}
	const owner = (site: CallSite) => byName.get(site.method.toLowerCase())!.find(s =>
		s.head < site.calleeToken.codeIndex && site.calleeToken.codeIndex < s.end)!;
	const body = (s: Scope) => model.bodies[s.bodyId] as Method;
	const guard = (s: Scope) => guards.at(body(s).headerStart.codeIndex);
	const shadow = (s: Scope, name: string) => s.params.has(name) || s.declared.has(name) ||
		s.bareWrites.has(name) || moduleVars.has(name);
	const side = (s: Scope, i: number): Side => {
		let mask = context[i]?.mask;
		if (mask === 3 && guards.at(i) === guards.side('client')) { mask = 1; }
		if (mask === 3 && guards.at(i) === guards.side('server')) { mask = 2; }
		if (!mask) { return mask === 0 ? 'unknown' : s.method.side; }
		if (mask === 3) {
			const active = guards.at(i);
			// Preserve the existing unknown for mobile-only guards. An unrelated flag
			// that can hold on either side does not change the method's directive.
			return active & guards.side('client') && active & guards.side('server') ? s.method.side : 'unknown';
		}
		if (s.method.side === 'unknown' || !(sideBit(s.method.side) & mask)) { return 'unknown'; }
		return mask === 1 ? 'client' : 'server';
	};
	let complete = facts.complete;
	const damaged = new Set<Scope>();
	let calls = facts.calls;
	if (!complete) {
		const { matching } = tokenStructure(model, check);
		const recovered: CallSite[] = [];
		complete = true;
		const closes = new Set<number>();
		for (const [open, close] of matching) {
			check();
			if (pairs.has(open)) { closes.add(close); continue; }
			const s = scopes.find(s => open > s.head && close < s.end);
			const t = ts[open - 1], prev = ts[open - 2];
			if (!s || ts[open].text !== '(' || !isNameToken(t)) { continue; }
			const mode = side(s, open - 1);
			const worlds = guards.at(open - 1) & (mode === 'unknown' || mode === 'both' ? guards.all : guards.side(mode));
			const variants: [number, number][][] = [];
			let hasDirective = false;
			for (let remaining = worlds; remaining; remaining &= remaining - 1) {
				check();
				const bit = remaining & -remaining;
				const slots: [number, number][] = [];
				let start = -1, end = -1, invalid = false;
				for (let i = open + 1; i < close; i++) {
					const x = ts[i];
					if (x.kind === 'preprocessor') { hasDirective = true; continue; }
					if (x.kind === 'annotation' || x.keyword || x.text === ';') { invalid = true; break; }
					if (!(guards.at(i) & bit)) { continue; }
					if (!(guards.guaranteed(i) & bit) && context[i] !== context[open]) { invalid = true; break; }
					if (x.text === ',') { slots.push([start, end]); start = end = -1; continue; }
					if (start < 0) { start = i; }
					const nested = matching.get(i);
					if (nested !== undefined) {
						if (!closes.has(nested) || nested >= close) { invalid = true; break; }
						hasDirective ||= !pairs.has(i);
						i = nested;
					}
					end = i + 1;
				}
				if (invalid) { variants.length = 0; break; }
				if (start >= 0 || slots.length) { slots.push([start, end]); }
				variants.push(slots);
			}
			if (!hasDirective || !variants.length) { continue; }
			closes.add(close);
			if (/^(?:new|новый)$/iu.test(prev?.text) || excludedCallWord(t.text)) { continue; }
			const args: CallSite['args'][number][] = [];
			let ambiguous = variants.some(v => v.length !== variants[0].length);
			for (const [index, [from, end]] of variants[0].entries()) {
				if (variants.some(v => v[index]?.[0] !== from || v[index]?.[1] !== end)) { ambiguous = true; continue; }
				if (from < 0) { continue; }
				const raw = expression(ts, matching, from, end);
				args.push({ index, from, end, range: { start: ts[from].range.start, end: ts[end - 1].range.end },
					expression: raw.type === 'path' && (s.method.noContext || shadow(s, raw.root.toLowerCase())) ? { type: 'unknown' } : raw });
			}
			const dotted = prev?.text === '.', receiver = dotted && isNameToken(ts[open - 3]) ? ts[open - 3] : undefined;
			if (ambiguous) { complete = false; }
			const anchor = (receiver ?? t).range.start, shadowed = !!receiver && shadow(s, receiver.text.toLowerCase());
			recovered.push({ key: 'call:' + anchor.line + ':' + anchor.character, method: s.method.name, side: mode,
				callee: t.text, calleeToken: t, calleeRange: t.range, receiver: receiver?.text, shadowed, receiverShadowed: shadowed,
				...(!dotted && excludedNeutralWord(t.text) && { neutralExcluded: true }),
				...(ambiguous && { ambiguousArguments: true }),
				computed: dotted && (!receiver || ts[open - 4]?.text === '.'), args, argumentCount: ambiguous ? 0 : variants[0].length });
		}
		for (const t of ts) {
			if (t.text === '(' || t.text === '[' ? closes.has(matching.get(t.codeIndex)!) :
				t.text !== ')' && t.text !== ']' || closes.has(t.codeIndex)) { continue; }
			complete = false;
			const bad = scopes.find(s => s.head < t.codeIndex && t.codeIndex < s.end);
			if (bad) { damaged.add(bad); } else { for (const s of scopes) { damaged.add(s); } }
		}
		if (recovered.length) { calls = [...calls, ...recovered].sort((a, b) => a.calleeToken.codeIndex - b.calleeToken.codeIndex); }
	}
	return { source, ts, pairs, byName, guards, owner, body, guard, shadow, side, calls, complete, damaged };
}
export type FormCallIndex = ReturnType<typeof formCallIndex>;
