import type { FormAssignmentFilter, FormContextAssignmentFact, FormContextProjection, FormPartSelection, FormSelection } from '../../contracts/form';
import { assignmentFacts, type BslAssignmentFact } from '../bsl/assignmentFacts';
import { createContextAssignmentResolver } from './contextAssignments';
import { partNeedsRead } from './selection';

interface SelectedAssignments {
	readonly filter?: FormAssignmentFilter;
	readonly complete: boolean;
	readonly assignments: readonly BslAssignmentFact[];
}
type Facts = ReturnType<typeof assignmentFacts>;
type Resolver = ReturnType<typeof createContextAssignmentResolver>;

function selectCandidates(facts: Facts, filter?: FormAssignmentFilter): SelectedAssignments {
	const fold = (names?: readonly string[]) => names && new Set(names.map(n => n.toLowerCase()));
	const names = fold(filter?.names), methods = fold(filter?.methodNames);
	let complete = facts.complete;
	const assignments = facts.assignments.filter(a => {
		if (names && !names.has(a.name.toLowerCase()) || methods && (!a.methodName || !methods.has(a.methodName.toLowerCase()))) { return false; }
		if (filter?.contexts && !filter.contexts.includes(a.context)) {
			if (a.context === 'unknown') { complete = false; }
			return false;
		}
		return true;
	});
	return { assignments, filter, complete };
}

/** Public selections keep their order, even two selections of the same section with different filters. */
export async function planAssignments(selection: FormSelection, load: () => Promise<Facts>, check: () => void) {
	const selected = new Map<number, SelectedAssignments>();
	const facts = selection.select.some(p => p.section === 'contextAssignments' && partNeedsRead(p)) ? await load() : undefined;
	check();
	let needsContext = false;
	const select = selection.select.map((p, i): FormPartSelection => {
		if (p.section !== 'contextAssignments') { return p; }
		const group = facts && partNeedsRead(p) ? selectCandidates(facts, p.filter)
			: { assignments: [], complete: true, filter: p.filter };
		selected.set(i, group);
		const names = new Map<string, string>();
		for (const a of group.assignments) {
			check();
			if (a.context !== 'unknown' && a.context !== 'no-context' && a.explicitBinding === 'none') {
				names.set(a.name.toLowerCase(), a.name);
			}
		}
		if (names.size) { needsContext = true; }
		return { section: p.section, filter: { names: [...names.values()] } };
	});
	return { selection: { select }, selected, needsContext };
}

export async function assignmentPart(
	group: SelectedAssignments, projection: FormContextProjection | undefined, moduleUri: string, dynamicAttributes: boolean,
	resolve: Resolver, check: () => void,
) {
	const reasons = new Set<string>();
	if (!group.complete) { reasons.add('Неполные данные BSL или неизвестный контекст присваивания.'); }
	const records: FormContextAssignmentFact[] = [];
	const f = group.filter;
	for (const a of group.assignments) {
		check();
		const fact = await resolve(a, moduleUri, projection, dynamicAttributes);
		if (fact.reason) { reasons.add(fact.reason); }
		if (f?.bindings && !f.bindings.includes(fact.binding) || f?.accessModes && !f.accessModes.includes(fact.access) ||
			f?.compatibilities && !f.compatibilities.includes(fact.compatibility)) { continue; }
		records.push(fact);
	}
	const status = reasons.size ? 'partial' as const : 'ready' as const;
	return { section: 'contextAssignments' as const, status,
		coverage: { complete: !reasons.size, status, scope: f && Object.keys(f).length ? 'filtered' as const : 'full' as const,
			reasons: [...reasons] }, records };
}
export type AssignmentPlan = Awaited<ReturnType<typeof planAssignments>>;
