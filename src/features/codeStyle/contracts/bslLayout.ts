import type { BslBody, BslToken } from '../analysis/bsl/types';
import type { MethodDeclarationFact, MethodRegion } from './bslNames';
export type { BslBody, BslKeyword, BslToken } from '../analysis/bsl/types';
import type { RangeDto } from './diagnostics';

export type BslBodyKind = 'procedure' | 'function' | 'if' | 'elsif' | 'else' | 'for' | 'while' | 'try' | 'except';

export interface BslBodySpacing {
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
	readonly regions: readonly string[];
	readonly parameters: readonly string[];
	readonly nonBlankLines: number;
	readonly comment?: { readonly rows: readonly BslCommentRow[]; readonly misplaced: boolean };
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

export type BslLayoutSkipReason = 'incomplete' | 'ambiguous-structure' | 'unsupported-preprocessor' | 'worker-required';
type LayoutResult<T> =
	| ({ readonly status: 'ready'; readonly uri: string; readonly sourceVersion: string } & T)
	| { readonly status: 'skipped'; readonly reason: BslLayoutSkipReason };

export interface BslTokensSelection {
	readonly filter?: { readonly kinds: readonly BslToken['kind'][] };
}
export type BslTokensResult = LayoutResult<{
	readonly text: string;
	readonly lines: readonly string[];
	readonly nonBlankPrefix: readonly number[];
	readonly tokens: readonly BslToken[];
	readonly codeTokens: readonly BslToken[];
}>;

export interface BslBodiesSelection {
	readonly filter?: {
		readonly kinds?: readonly BslBodyKind[];
		readonly regions?: readonly MethodRegion[];
		readonly exported?: boolean;
		readonly hasSpacing?: boolean;
	};
	readonly include?: { readonly layout?: true; readonly naming?: true };
}
export interface BslBodyRecord {
	readonly bodyId: number;
	readonly body: BslBody;
	readonly parent?: BslBody;
	readonly firstBranch?: BslBody;
	readonly spacing?: BslBodySpacing;
	readonly exported?: boolean;
	readonly layout?: BslMethodLayout;
	readonly naming?: MethodDeclarationFact;
}
export type BslBodiesResult = LayoutResult<{
	readonly records: readonly BslBodyRecord[];
	readonly namingStatus?: { readonly status: 'ready' } | { readonly status: 'skipped'; readonly reason: string };
}>;

export interface BslStatement {
	readonly from: number;
	readonly end: number;
	readonly bodyId: number;
	readonly ordinal: number;
	readonly segment: number;
	readonly methodKey: string;
	readonly body: BslBody;
	readonly range: RangeDto;
}
export interface BslStatementMethod {
	readonly bodyId: number;
	readonly methodKey: string;
	readonly valid: boolean;
	readonly unsafe: boolean;
	readonly jumps: boolean;
}
export type BslStatementsResult = LayoutResult<{
	readonly records: readonly BslStatement[];
	readonly methods: readonly BslStatementMethod[];
}>;
export type BslBlocksResult = LayoutResult<{ readonly records: readonly BslLayoutBlock[] }>;
export type BslAlignmentResult = LayoutResult<{ readonly records: readonly BslAlignment[] }>;
