import type { BslCallFact, BslCallsSelection, BslExportFact } from './bslCalls';
import type { IssueLocation, RangeDto } from './diagnostics';

export type BslFlowSelection =
    | {readonly section:'calls'; readonly calls:BslCallsSelection;
       readonly excludeLoops?:true;
       readonly excludeProtectedTryBody?:true;
       readonly assignmentRun?: {
         readonly minLength:number;
         readonly literalStringArgumentIndex?:number;
         readonly minDistinctLiteralValues?:number;
         readonly referenceArgumentIndex?:number;
       }}
    | {readonly section:'mutations'; readonly methodNames:readonly string[];
       readonly methodCalledNames?:readonly string[];
       readonly rowSourceMethodNames?:readonly string[]}
    | {readonly section:'controlFlow'; readonly kinds:readonly ('if'|'for'|'while'|'try')[];
       readonly topLevel?:true};
export type BslFlowSkipped = {readonly status:'skipped'; readonly section:BslFlowSelection['section'];
    readonly reason:'not-applicable'|'incomplete'|'ambiguous-structure'|'unsupported-preprocessor'|'worker-required'};

export interface FlowCall extends BslCallFact {
  readonly statement?: {
    readonly methodKey:string; readonly bodyId:number; readonly ordinal:number;
    readonly range:RangeDto;
    readonly wholeRhs:true;
    readonly target:{readonly name:string; readonly binding:'local'|'parameter'|'module'|'context'|'unknown'};
  };
  readonly flowArguments?: readonly {
    readonly index:number;
    readonly literal?: {kind:'string';value:string}|{kind:'boolean';value:boolean}|{kind:'undefined'};
    readonly referenceIdentity?: {
      readonly key:string; readonly bindingName?:string;
      readonly proof:'known-reference'; readonly runStartOrdinal:number;
    };
  }[];
}
export interface FlowProviderExport extends BslExportFact {
  readonly parameters?: readonly {readonly index:number; readonly byValue:boolean;
    readonly defaultValue?: {kind:'string';value:string}|{kind:'boolean';value:boolean}|{kind:'undefined'}|{kind:'unknown'}}[];
}

export interface BslMutationFact {
    readonly methodAnnotated?:true; readonly methodExported?:true;
    readonly methodKey:string; readonly methodName:string; readonly methodKind:'procedure'|'function';
    readonly parameterCount:number; readonly requiredParameterCount:number; readonly location:IssueLocation;
    readonly target:{
      readonly rootKind:'bare'|'self'|'row';
      readonly rootName:string;
      readonly binding:'none'|'local'|'parameter'|'module'|'unknown';
      readonly memberName?:string;
      readonly rowOwner?:{readonly name:string;readonly explicitSelf:boolean;
         readonly binding:'none'|'unknown';readonly sourceMethodName?:string};
    };
    readonly operation:'assign'|'call';
    readonly methodCalled?:string;
}

export interface BslControlFlowFact {
    readonly methodKey:string; readonly methodName:string; readonly methodKind:'procedure'|'function';
    readonly kind:'if'|'for'|'while'|'try'; readonly keywordRange:RangeDto;
    readonly topLevel:boolean; readonly branches:readonly ('then'|'elsif'|'else'|'body'|'try'|'except')[];
    readonly bodyOperatorCount:number;
    readonly tail:
      | {readonly kind:'method-end'}
      | {readonly kind:'sole-bare-return'}
      | {readonly kind:'sole-value-return';readonly range:RangeDto;
         readonly valueKind:'literal'|'initialized-local'|'parameter'|'unknown'}
      | {readonly kind:'other'|'unknown'};
}

type FlowReady<S extends string, T> = { readonly status:'ready'; readonly section:S; readonly uri:string; readonly sourceVersion:string; readonly records: readonly T[] };
export type BslFlowResult = BslFlowSkipped
	| (FlowReady<'calls', FlowCall> & {readonly complete:boolean; readonly providers: readonly {readonly name:string;readonly exports: readonly FlowProviderExport[]}[]})
	| FlowReady<'mutations', BslMutationFact> | FlowReady<'controlFlow', BslControlFlowFact>;
