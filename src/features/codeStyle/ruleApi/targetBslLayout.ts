import { bodySpacing } from '../analysis/bsl/bodySpacing';
import { commentPositions, methodLayout } from '../analysis/bsl/methodLayout';
import { alignment } from '../analysis/bsl/alignment';
import type { BslAnalysisResult, BslModel } from '../analysis/bsl/types';
import { buildStatementLayout } from '../analysis/bsl/statementLayout';
import { querySyntaxFacts } from '../analysis/sdbl/syntax/querySyntaxFacts';
import type { QueryAnalysisResult } from '../analysis/sdbl/syntax/types';
import type { BslLayoutBlocksResult, BslLayoutQueriesResult, BslLayoutQuery, BslLayoutResult, BslLayoutSelection } from '../contracts/bslLayout';
import { freezeSnapshot } from '../core/freezeSnapshot';

export function normalizeBslLayoutSelection(value: unknown): BslLayoutSelection {
	if (!value || typeof value !== 'object' || Array.isArray(value) ||
		!Object.hasOwn(value, 'section') || Reflect.ownKeys(value).length !== 1) {
		throw new TypeError('Ожидается единственное поле section для BSL layout.');
	}
	const { section } = value as { section: unknown };
	switch (section) {
		case 'blocks': case 'queries': case 'bodySpacing': case 'methods': case 'comments': case 'alignment':
			return { section };
		default: throw new TypeError('Неизвестная секция BSL layout.');
	}
}

type BslReader = () => Promise<BslAnalysisResult>;
type QueryReader = () => Promise<QueryAnalysisResult>;

/** The readers, index and results belong to one target assignment, never to an individual rule. */
export function targetBslLayout(check: () => void) {
	let sharedIndex: ReturnType<typeof buildStatementLayout> | undefined;
	const indexFor = (model: BslModel) => sharedIndex ??= buildStatementLayout(model,check);
	let comments: ReturnType<typeof commentPositions> | undefined;
	const lightweight = new Map<string, BslLayoutResult>();
	function collect(section: Exclude<BslLayoutSelection['section'], 'blocks' | 'queries'>, model: BslModel): BslLayoutResult {
		const base = { status: 'ready' as const, uri: model.uri, sourceVersion: model.sourceVersion };
		switch (section) {
			case 'bodySpacing': return { ...base, section, records: bodySpacing(model, check) };
			case 'alignment': return { ...base, section, records: alignment(model, check) };
			case 'methods': return { ...base, section, records: methodLayout(model, comments ??= commentPositions(model, check), check) };
			case 'comments': {
				const records = [];
				for (const { text, range } of (comments ??= commentPositions(model, check)).values()) {
					check();
					records.push({ range, length: text.length });
				}
				return { ...base, section, records };
			}
		}
	}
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
		const { section } = selection;
		if (section !== 'blocks' && section !== 'queries') {
			return readBsl().then(bsl => {
				check();
				const cached = lightweight.get(section);
				if (cached) { return cached; }
				const result = freezeSnapshot(bsl.status === 'skipped' ? { ...bsl, section } : collect(section, bsl.model));
				lightweight.set(section, result);
				return result;
			});
		}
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
				const { sourceCount } = querySyntaxFacts(pkg, check).syntax;
				records.push({ literalRange: pkg.range, statementRange: statement.range,
					statementAnchor: statement.anchor, comments: statement.comments, sourceCount });
			}
			return freezeSnapshot({ status: 'ready', section: 'queries', uri: layout.uri, sourceVersion: layout.sourceVersion, records });
		});
	};
	return Object.assign(project,{indexFor});
}
