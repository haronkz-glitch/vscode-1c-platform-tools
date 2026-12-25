import type { RangeDto } from './diagnostics';

export type BslLayoutSelection = { readonly section: 'blocks' } | { readonly section: 'queries' };

export interface CommentRun {
	readonly range: RangeDto;
	readonly lineCount: number;
	readonly hasText: boolean;
	readonly placement: 'before' | 'inline' | 'bodyStart';
}

export interface BslLayoutBlock {
	readonly id: number;
	readonly parentId: number | null;
	readonly kind: 'if' | 'for' | 'while' | 'try';
	readonly keywordRange: RangeDto;
	readonly ordinaryCount: number;
	readonly branchCount: number;
	readonly childIds: readonly number[];
	readonly hasDirectConditionalBoundary: boolean;
	readonly comments: readonly CommentRun[];
}

export interface BslLayoutQuery {
	readonly literalRange: RangeDto;
	readonly statementRange: RangeDto;
	readonly statementAnchor: RangeDto;
	readonly sourceCount: number;
	readonly comments: readonly CommentRun[];
}

export type BslLayoutSkipReason = 'incomplete' | 'ambiguous-structure' | 'unsupported-preprocessor' | 'worker-required';
export type BslLayoutBlocksResult =
	| { readonly status: 'ready'; readonly section: 'blocks'; readonly uri: string; readonly sourceVersion: string;
		readonly records: readonly BslLayoutBlock[] }
	| { readonly status: 'skipped'; readonly section: 'blocks'; readonly reason: BslLayoutSkipReason };
export type BslLayoutQueriesResult =
	| { readonly status: 'ready'; readonly section: 'queries'; readonly uri: string; readonly sourceVersion: string;
		readonly records: readonly BslLayoutQuery[] }
	| { readonly status: 'skipped'; readonly section: 'queries'; readonly reason: BslLayoutSkipReason };
export type BslLayoutResult = BslLayoutBlocksResult | BslLayoutQueriesResult;
