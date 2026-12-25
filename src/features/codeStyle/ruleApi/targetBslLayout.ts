import type { BslAnalysisResult } from '../analysis/bsl/types';
import { buildStatementLayout } from '../analysis/bsl/statementLayout';
import { querySyntaxNodes } from '../analysis/sdbl/syntax/querySyntaxNodes';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import type { BslLayoutBlocksResult, BslLayoutQueriesResult, BslLayoutQuery, BslLayoutResult, BslLayoutSelection } from '../contracts/bslLayout';
import { freezeSnapshot } from '../core/freezeSnapshot';

export function normalizeBslLayoutSelection(value: unknown): BslLayoutSelection {
	if (!value || typeof value !== 'object' || Array.isArray(value) ||
		!Object.hasOwn(value, 'section') || Reflect.ownKeys(value).length !== 1) {
		throw new TypeError('Ожидается { section: "blocks" | "queries" }.');
	}
	const { section } = value as { section: unknown };
	if (section !== 'blocks' && section !== 'queries') { throw new TypeError('Неизвестная секция BSL layout.'); }
	return { section };
}

type BslReader = () => Promise<BslAnalysisResult>;
type QueryReader = () => Promise<QueryAnalysisResult>;

/** The readers, index and results belong to one target assignment, never to an individual rule. */
export function targetBslLayout(check: () => void) {
	let sharedIndex: ReturnType<typeof buildStatementLayout> | undefined;
	const indexFor = (model: import('../analysis/bsl/types').BslModel) => sharedIndex ??= buildStatementLayout(model,check);
	const prepare = async (read: BslReader) => {
		const bsl = await read();
		check();
		if (bsl.status === 'skipped') { return bsl; }
		const { uri, sourceVersion } = bsl.model;
		return { status: 'ready' as const, uri, sourceVersion, index: indexFor(bsl.model) };
	};
	let prepared: ReturnType<typeof prepare> | undefined;
	let blocks: Promise<BslLayoutBlocksResult> | undefined;
	let queries: Promise<BslLayoutQueriesResult> | undefined;

	const project = (selection: BslLayoutSelection, readBsl: BslReader, readQueries: QueryReader): Promise<BslLayoutResult> => {
		check();
		prepared ??= prepare(readBsl);
		if (selection.section === 'blocks') {
			return blocks ??= prepared.then((layout): BslLayoutBlocksResult => {
				check();
				if (layout.status === 'skipped') { return freezeSnapshot({ ...layout, section: 'blocks' }); }
				const { uri, sourceVersion, index } = layout;
				return freezeSnapshot({ status: 'ready', section: 'blocks', uri, sourceVersion, records: index.blocks() });
			});
		}
		return queries ??= prepared.then(async (layout): Promise<BslLayoutQueriesResult> => {
			check();
			if (layout.status === 'skipped') { return freezeSnapshot({ ...layout, section: 'queries' }); }
			const analysis = await readQueries();
			check();
			if (analysis.status === 'skipped') { return freezeSnapshot({ ...analysis, section: 'queries' }); }
			const records: BslLayoutQuery[] = [];
			for (const pkg of analysis.model.packages) {
				check();
				const statement = layout.index.statementFor(pkg.range);
				if (!statement) { continue; }
				let sourceCount = 0;
				for (const node of querySyntaxNodes(pkg)) {
					check();
					if (node.kind === 'table' || node.kind === 'virtual-table' ||
						(node.kind === 'parameter' && Object.hasOwn(node, 'parameter'))) { sourceCount++; }
				}
				records.push({ literalRange: pkg.range, statementRange: statement.range,
					statementAnchor: statement.anchor, comments: statement.comments, sourceCount });
			}
			return freezeSnapshot({ status: 'ready', section: 'queries', uri: layout.uri, sourceVersion: layout.sourceVersion, records });
		});
	};
	return Object.assign(project,{indexFor});
}
