import { assignmentPart, type AssignmentPlan } from './assignmentSelection';
import { createContextAssignmentResolver } from './contextAssignments';
import type {
	FormAnalysisResult,
	FormCoverage,
	FormIdentity,
	FormPartsReply,
	FormPublicPart,
} from '../../contracts/form';
import type { MetadataApi } from '../../contracts/metadata';
import { freezeSnapshot } from '../../core/freezeSnapshot';
import { resolveBinding } from './bindings';
import { callPart, type CallPlan, type createCommonLookup } from './callArguments';
import { createDataPathResolver, createFormTypeReads } from './dataPaths';
import type { FormModuleFacts } from './moduleFacts';

function semanticCoverage(input: FormCoverage, reasons: readonly (string | undefined)[]): FormCoverage {
	const unresolved = reasons.filter((r): r is string => !!r);
	return unresolved.length
		? {
				...input,
				complete: false,
				status: 'partial',
				reasons: [...new Set([...input.reasons, ...unresolved])],
			}
		: input;
}
export async function analyzeFormParts(
	reply: FormPartsReply,
	identity: FormIdentity,
	services: {
		readonly moduleFacts: () => Promise<FormModuleFacts>;
		readonly metadata: Readonly<MetadataApi>;
		readonly check: () => void;
		readonly calls?: { plan: CallPlan; moduleUri: string; dynamic: boolean; common: ReturnType<typeof createCommonLookup> };
		readonly assignments?: { plan: AssignmentPlan; moduleUri: string; dynamicAttributes: boolean };
	},
): Promise<FormAnalysisResult> {
	const { check } = services;
	let moduleRead: Promise<FormModuleFacts> | undefined;
	const moduleFacts = () => (moduleRead ??= services.moduleFacts());
	const reads = createFormTypeReads(services);
	const resolvePath = createDataPathResolver({ ...services, moduleFacts }, reads);
	const parts: FormPublicPart[] = [];
	const resolveAssignment = createContextAssignmentResolver(services.metadata);
	for (const [index, p] of reply.parts.entries()) {
		check();
		if (p.section === 'callArguments') {
			const context = services.calls, group = context?.plan.selected.get(index);
			if (!context || !group) { throw new Error('Нет исходного отбора аргументов вызовов.'); }
			parts.push(await callPart(group, p.projection, context.moduleUri, context.dynamic, reads, context.common, check));
		} else if (p.section === 'contextAssignments') {
			const context = services.assignments, group = context?.plan.selected.get(index);
			if (!context || !group) { throw new Error('Нет исходного отбора присваиваний формы.'); }
			parts.push(await assignmentPart(group, p.projection, context.moduleUri, context.dynamicAttributes, resolveAssignment, check));
		} else if (p.section === 'bindings') {
			const records = [];
			for (const fact of p.records) {
				check();
				records.push(await resolveBinding(fact, moduleFacts));
			}
			const coverage = semanticCoverage(
				p.coverage,
				records.map((r) => r.reason),
			);
			parts.push({ section: p.section, status: coverage.status, records, coverage });
		} else if (p.section === 'dataPaths') {
			const records = await Promise.all(
				p.records.map((fact) => {
					check();
					return resolvePath(fact);
				}),
			);
			const coverage = semanticCoverage(
				p.coverage,
				records.map((r) => r.reason),
			);
			parts.push({ section: p.section, status: coverage.status, records, coverage });
		} else {
			parts.push({ ...p, status: p.coverage.status });
		}
	}
	check();
	return freezeSnapshot({ ...identity, parts });
}
