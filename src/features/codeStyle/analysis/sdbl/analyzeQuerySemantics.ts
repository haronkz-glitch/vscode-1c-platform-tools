import { setImmediate } from 'node:timers/promises';
import { freezeSnapshot } from '../../core/freezeSnapshot';
import { SourceDataError } from '../../core/sourceError';
import { querySyntaxNodes } from './querySyntaxNodes';
import { queryNameKey, type QueryTableSchema, type ReadQuerySchema } from './queryTableSchema';
import { resolveQuerySelect } from './resolveQuerySelect';
import { computeQueryRowUpperBound, sumRowUpperBounds } from './rowBounds';
import type { QuerySemanticAnalysisResult, QuerySemanticPackage, QueryTempTableState } from './semanticTypes';
import type { QueryScope } from './sourceResolutionTypes';
import type { QueryAnalysisResult, QueryName, QueryPackage } from './types';

export async function analyzeQuerySemantics(syntax: QueryAnalysisResult,
	token: { readonly isCancellationRequested: boolean }, readSchema?: ReadQuerySchema): Promise<QuerySemanticAnalysisResult> {
	const checkCancellation = () => {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
	};
	checkCancellation();
	if (syntax.status === 'skipped') { return freezeSnapshot(syntax); }

	const packages: QuerySemanticPackage[] = [];
	const schemas = readSchema && new Map<string, QueryTableSchema | undefined>();
	for (const queryPackage of syntax.model.packages) {
		if (readSchema && schemas) {
			for (const node of querySyntaxNodes(queryPackage)) {
				checkCancellation();
				if (node.kind !== 'table' && node.kind !== 'virtual-table') { continue; }
				const name = node.name as QueryName;
				if (name.segments.length < 2) { continue; }
				const key = queryNameKey(name);
				if (!schemas.has(key)) { schemas.set(key, await readSchema(name)); }
			}
		}
		packages.push(await analyzePackage(queryPackage, checkCancellation, schemas));
	}
	// Host может получить запрос отмены во время последней инструкции.
	await setImmediate();
	checkCancellation();
	return freezeSnapshot({ status: 'ready', model: syntax.model, packages, ...(schemas && { metadataMode: 'query-tables' }) });
}

async function analyzePackage(queryPackage: QueryPackage, checkCancellation: () => void,
	schemas?: ReadonlyMap<string, QueryTableSchema | undefined>): Promise<QuerySemanticPackage> {
	const scopes: QueryScope[] = [];
	const tempTables: QueryTempTableState[] = [];
	// Имя с неопределённым состоянием остаётся занятым до УНИЧТОЖИТЬ.
	const active = new Map<string, QueryTempTableState | undefined>();
	const getTempTableUpperBound = (id: number) => tempTables[id]?.rowUpperBound ?? null;
	let sourceId = 0;
	const nextSourceId = () => sourceId++;
	for (const [instructionIndex, instruction] of queryPackage.instructions.entries()) {
		// Host получает возможность обработать отмену между инструкциями.
		await setImmediate();
		checkCancellation();
		if (instruction.kind === 'destroy') {
			active.delete(instruction.name.text.toLowerCase());
			continue;
		}
		const resolved = resolveQuerySelect(instruction, active, checkCancellation, nextSourceId, schemas);
		for (const scope of resolved.scopes) { scopes.push(scope); }
		const { target } = instruction;
		if (!target) { continue; }

		// Порядок переходов по образцу advanceTempTableRegistry из query-console-1c (MIT, © 2026 Aleksey Yudanov и SeredaLabs).
		// https://github.com/SeredaLabs/query-console-1c/blob/280dfffae795b383a9681afea6997fd27ba34c1b/src/core/query/tempTableLifetimes.ts
		const key = target.name.text.toLowerCase();
		const current = active.get(key);
		if (target.kind === 'into' && active.has(key)) {
			active.set(key, undefined);
			continue;
		}
		if (target.kind === 'add' && !current) { continue; }
		const bound = computeQueryRowUpperBound(instruction, resolved.branches, getTempTableUpperBound, checkCancellation);
		const id = tempTables.length;
		const next: QueryTempTableState = current ? {
			...current,
			id,
			rowUpperBound: sumRowUpperBounds([current.rowUpperBound, bound]),
		} : {
			id,
			createInstructionIndex: instructionIndex,
			name: target.name,
			columns: resolved.columns,
			indexes: instruction.index?.sets ?? [],
			rowUpperBound: bound,
		};
		tempTables.push(next);
		active.set(key, next);
	}
	return { package: queryPackage, scopes, tempTables };
}
