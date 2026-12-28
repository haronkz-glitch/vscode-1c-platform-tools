import type { BslBodyKind } from '../../contracts/bslLayout';
import type { RangeDto } from '../../contracts/diagnostics';

export type BslAnalysisResult =
	| { readonly status: 'ready'; readonly model: BslModel }
	| { readonly status: 'skipped'; readonly reason: 'incomplete' | 'ambiguous-structure' | 'unsupported-preprocessor' };

export type { BslBodyKind };
export type BslKeyword = BslBodyKind | 'endprocedure' | 'endfunction' | 'then' | 'endif' | 'do' | 'enddo'
	| 'endtry' | 'async' | 'export';

type TokenLocation = {
	readonly text: string;
	readonly range: RangeDto;
	readonly keyword?: BslKeyword;
};
export type BslCodeToken = TokenLocation & {
	readonly kind: 'word' | 'symbol' | 'string' | 'date' | 'preprocessor' | 'annotation';
	readonly codeIndex: number;
};
export type BslToken = BslCodeToken | (TokenLocation & { readonly kind: 'comment'; readonly codeIndex?: never });

export type BslBody = {
	readonly parentIndex: number | null;
	readonly constructIndex: number;
	readonly headerStart: BslToken;
	readonly headerEnd: BslToken;
	readonly boundary: BslToken;
	readonly inlineStart: boolean;
	readonly inlineEnd: boolean;
} & (
	| { readonly kind: 'procedure' | 'function'; readonly name: BslToken }
	| { readonly kind: Exclude<BslBodyKind, 'procedure' | 'function'> }
);

export type BslCodeBody = BslBody & {
	readonly headerStart: BslCodeToken;
	readonly headerEnd: BslCodeToken;
	readonly boundary: BslCodeToken;
};

export interface BslModel {
	readonly uri: string;
	readonly sourceVersion: string;
	readonly text: string;
	readonly lines: readonly string[];
	readonly nonBlankPrefix: readonly number[];
	readonly tokens: readonly BslToken[];
	readonly codeTokens: readonly BslCodeToken[];
	readonly bodies: readonly BslCodeBody[];
}

export type { BslModuleInfo, CommonModuleFlags } from '../../contracts/bslCalls';
