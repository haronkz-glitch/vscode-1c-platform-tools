import type { RangeDto } from './diagnostics';

export type BslBodyKind = 'procedure' | 'function' | 'if' | 'elsif' | 'else' | 'for' | 'while' | 'try' | 'except';

export interface BslBodySpacing {
	readonly kind: BslBodyKind;
	readonly keywordText: string;
	readonly keywordRange: RangeDto;
	readonly headerEndRange: RangeDto;
	readonly boundaryText: string;
	readonly boundaryRange: RangeDto;
	readonly nonBlankLines: number;
	readonly blankAfterHeader: boolean;
	readonly blankBeforeBoundary: boolean;
}

export interface BslCommentRow {
	readonly text: string;
	readonly indent: number;
	readonly range: RangeDto;
}

export interface BslMethodLayout {
	readonly kind: 'procedure' | 'function';
	readonly name: string;
	readonly nameRange: RangeDto;
	readonly exported: boolean;
	readonly regions: readonly string[];
	readonly parameters: readonly string[];
	readonly nonBlankLines: number;
	readonly comment?: { readonly rows: readonly BslCommentRow[]; readonly misplaced: boolean };
}

export interface BslComment {
	readonly range: RangeDto;
	readonly length: number;
}

export interface BslAlignment {
	readonly kind: 'assignment' | 'setParameter' | 'insert';
	readonly ordinal: number;
	readonly receiver: string;
	readonly indent: number;
	readonly endLine: number;
	readonly prefixColumn: number;
	readonly gap: string;
	readonly pointRange: RangeDto;
}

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
interface LayoutRecords {
	blocks: BslLayoutBlock;
	queries: BslLayoutQuery;
	bodySpacing: BslBodySpacing;
	methods: BslMethodLayout;
	comments: BslComment;
	alignment: BslAlignment;
}

export type BslLayoutSelection = { [K in keyof LayoutRecords]: { readonly section: K } }[keyof LayoutRecords];
export type BslLayoutResult<S extends keyof LayoutRecords = keyof LayoutRecords> = {
	[K in S]:
		| { readonly status: 'ready'; readonly section: K; readonly uri: string; readonly sourceVersion: string;
			readonly records: readonly LayoutRecords[K][] }
		| { readonly status: 'skipped'; readonly section: K; readonly reason: BslLayoutSkipReason }
}[S];
export type BslLayoutBlocksResult = BslLayoutResult<'blocks'>;
export type BslLayoutQueriesResult = BslLayoutResult<'queries'>;
