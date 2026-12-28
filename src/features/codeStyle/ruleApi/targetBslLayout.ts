import { bodySpacing } from '../analysis/bsl/bodySpacing';
import { commentPositions, methodLayout } from '../analysis/bsl/methodLayout';
import { alignment } from '../analysis/bsl/alignment';
import type { BslAnalysisResult, BslModel, BslToken } from '../analysis/bsl/types';
import { buildStatementLayout, methodKey } from '../analysis/bsl/statementLayout';
import { appendGroup, mergeGroups } from '../analysis/bsl/orderedGroups';
import { createCache } from '../cache/cache';
import type {
	BslAlignmentResult, BslBlocksResult, BslBodiesResult, BslBodiesSelection, BslBodyKind, BslBodyRecord,
	BslStatementMethod, BslStatementsResult, BslTokensResult, BslTokensSelection,
} from '../contracts/bslLayout';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { bodyKey, tokenKey } from './bslLayoutSelection';
import type { targetNamingAnalysis } from './targetNamingAnalysis';

type Ready = Extract<BslAnalysisResult, { status: 'ready' }>;
type GetMethods = ReturnType<typeof targetNamingAnalysis>['methods'];

function tokenIndex(model: BslModel, check: () => void) {
	const groups = new Map<BslToken['kind'], BslToken[]>();
	for (const token of model.tokens) {
		check();
		appendGroup(groups, token.kind, token);
	}
	return groups;
}

function bodyIndex({ bodies, nonBlankPrefix }: BslModel, check: () => void) {
	const groups = new Map<BslBodyKind, BslBodyRecord[]>();
	const ordered = bodies.map((body, bodyId): BslBodyRecord => {
		check();
		const spacing = bodySpacing(body, nonBlankPrefix);
		const record = {
			bodyId, body,
			...(body.parentIndex !== null && { parent: bodies[body.parentIndex] }),
			...(body.constructIndex !== bodyId && { firstBranch: bodies[body.constructIndex] }),
			...('name' in body && { exported: body.headerEnd.keyword === 'export' }),
			...(spacing && { spacing }),
		};
		appendGroup(groups, body.kind, record);
		return record;
	});
	return { groups, ordered };
}

function ready({ uri, sourceVersion }: BslModel) {
	return { status: 'ready' as const, uri, sourceVersion };
}

function compareTokens(a: BslToken, b: BslToken): number {
	return a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character;
}

/** Only synchronous, successful projections are shared. Each caller awaits the target reader independently. */
export function targetBslLayout(check: () => void) {
	let sharedIndex: ReturnType<typeof buildStatementLayout> | undefined;
	const indexFor = (model: BslModel) => sharedIndex ??= buildStatementLayout(model, check);
	let groups: ReturnType<typeof tokenIndex> | undefined;
	const tokenGroups = (model: BslModel) => groups ??= tokenIndex(model, check);
	const tokenResults = createCache<number, BslTokensResult>();
	function tokens(model: BslModel, selection: BslTokensSelection, active: () => void): BslTokensResult {
		return tokenResults.getOrCompute(tokenKey(selection), () => {
			const { text, lines, nonBlankPrefix } = model;
			const kinds = selection.filter?.kinds;
			const tokens = kinds ? mergeGroups(tokenGroups(model), kinds, compareTokens, active) : model.tokens;
			const codeTokens = !kinds ? model.codeTokens : !kinds.includes('comment') ? tokens :
				tokens.filter(t => { active(); return t.kind !== 'comment'; });
			return freezeSnapshot({ ...ready(model), text, lines, nonBlankPrefix, tokens, codeTokens });
		});
	}

	let base: ReturnType<typeof bodyIndex> | undefined;
	let layouts: ReturnType<typeof methodLayout> | undefined;
	const wrappers = createCache<number, BslBodyRecord>();
	const bodyResults = createCache<string, BslBodiesResult>();
	function emptyBodies(selection: BslBodiesSelection, uri: string, sourceVersion: string): BslBodiesResult {
		return bodyResults.getOrCompute(bodyKey(selection), () => freezeSnapshot({
			status: 'ready', uri, sourceVersion, records: [],
			...(selection.include?.naming && { namingStatus: { status: 'ready' as const } }),
		}));
	}
	function bodies(analysis: Ready, selection: BslBodiesSelection, methods: GetMethods, active: () => void): BslBodiesResult {
		return bodyResults.getOrCompute(bodyKey(selection), () => {
			const { model } = analysis;
			const { filter, include } = selection;
			const { groups, ordered } = base ??= bodyIndex(model, check);
			const candidates = filter?.kinds ? mergeGroups(groups, filter.kinds, (a, b) => a.bodyId - b.bodyId, active) : ordered;
			const selected = filter ? candidates.filter(record => {
				active();
				return (filter.exported === undefined || filter.exported === record.exported)
					&& (filter.hasSpacing === undefined || filter.hasSpacing === !!record.spacing)
					&& (!filter.regions || record.exported !== undefined);
			}) : candidates;
			const facts = filter?.regions || include?.naming ? methods(analysis) : undefined;
			if (facts?.status === 'skipped' && filter?.regions) { return freezeSnapshot(facts); }
			const records: BslBodyRecord[] = [];
			for (const record of selected) {
				active();
				const { bodyId } = record;
				const naming = facts?.status === 'ready' ? facts.byBody.get(bodyId) : undefined;
				if (filter?.regions && (!naming || !filter.regions.includes(naming.region))) { continue; }
				if (!include || record.exported === undefined) {
					records.push(record);
					continue;
				}
				const key = bodyId * 4 + Number(!!include.layout) + Number(!!include.naming) * 2;
				records.push(wrappers.getOrCompute(key, () => {
					if (include.layout) {
						layouts ??= methodLayout(model, commentPositions(tokenGroups(model).get('comment') ?? [], check), check);
					}
					return { ...record, ...(include.layout && { layout: layouts!.get(bodyId)! }),
						...(include.naming && naming && { naming }) };
				}));
			}
			return freezeSnapshot({ ...ready(model), records,
				...(include?.naming && { namingStatus: facts?.status === 'skipped' ? facts : { status: 'ready' as const } }) });
		});
	}

	let statementResult: BslStatementsResult | undefined;
	function statements(model: BslModel): BslStatementsResult {
		if (statementResult) { return statementResult; }
		const index = indexFor(model);
		const records = index.statements.map(({ from, end, bodyId, ordinal, segment, methodKey }) => {
			check();
			return { from, end, bodyId, ordinal, segment, methodKey, body: model.bodies[bodyId],
				range: { start: model.codeTokens[from].range.start, end: model.codeTokens[end - 1].range.end } };
		});
		const methods: BslStatementMethod[] = [];
		for (const [bodyId, body] of model.bodies.entries()) {
			check();
			if (!('name' in body)) { continue; }
			const key = methodKey(body);
			methods.push({ bodyId, methodKey: key, valid: index.valid.has(key), unsafe: index.unsafe.has(key), jumps: index.jumps.has(key) });
		}
		return statementResult = freezeSnapshot({ ...ready(model), records, methods });
	}

	let blocks: BslBlocksResult | undefined;
	let aligned: BslAlignmentResult | undefined;
	return {
		indexFor, tokens, bodies, emptyBodies, statements,
		blocks: (model: BslModel) => blocks ??= freezeSnapshot({ ...ready(model), records: indexFor(model).blocks() }),
		alignment: (model: BslModel) => aligned ??= freezeSnapshot({ ...ready(model), records: alignment(model, check) }),
	};
}
