import type { BslToken } from './bslLayout';
import type { FlowCall, FlowProviderExport } from './bslFlow';
import type { BslExportContext } from './bslExports';
import type { IssueLocation, RangeDto } from './diagnostics';

export type BslModuleInfo =
	| { readonly kind: 'common'; readonly name: string; readonly isBase: boolean }
	| { readonly kind: 'managedApplication' | 'ordinaryApplication' | 'session' | 'form' | 'command' | 'service' | 'other' };

export interface CommonModuleFlags {
	readonly clientManagedApplication?: boolean;
	readonly clientOrdinaryApplication?: boolean;
	readonly server?: boolean;
	readonly externalConnection?: boolean;
}

export type BslCallSide = 'client' | 'server' | 'both' | 'unknown';
export type BslCallTransfer = 'client-to-server-context' | 'client-to-server-no-context' | 'same-side' | 'unknown';
export type BslCallKind = 'formMethod' | 'commonModule' | 'other' | 'unknown';
export type BslLoopKind = 'for' | 'while';

export interface BslCallSitesSelection {
	readonly resolve?: never;
	readonly filter?: { readonly calleeNames: readonly string[] };
}

export interface BslCallSyntax {
	readonly kind: 'global' | 'qualified' | 'constructor';
	readonly callee: BslToken;
	readonly calleeName: string;
	readonly receiverName?: string;
	readonly location: IssueLocation;
	readonly index: number;
	readonly caller?: { readonly name: string; readonly kind: 'function' | 'procedure' };
	readonly hasLocalDeclaration: boolean;
	readonly branchContexts: readonly BslExportContext[];
	readonly annotationContexts?: readonly BslExportContext[];
	readonly possibleSides: readonly ('client' | 'server')[];
}

export type BslCallSitesResult =
	| { readonly status: 'ready'; readonly records: readonly BslCallSyntax[] }
	| Extract<BslCallsResult, { status: 'skipped' }>;

export interface BslCallFilter {
	readonly callerMethods?: readonly string[];
	readonly calleeNames?: readonly string[];
	readonly receiverNames?: readonly string[];
	readonly callerSides?: readonly BslCallSide[];
	readonly loopKinds?: readonly BslLoopKind[];
	readonly transfers?: readonly BslCallTransfer[];
	readonly calleeKinds?: readonly BslCallKind[];
}
export interface BslAvailabilityGuard { readonly symbol: string; readonly negated: boolean }
type ArgumentIndexes = readonly number[] | 'all';
export interface BslLocalCallsSelection {
	readonly resolve: 'none';
	readonly argumentIndexes?: ArgumentIndexes;
	readonly filter?: BslCallFilter & { readonly transfers?: never; readonly calleeKinds?: never };
	readonly includeSimpleConditionalExports?: never;
	readonly providerExports?: never;
	readonly flow?: never;
}
interface DirectCalls {
	readonly resolve: 'direct';
	readonly includeSimpleConditionalExports?: true;
	readonly filter?: BslCallFilter;
	readonly providerExports?: readonly { readonly receiverName: string; readonly methodNames: readonly string[] }[];
}
export interface BslDirectCallsSelection extends DirectCalls {
	readonly argumentIndexes?: ArgumentIndexes;
	readonly flow?: never;
}
interface FlowOptions {
	readonly excludeLoops?: true;
	readonly excludeProtectedTryBody?: true;
}
export type BslFlowCallsSelection = DirectCalls & (
	| { readonly argumentIndexes?: ArgumentIndexes; readonly flow: FlowOptions & {
		readonly assignmentRun?: { readonly minLength: number; readonly referenceArgumentIndex?: never;
			readonly literalStringArgumentIndex?: never; readonly minDistinctLiteralValues?: never };
	} }
	| { readonly argumentIndexes: ArgumentIndexes; readonly flow: FlowOptions & {
		readonly assignmentRun: { readonly minLength: number; readonly referenceArgumentIndex: number;
			readonly literalStringArgumentIndex?: never; readonly minDistinctLiteralValues?: never };
	} }
	| { readonly argumentIndexes: ArgumentIndexes; readonly flow: FlowOptions & {
		readonly assignmentRun: { readonly minLength: number; readonly referenceArgumentIndex?: number;
			readonly literalStringArgumentIndex: number; readonly minDistinctLiteralValues?: number };
	} }
);
export type BslCallsSelection = BslLocalCallsSelection | BslDirectCallsSelection | BslFlowCallsSelection;
export type BslFlowCallsResult =
	| { readonly status: 'ready'; readonly uri: string; readonly sourceVersion: string;
		readonly complete: boolean; readonly records: readonly FlowCall[];
		readonly providers: readonly { readonly name: string; readonly exports: readonly FlowProviderExport[] }[] }
	| Extract<BslCallsResult, { status: 'skipped' }>;
export interface BslExportFact {
	readonly availabilityGuard?: BslAvailabilityGuard;
	readonly name: string;
	readonly kind: 'function' | 'procedure';
	readonly parameterCount: number;
	readonly requiredParameterCount: number;
}
export interface BslCallFact {
	readonly availabilityGuard?: BslAvailabilityGuard;
	readonly key: string;
	readonly callerMethod: string;
	readonly callerSide: BslCallSide;
	readonly callee: BslToken;
	readonly calleeName: string;
	readonly receiverName?: string;
	readonly calleeKind: BslCallKind;
	readonly transfer: BslCallTransfer;
	readonly location: IssueLocation;
	readonly loop?: { readonly id: number; readonly kind: BslLoopKind; readonly keywordRange: RangeDto; readonly phase: 'body' | 'condition' };
	readonly argumentCount: number;
	readonly arguments?: readonly { readonly index: number; readonly range: RangeDto; readonly literalString?: string }[];
	readonly providerName?: string;
}
export type BslCallsResult =
	| { readonly status: 'ready'; readonly complete: boolean; readonly records: readonly BslCallFact[];
		readonly providers: readonly { readonly name: string; readonly exports: readonly BslExportFact[] }[] }
	| { readonly status: 'skipped'; readonly reason: 'not-applicable' | 'incomplete' | 'ambiguous-structure'
		| 'unsupported-preprocessor' | 'worker-required' };
