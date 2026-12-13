import { setImmediate } from 'node:timers/promises';
import { createWeakCache } from '../../cache/cache';
import { freezeSnapshot } from '../../core/freezeSnapshot';
import { SourceDataError } from '../../core/sourceError';
import { createQueryMetadata, type QueryMetadata, type ReadQueryFieldType } from './queryMetadata';
import { querySyntaxNodes } from './syntax/querySyntaxNodes';
import type { ReadQuerySchema } from './queryTableSchema';
import { mergeQueryColumnTypes } from './values/queryColumnValues';
import { resolveQuerySelect } from './resolution/resolveQuerySelect';
import type { QueryDirectBindings } from './resolution/resolveQueryFields';
import { computeQueryRowUpperBound, sumRowUpperBounds } from './resolution/rowBounds';
import { QUERY_SEMANTIC_FACTS, type QueryFactsAnalysisResult, type QueryMetadataAnalysisResult, type QuerySemanticAnalysisResult,
	type QuerySemanticFact, type QuerySemanticPackage, type QueryTempTableState } from './semanticTypes';
import type { QueryNameProblem, QueryScope } from './resolution/sourceResolutionTypes';
import type { QueryExpressionBinding, QueryMemberAccess, QuerySelectFact } from './values/queryValueFacts';
import type { QueryAnalysisResult, QueryName, QueryPackage } from './syntax/types';

type Cancellation = { readonly isCancellationRequested: boolean };
const explicitTables = createWeakCache<QueryPackage, readonly (readonly string[])[]>();

export function analyzeQuerySemantics(syntax: QueryAnalysisResult, token: Cancellation,
	readSchema: ReadQuerySchema, readType?: ReadQueryFieldType, facts?: undefined, directBindings?: QueryDirectBindings): Promise<QueryMetadataAnalysisResult>;
export function analyzeQuerySemantics<F extends QuerySemanticFact>(syntax: QueryAnalysisResult, token: Cancellation,
	readSchema: ReadQuerySchema, readType: ReadQueryFieldType | undefined, facts: readonly F[],
	directBindings?: QueryDirectBindings): Promise<QueryFactsAnalysisResult<F>>;
export function analyzeQuerySemantics(syntax: QueryAnalysisResult, token: Cancellation,
	readSchema?: ReadQuerySchema): Promise<QuerySemanticAnalysisResult>;
export async function analyzeQuerySemantics(syntax: QueryAnalysisResult, token: Cancellation,
	readSchema?: ReadQuerySchema, readType?: ReadQueryFieldType, facts?: readonly QuerySemanticFact[],
	directBindings?: QueryDirectBindings): Promise<QuerySemanticAnalysisResult> {
	const checkCancellation = () => {
		if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
	};
	checkCancellation();
	if (syntax.status === 'skipped') { return freezeSnapshot(syntax); }

	const packages: QuerySemanticPackage[] = [];
	const selected = new Set(readSchema ? facts ?? QUERY_SEMANTIC_FACTS : []);
	const metadata = readSchema && selected.size ? createQueryMetadata(readSchema, checkCancellation, readType, directBindings) : undefined;
	for (const queryPackage of syntax.model.packages) {
		if (metadata) {
			const tables = explicitTables.getOrCompute(queryPackage, () => explicitTableNames(queryPackage, checkCancellation));
			for (const table of tables) { await metadata.loadSchema(table); }
		}
		packages.push(await analyzePackage(queryPackage, checkCancellation, selected, metadata));
	}
	// Host может получить запрос отмены во время последней инструкции.
	await setImmediate();
	checkCancellation();
	return freezeSnapshot({ status: 'ready', model: syntax.model, packages,
		...(metadata && { metadataMode: 'query-tables' }), ...(selected.has('nameProblems') && { nameResolutionVersion: 1 }) });
}

function explicitTableNames(queryPackage: QueryPackage, checkCancellation: () => void): readonly (readonly string[])[] {
	const names: string[][] = [];
	for (const node of querySyntaxNodes(queryPackage)) {
		checkCancellation();
		if (node.kind !== 'table' && node.kind !== 'virtual-table') { continue; }
		const name = node.name as QueryName;
		if (name.segments.length >= 2) { names.push(name.segments.map(segment => segment.text)); }
	}
	return names;
}

async function analyzePackage(queryPackage: QueryPackage, checkCancellation: () => void,
	facts: ReadonlySet<QuerySemanticFact>, metadata?: QueryMetadata): Promise<QuerySemanticPackage> {
	const scopes: QueryScope[] = [];
	const tempTables: QueryTempTableState[] = [];
	const nameProblems: QueryNameProblem[] = [];
	const memberAccesses: QueryMemberAccess[] = [];
	const expressionBindings: QueryExpressionBinding[] = [];
	const selects: QuerySelectFact[] = [];
	let memberAccessesIncomplete: true | undefined;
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
		const resolved = await resolveQuerySelect(instruction, active, checkCancellation, nextSourceId, metadata, facts);
		for (const scope of resolved.scopes) { scopes.push(scope); }
		for (const problem of resolved.nameProblems) { nameProblems.push(problem); }
		if (metadata) {
			memberAccesses.push(...resolved.memberAccesses ?? []);
			memberAccessesIncomplete ??= resolved.memberAccessesIncomplete;
			expressionBindings.push(...resolved.expressionBindings ?? []);
			selects.push(...resolved.selects ?? []);
		}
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
			columns: mergeQueryColumnTypes(current.columns, [resolved.columns], true, metadata?.columns),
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
	const byRange = (a: { range: QueryName['range'] }, b: { range: QueryName['range'] }) =>
		a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character ||
		a.range.end.line - b.range.end.line || a.range.end.character - b.range.end.character;
	memberAccesses.sort(byRange);
	expressionBindings.sort(byRange);
	return { package: queryPackage, scopes, tempTables, ...(facts.has('nameProblems') && { nameProblems }),
		...(facts.has('memberAccesses') && { memberAccesses, ...(memberAccessesIncomplete && { memberAccessesIncomplete }) }),
		...(facts.has('expressionBindings') && { expressionBindings }),
		...(facts.has('selects') && { selects }) };
}
