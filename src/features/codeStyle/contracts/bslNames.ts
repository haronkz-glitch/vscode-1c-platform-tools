import type { RangeDto } from './diagnostics';

export type MethodRegion = 'public' | 'internal' | 'private' | 'other';
export interface MethodDeclarationFact {
	readonly region: MethodRegion;
	readonly conditional: boolean;
	readonly hasAnnotations: boolean;
	readonly hasLocalNameLiteral: boolean;
	readonly firstWord: string | null;
}

export type VariableBinding = 'parameter' | 'module-variable' | 'local-variable' | 'none' | 'unknown';
export interface VariableDeclarationFact {
	readonly scopeKey: string;
	readonly name: string;
	readonly range: RangeDto;
	readonly kind: 'parameter' | 'module-variable' | 'local-variable' | 'iterator';
	readonly interceptedParameter: boolean;
}
export type AssignmentRhsForm =
	| { readonly kind: 'constructor'; readonly name: string }
	| { readonly kind: 'terminalProperty'; readonly name: string }
	| { readonly kind: 'terminalCall'; readonly name: string; readonly hasArguments: boolean;
		readonly directReceiverPath?: readonly [string, string] };
export interface VariableAssignmentNameFact {
	readonly scopeKey: string;
	readonly name: string;
	readonly range: RangeDto;
	readonly explicitBinding: VariableBinding;
	readonly interceptedParameter: boolean;
	readonly rhsForm?: AssignmentRhsForm;
	readonly nameWords?: readonly string[] | null;
}

export interface BslVariablesSelection {
	readonly names?: boolean;
	readonly rhs?: boolean;
}
export type BslVariablesResult =
	| { readonly status: 'ready'; readonly declarations: readonly VariableDeclarationFact[];
		readonly assignments: readonly VariableAssignmentNameFact[] }
	| { readonly status: 'skipped'; readonly reason: string };

export interface WordFacts {
	readonly word: string;
	readonly status: 'known' | 'unknown' | 'ambiguous';
	readonly partsOfSpeech: readonly string[];
	readonly hasSpecialNounReading: boolean;
}
export type WordsAnalysisResult =
	| { readonly status: 'ready'; readonly records: readonly WordFacts[] }
	| { readonly status: 'skipped'; readonly reason: string };
