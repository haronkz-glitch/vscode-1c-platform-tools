import { createWeakCache } from '../../../cache/cache';
import type { RangeDto } from '../../../contracts/diagnostics';
import type { QuerySyntaxPackage } from '../../../contracts/query';
import { queryPackageNodes } from './querySyntaxNodes';
import type { QueryIdentifier, QueryName, QueryPackage, QuerySelect } from './types';

interface PackageFacts {
	readonly syntax: QuerySyntaxPackage;
	readonly tableNames: readonly (readonly string[])[];
}

const packages = createWeakCache<QueryPackage, PackageFacts>();

export function querySyntaxFacts(pkg: QueryPackage, check: () => void): PackageFacts {
	check();
	return packages.getOrCompute(pkg, () => collect(pkg, check));
}

function collect(pkg: QueryPackage, check: () => void): PackageFacts {
	let sourceCount = 0;
	const tableNames: string[][] = [];
	const tempTableNames: QueryIdentifier[] = [], subqueryAliases: QueryIdentifier[] = [];
	const joinConditionSubqueries: RangeDto[] = [];
	for (const { node, inCondition, first } of queryPackageNodes(pkg, check)) {
		if (node.kind === 'subquery' && inCondition) { joinConditionSubqueries.push(node.range as RangeDto); }
		if (!first) { continue; }
		switch (node.kind) {
			case 'select': {
				const target = node.target as QuerySelect['target'];
				if (target?.kind === 'into') { tempTableNames.push(target.name); }
				break;
			}
			case 'subquery':
				if (node.alias) { subqueryAliases.push(node.alias as QueryIdentifier); }
				break;
			case 'parameter':
				if (Object.hasOwn(node, 'parameter')) { sourceCount++; }
				break;
			case 'table': case 'virtual-table': {
				sourceCount++;
				const { segments } = node.name as QueryName;
				if (segments.length >= 2) {
					tableNames.push(segments.map(segment => { check(); return segment.text; }));
				}
				break;
			}
		}
	}
	function ordered<T extends QueryIdentifier | RangeDto>(items: T[]) {
		if (items.length < 2) { return items; }
		const compare = (left: QueryIdentifier | RangeDto, right: QueryIdentifier | RangeDto) => {
			check();
			const a = 'range' in left ? left.range : left, b = 'range' in right ? right.range : right;
			return a.start.line - b.start.line || a.start.character - b.start.character ||
				a.end.line - b.end.line || a.end.character - b.end.character;
		};
		items.sort(compare);
		return items.filter((item, i) => !i || compare(item, items[i - 1]) !== 0);
	}
	return { tableNames, syntax: {
		range: pkg.range, sourceCount, tempTableNames: ordered(tempTableNames),
		subqueryAliases: ordered(subqueryAliases), joinConditionSubqueries: ordered(joinConditionSubqueries),
	} };
}
