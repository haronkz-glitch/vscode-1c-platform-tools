import type { QuerySemanticAnalysisResult as InternalSemantics } from '../analysis/sdbl/semanticTypes';
import { querySyntaxFacts } from '../analysis/sdbl/syntax/querySyntaxFacts';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import type { QuerySemanticAnalysisResult, QuerySyntaxResult } from '../contracts/query';
import { freezeSnapshot } from '../core/freezeSnapshot';

export function projectQuerySyntax(result: QueryAnalysisResult, check: () => void): QuerySyntaxResult {
	check();
	if (result.status === 'skipped') { return freezeSnapshot(result); }
	const { uri, sourceVersion, skippedPackages, packages } = result.model;
	return freezeSnapshot({ status: 'ready', uri, sourceVersion, skippedPackages,
		packages: packages.map(pkg => querySyntaxFacts(pkg, check).syntax) });
}

export function projectQuerySemantics(result: InternalSemantics, check: () => void): QuerySemanticAnalysisResult {
	check();
	if (result.status === 'skipped') { return freezeSnapshot(result); }
	const { model: { uri, sourceVersion, skippedPackages }, metadataMode, nameResolutionVersion } = result;
	// Rules match expressions and scopes by reference.
	const packages = result.packages.map(({ package: root, ...facts }) => {
		check();
		return { range: root.range, ...facts };
	});
	return freezeSnapshot({ status: 'ready', uri, sourceVersion, skippedPackages, packages,
		...(metadataMode && { metadataMode }), ...(nameResolutionVersion && { nameResolutionVersion }) });
}
