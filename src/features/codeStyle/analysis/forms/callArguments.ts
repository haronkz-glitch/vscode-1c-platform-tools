import type { FormCallArgumentFact, FormCallFilter, FormCallProjection, FormCoverage, FormPartSelection, FormSelection } from '../../contracts/form';
import type { CallFacts, CallSite } from '../bsl/callFacts';
import { flowIndex } from '../bsl/flowIndex';
import { createLocalValueFacts } from '../bsl/localValueFacts';
import { buildStatementLayout } from '../bsl/statementLayout';
import { globalTargets } from '../bsl/platformCalls';
import { unresolvedRoute } from '../bsl/callRouting';
import { formCallIndex, type FormCallIndex } from './formCallIndex';
import { callerSides, localRoutes, match, selectRoutes, type Route } from './callRoutes';
import { callValues } from './callValues';
import { callOrigins } from './callOrigins';
import type { CommonLookup } from './commonCall';
import type { InternalCallFilter } from './formSelection';
import type { createFormTypeReads } from './dataPaths';
import { argumentType } from './callTypes';
import { formModuleFacts } from './moduleFacts';
import { dynamicBareNamesPossible } from './platformFormContext';
import { partNeedsRead } from './selection';

export { createCommonLookup } from './commonCall';
type Prepared = {
	flow: () => ReturnType<typeof flowIndex>;
	local: () => ReturnType<typeof createLocalValueFacts>;
	module: () => ReturnType<typeof formModuleFacts>;
};
type Receiver = ReturnType<ReturnType<typeof callValues>['receiver']>;
interface CallCandidate {
	site: CallSite;
	routes: Route[];
	args: CallSite['args'];
	receivers?: Receiver[];
	context: boolean;
}
interface Group {
	filter?: FormCallFilter;
	complete: boolean;
	ownKnown: boolean;
	candidates: CallCandidate[];
	index?: FormCallIndex;
	module: Prepared['module'];
}

export async function planCalls(selection: FormSelection, load: () => Promise<CallFacts>, check: () => void, own = true, prepared?: Prepared) {
	const selected = new Map<number, Group>();
	const facts = selection.select.some(p => p.section === 'callArguments' && partNeedsRead(p)) ? await load() : undefined;
	const index = facts?.source && formCallIndex(facts, check);
	let needsContext = false, origins: ReturnType<typeof callOrigins> | undefined;
	let moduleFacts: ReturnType<typeof formModuleFacts> | undefined;
	const module = () => moduleFacts ??= prepared?.module() ?? formModuleFacts(index && { status: 'ready', model: index.source.model }, check);
	function getOrigins(ix: FormCallIndex) {
		if (!origins) {
			const { model } = ix.source;
			const flow = prepared?.flow() ?? flowIndex(model, buildStatementLayout(model, check), check);
			origins = callOrigins(ix, flow, prepared?.local() ?? createLocalValueFacts(flow, false, check), check);
		}
		return origins;
	}
	const select = selection.select.map((p, i): FormPartSelection => {
		if (p.section !== 'callArguments') { return p; }
		const f = p.filter, candidates: CallCandidate[] = [], names = new Set<string>();
		const callContext = new Set<'mode' | 'main' | 'handlers'>();
		let values: ReturnType<typeof callValues> | undefined;
		if (index && partNeedsRead(p)) {
			for (const site of index.calls) {
				check();
				if (!match(f?.callerMethods, site.method) || !match(f?.calleeNames, site.callee) ||
					!match(f?.receiverNames, site.receiver)) { continue; }
				const routes = localRoutes(index, site);
				if (own && !selectRoutes(routes, f)) { continue; }
				const args = site.args.filter(a => a.expression.type !== 'value' || match(f?.typeNames, a.expression.name));
				if (!args.length) { continue; }
				for (const a of args) { if (a.expression.type === 'path') { names.add(a.expression.root); } }
				const candidate: CallCandidate = { site, routes, args, context: false };
				if (site.receiver || site.computed) {
					const side = index.side(index.owner(site), site.calleeToken.codeIndex);
					if (side !== 'unknown') {
						values ??= callValues(index, getOrigins(index), check);
						candidate.receivers = callerSides(side).map(s => values!.receiver(site, s as 'client' | 'server'));
					} else if (site.receiver && !site.computed && !site.receiverShadowed) {
						names.add(site.receiver);
						candidate.receivers = [async c => {
							const name = site.receiver!, p = c.projection;
							const direct = p.rootsComplete && !(c.dynamic && dynamicBareNamesPossible(p.compatibilityMode)) &&
								!p.attributes.some(a => a.name.toLowerCase() === name.toLowerCase());
							return [{ side, ...(direct ? await c.common.route(name, site, side) : unresolvedRoute) }];
						}];
					}
				} else if (routes.some(r => r.calleeKind === 'unknown') && !site.neutralExcluded) {
					const targets = globalTargets(site.callee);
					if (targets && !index.owner(site).method.noContext) { names.add(site.callee); candidate.context = true; }
					if (targets?.some(t => t.since)) { callContext.add('mode'); candidate.context = true; }
					if (targets?.some(t => t.owner.endsWith('Object'))) { callContext.add('main'); candidate.context = true; }
				}
				candidates.push(candidate);
			}
		}
		selected.set(i, { filter: f, ownKnown: own, complete: !partNeedsRead(p) || (index?.complete ?? facts?.complete ?? true),
			candidates, index, module });
		for (const name of values?.names ?? []) { names.add(name); }
		for (const need of values?.context ?? []) { callContext.add(need); }
		needsContext ||= names.size > 0;
		const filter: InternalCallFilter = {};
		if (names.size) { filter.names = [...names]; }
		if (callContext.size) { filter.callContext = [...callContext]; }
		if (values?.itemNames.size) { filter.itemNames = [...values.itemNames]; }
		if (values?.commandNames.size) { filter.commandNames = [...values.commandNames]; }
		if (values?.parameterNames.size) { filter.parameterNames = [...values.parameterNames]; }
		if (!Object.keys(filter).length) {
			// A CFE can own the form even when there are no named arguments.
			if (candidates.length && (!own || values)) { return { section: 'callArguments' }; }
			filter.names = [];
		}
		return { section: 'callArguments', filter } as FormPartSelection;
	});
	return { selection: { select }, selected, needsContext };
}
export type CallPlan = Awaited<ReturnType<typeof planCalls>>;

export async function callPart(group: Group, projection: FormCallProjection | undefined, moduleUri: string, dynamic: boolean,
	reads: ReturnType<typeof createFormTypeReads>, common: CommonLookup, check: () => void) {
	const reasons = new Set<string>(), unscopedReasons = group.complete ? [] : ['Неполная структура вызовов BSL.'];
	const f = group.filter;
	const groups = await Promise.all(group.candidates.map(async ({ site, args, routes, context, receivers }) => {
		check();
		const own = group.ownKnown || projection?.own;
		const local = !own ? [{ side: site.side, ...unresolvedRoute }] :
			context ? localRoutes(group.index!, site, projection, dynamic) : routes;
		if (!selectRoutes(local, f)) { return []; }
		// Resolve the argument first: scalar-only calls must not trigger a common-module lookup.
		const typed = (await Promise.all(args.map(async a => ({ a, t: await argumentType(a.expression, projection, dynamic, reads) }))))
			.filter(({ t }) => !t.complete || !f?.typeNames || t.names.some(n => match(f.typeNames, n)));
		if (!typed.length) { return []; }
		const resolved = receivers && projection?.own
			? (await Promise.all(receivers.map(resolve => resolve({ projection, dynamic, reads, common, module: group.module() })))).flat()
			: local;
		const d = selectRoutes(resolved.length ? resolved : local, f);
		if (!d) { return []; }
		check();
		return typed.map(({ a, t }): FormCallArgumentFact => {
			const reason = d.partial ? 'Не подтверждена сторона или цель вызова.'
				: !t.complete ? 'Не подтверждён полный тип аргумента.'
				: f?.typeNames && !t.names.every(n => match(f.typeNames, n)) ? 'Не все варианты типа аргумента соответствуют отбору.' : undefined;
			if (reason) { reasons.add(reason); }
			return { key: site.key + ':arg:' + a.index, callKey: site.key, callerMethod: site.method, callerSide: d.side,
				calleeName: site.callee, ...(site.receiver && { receiverName: site.receiver }), calleeKind: d.calleeKind,
				transfer: d.transfer, argumentIndex: a.index, location: { uri: moduleUri, range: a.range },
				typeNames: t.names, typesComplete: t.complete, ...(reason && { reason }) };
		});
	}));
	const complete = reasons.size === 0 && !unscopedReasons.length, status = complete ? 'ready' : 'partial';
	const coverage: FormCoverage = { complete, status, scope: f && Object.keys(f).length ? 'filtered' : 'full',
		reasons: [...unscopedReasons, ...reasons], unscopedReasons };
	return { section: 'callArguments' as const, status: coverage.status, coverage, records: groups.flat() };
}
