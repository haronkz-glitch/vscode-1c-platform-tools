import type { RangeDto } from '../../core/types';

export type BslAnalysisResult =
	| { readonly status: 'ready'; readonly model: BslModel }
	| { readonly status: 'skipped'; readonly reason: 'incomplete' | 'ambiguous-structure' | 'unsupported-preprocessor' };

export type BslBodyKind = 'procedure' | 'function' | 'if' | 'elsif' | 'else' | 'for' | 'while' | 'try' | 'except';
export type BslKeyword = BslBodyKind | 'endprocedure' | 'endfunction' | 'then' | 'endif' | 'do' | 'enddo'
	| 'endtry' | 'async' | 'export';

export interface BslToken {
	readonly kind: 'word' | 'symbol' | 'string' | 'date' | 'comment' | 'preprocessor' | 'annotation';
	readonly text: string;
	readonly range: RangeDto;
	readonly keyword?: BslKeyword;
}

export interface BslBody {
	readonly kind: BslBodyKind;
	readonly parentIndex: number | null;
	readonly constructIndex: number;
	readonly headerStart: BslToken;
	readonly headerEnd: BslToken;
	readonly boundary: BslToken;
	readonly inlineStart: boolean;
	readonly inlineEnd: boolean;
}

export interface BslModel {
	readonly uri: string;
	readonly sourceVersion: string;
	readonly text: string;
	readonly lines: readonly string[];
	readonly nonBlankPrefix: readonly number[];
	readonly tokens: readonly BslToken[];
	readonly bodies: readonly BslBody[];
}
