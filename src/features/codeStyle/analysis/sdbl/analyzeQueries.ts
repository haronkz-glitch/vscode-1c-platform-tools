import { setImmediate } from 'node:timers/promises';
import type { Parser } from 'web-tree-sitter';
import { freezeSnapshot } from '../../core/freezeSnapshot';
import { SourceDataError } from '../../core/sourceError';
import type { BslAnalysisResult } from '../bsl/types';
import { adaptQuery } from './syntax/adaptQuery';
import { extractQueryLiterals } from './syntax/extractQueryLiterals';
import { createSdblParser } from './syntax/parser';
import type { QueryAnalysisResult, QueryModel } from './syntax/types';

/**
 * @param bsl Результат анализа сохранённого модуля.
 * @param token Токен отмены проверки цели.
 * @returns Промис, который разрешается неизменяемым результатом анализа запросов.
 */
export async function analyzeQueries(bsl: BslAnalysisResult,
	token: { readonly isCancellationRequested: boolean }): Promise<QueryAnalysisResult> {
	const checkCancellation = () => {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
	};
	checkCancellation();
	if (bsl.status === 'skipped') { return freezeSnapshot(bsl); }

	const packages: QueryModel['packages'][number][] = [];
	const skippedPackages: QueryModel['skippedPackages'][number][] = [];
	const progressCallback = () => token.isCancellationRequested;
	let parser: Parser | undefined;
	try {
		for await (const literal of extractQueryLiterals(bsl.model, checkCancellation)) {
			checkCancellation();
			parser ??= await createSdblParser();
			checkCancellation();
			const tree = parser.parse(literal.text, null, { progressCallback });
			try {
				checkCancellation();
				if (!tree) { throw new Error('Парсер SDBL не вернул дерево запроса.'); }
				const result = adaptQuery(tree.rootNode, literal, checkCancellation);
				if (typeof result === 'string') {
					skippedPackages.push({ range: literal.range, reason: result });
				} else {
					packages.push(result);
				}
			} finally {
				tree?.delete();
			}
			// Позволяем Host обработать отмену между синхронными разборами.
			await setImmediate();
			checkCancellation();
		}
	} finally {
		parser?.delete();
	}
	checkCancellation();
	const { uri, sourceVersion } = bsl.model;
	return freezeSnapshot({ status: 'ready', model: { uri, sourceVersion, packages, skippedPackages } });
}
