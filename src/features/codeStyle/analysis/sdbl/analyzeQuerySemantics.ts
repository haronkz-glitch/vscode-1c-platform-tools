import { setImmediate } from 'node:timers/promises';
import { freezeSnapshot } from '../../core/freezeSnapshot';
import { SourceDataError } from '../../core/sourceError';
import { querySyntaxNodes } from './querySyntaxNodes';
import { queryTableNameKey, type QueryTableSchema, type ReadQuerySchema } from './queryTableSchema';
import { mergeQueryColumnTypes, resolveQuerySelect } from './resolveQuerySelect';
import { computeQueryRowUpperBound, sumRowUpperBounds } from './rowBounds';
import type { QuerySemanticAnalysisResult, QuerySemanticPackage, QueryTempTableState } from './semanticTypes';
import type { QueryNameProblem, QueryScope } from './sourceResolutionTypes';
import type { QueryAnalysisResult, QueryName, QueryPackage } from './types';

export async function analyzeQuerySemantics(syntax: QueryAnalysisResult,
	token: { readonly isCancellationRequested: boolean }, readSchema?: ReadQuerySchema): Promise<QuerySemanticAnalysisResult> {
	const checkCancellation = () => {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
	};
	checkCancellation();
	if (syntax.status === 'skipped') { return freezeSnapshot(syntax); }

	const packages: QuerySemanticPackage[] = [];
	const schemas = new Map<string, QueryTableSchema | undefined>();
	const loadSchema: ReadQuerySchema | undefined = readSchema && (async parts => {
		checkCancellation();
		const key = queryTableNameKey(parts);
		if (!schemas.has(key)) {
			const schema = await readSchema(parts);
			checkCancellation();
			schemas.set(key, schema);
			if (schema) {
				schemas.set(schema.name.toLowerCase(), schema);
				if (schema.nameEn) { schemas.set(schema.nameEn.toLowerCase(), schema); }
				for (const nested of schema.nestedTables ?? []) {
					schemas.set(nested.name.toLowerCase(), nested);
					if (nested.nameEn) { schemas.set(nested.nameEn.toLowerCase(), nested); }
				}
			}
		}
		return schemas.get(key);
	});
	for (const queryPackage of syntax.model.packages) {
		if (loadSchema) {
			for (const node of querySyntaxNodes(queryPackage)) {
				checkCancellation();
				if (node.kind !== 'table' && node.kind !== 'virtual-table') { continue; }
				const name = node.name as QueryName;
				if (name.segments.length < 2) { continue; }
				await loadSchema(name.segments.map(segment => segment.text));
			}
		}
		packages.push(await analyzePackage(queryPackage, checkCancellation, loadSchema && schemas, loadSchema));
	}
	// Host может получить запрос отмены во время последней инструкции.
	await setImmediate();
	checkCancellation();
	return freezeSnapshot({ status: 'ready', model: syntax.model, packages,
		...(loadSchema && { metadataMode: 'query-tables', nameResolutionVersion: 1 }) });
}

async function analyzePackage(queryPackage: QueryPackage, checkCancellation: () => void,
	schemas?: ReadonlyMap<string, QueryTableSchema | undefined>, loadSchema?: ReadQuerySchema): Promise<QuerySemanticPackage> {
	const scopes: QueryScope[] = [];
	const tempTables: QueryTempTableState[] = [];
	const nameProblems: QueryNameProblem[] = [];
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
		const resolved = await resolveQuerySelect(instruction, active, checkCancellation, nextSourceId, schemas, loadSchema);
		for (const scope of resolved.scopes) { scopes.push(scope); }
		for (const problem of resolved.nameProblems) { nameProblems.push(problem); }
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
		const bound = computeQueryRowUpperBound(instruction, resolved.branches, getTempTableUpperBound, checkCancellation, resolved.uncertainFields);
		const id = tempTables.length;
		const next: QueryTempTableState = current ? {
			...current,
			id,
			columns: mergeQueryColumnTypes(current.columns, [resolved.columns]),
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
	nameProblems.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character ||
		a.range.end.line - b.range.end.line || a.range.end.character - b.range.end.character);
	return { package: queryPackage, scopes, tempTables, ...(loadSchema && { nameProblems }) };
}
