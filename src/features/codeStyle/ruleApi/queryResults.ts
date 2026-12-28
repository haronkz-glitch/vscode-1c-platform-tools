import type { buildStatementLayout } from '../analysis/bsl/statementLayout';
import type { QuerySemanticAnalysisResult, QuerySemanticPackage } from '../analysis/sdbl/semanticTypes';
import { querySyntaxFacts } from '../analysis/sdbl/syntax/querySyntaxFacts';
import type { QueryAnalysisResult, QueryPackage } from '../analysis/sdbl/syntax/types';
import { createCache, createWeakCache } from '../cache/cache';
import type { QueryInstruction, QueryLayout, QueryPackageRecord, QueryPackagesResult } from '../contracts/query';
import { freezeSnapshot } from '../core/freezeSnapshot';
import type { QuerySelection } from './querySelection';

type StatementIndex = Pick<ReturnType<typeof buildStatementLayout>, 'statementFor'>;

export function targetQueryResults(check: () => void) {
	const results = createCache<string, QueryPackagesResult>();
	const records = createCache<string, QueryPackageRecord>();
	const layouts = createWeakCache<QueryPackage, QueryLayout | undefined>();
	const facts = createWeakCache(({ package: _root, ...rest }: QuerySemanticPackage) => rest);
	const groups = createWeakCache((pkg: QueryPackage) => {
		const grouped: Record<QueryInstruction['kind'], QueryInstruction[]> = { select: [], destroy: [] };
		for (const instruction of pkg.instructions) {
			check();
			grouped[instruction.kind].push(instruction);
		}
		return grouped;
	});
	const empty: readonly QueryInstruction[] = [];

	function instructions(pkg: QueryPackage, kind: QuerySelection['kind']) {
		if (kind === 'all') { return pkg.instructions; }
		if (kind === 'none') { return empty; }
		return groups.getOrCompute(pkg)[kind];
	}

	return function project(analysis: QueryAnalysisResult | QuerySemanticAnalysisResult, selection: QuerySelection,
		index?: StatementIndex): QueryPackagesResult {
		check();
		if (analysis.status === 'skipped') { return freezeSnapshot(analysis); }
		const { key, kind, summary, hasLayout } = selection;
		return results.getOrCompute([key, hasLayout].join('/'), () => {
			const { uri, sourceVersion, skippedPackages } = analysis.model;
			const semantic = 'packages' in analysis ? analysis : undefined;
			const packages: QueryPackageRecord[] = [];
			for (const [packageIndex, pkg] of analysis.model.packages.entries()) {
				check();
				const layout = index && layouts.getOrCompute(pkg, () => {
					const statement = index.statementFor(pkg.range);
					return statement && { statementRange: statement.range, statementAnchor: statement.anchor, comments: statement.comments };
				});
				if (hasLayout !== undefined && hasLayout !== !!layout) { continue; }
				packages.push(records.getOrCompute(key + '/' + packageIndex, () => ({
					packageIndex, range: pkg.range, instructions: instructions(pkg, kind),
					...(selection.layout && layout && { layout }),
					...(summary && { summary: querySyntaxFacts(pkg, check).syntax }),
					...(semantic && { semantics: facts.getOrCompute(semantic.packages[packageIndex]) }),
				})));
			}
			return freezeSnapshot({ status: 'ready', uri, sourceVersion, skippedPackages, packages,
				...(semantic?.metadataMode && { metadataMode: semantic.metadataMode }),
				...(semantic?.nameResolutionVersion && { nameResolutionVersion: semantic.nameResolutionVersion }) });
		});
	};
}
