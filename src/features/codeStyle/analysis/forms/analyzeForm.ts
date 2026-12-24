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
import { createDataPathResolver } from './dataPaths';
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
	},
): Promise<FormAnalysisResult> {
	const { check } = services;
	let moduleRead: Promise<FormModuleFacts> | undefined;
	const moduleFacts = () => (moduleRead ??= services.moduleFacts());
	const resolvePath = createDataPathResolver({ ...services, moduleFacts });
	const parts: FormPublicPart[] = [];
	for (const p of reply.parts) {
		check();
		if (p.section === 'bindings') {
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
