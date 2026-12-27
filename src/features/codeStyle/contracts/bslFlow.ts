import type { BslCallFact, BslCallsSelection, BslExportFact } from './bslCalls';
import type { IssueLocation, RangeDto, UncheckedReason } from './diagnostics';

export type BslFlowSelection =
    | BslLocalPatternsSelection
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
    | {readonly section:'memberAccesses'}
    | {readonly section:'branchTails'}
    | {readonly section:'controlFlow'; readonly kinds:readonly ('if'|'for'|'while'|'try')[];
       readonly topLevel?:true};
export type BslFlowSkipped<S extends BslFlowSelection['section'] = BslFlowSelection['section']> = {
    readonly status:'skipped'; readonly section:S;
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

export interface BslBranchTailFact {
    readonly methodKey: string;
    readonly keywordRange: RangeDto;
    readonly operatorCount: number;
    readonly branchRanges: readonly RangeDto[];
    readonly hasExplicitExit: boolean;
}

export type LocalPatternKind = 'assignmentRun'|'foreach'|'if';
export type LocalObjectKind = 'array'|'structure'|'valueTable'|'valueTableRow'|'map';
export type LocalScalarKind = 'boolean'|'number'|'string'|'date'|'undefined';
export type LocalOperationKind = 'assign'|'call'|'if';
export type BslLocalPatternsSelection = {
  readonly section:'localPatterns';
  readonly kinds: readonly LocalPatternKind[];
  readonly filter?: {
    readonly receiverKinds?: readonly LocalObjectKind[];
    readonly methodNames?: readonly string[];
    readonly operationKinds?: readonly LocalOperationKind[];
  };
};
export type BslLocalProof = {
  readonly objectKind?: LocalObjectKind;
  readonly allocationKey?: string; // доказанная локальная идентичность
  readonly ownerKey?: string;      // для строки таблицы
  readonly scalarKind?: LocalScalarKind;
  readonly memberKnown?: true;     // существование именно данного члена доказано
  readonly columnTyping?: 'untyped'|'scalar'|'unknown'; // только для доказанного члена ValueTableRow; scalar требует scalarKind
  readonly elementKinds?: readonly LocalScalarKind[]; // лишь если доказан каждый элемент массива
};
export type BslLocalPath = {
  readonly kind:'path';
  readonly root:string; // исходное написание
  readonly bindingKey:string; // метод + нормализованное имя локального связывания
  readonly member?:string; // только прямой доступ, без цепочки индексов/вызовов
  readonly proof?:BslLocalProof;
};
export type BslLocalLiteral = {
  readonly kind:'literal'; readonly scalarKind:LocalScalarKind;
  readonly text:string; // целый литерал из BSL, не произвольное выражение
  readonly value?:string|boolean; // декодированный строковый/булевый литерал
};
export type BslLocalConstructor = {
  readonly kind:'constructor'; readonly name:string;
  readonly objectKind:LocalObjectKind;
  readonly arguments:readonly BslLocalExpr[];
};
export type BslLocalCall = {
  readonly kind:'call'; readonly receiver:BslLocalPath;
  readonly name:string; readonly arguments:readonly BslLocalExpr[];
};
export type BslLocalExpr = BslLocalPath|BslLocalLiteral|BslLocalCall|BslLocalConstructor
  | {readonly kind:'compare';readonly operator:'='|'<>';readonly left:BslLocalExpr;readonly right:BslLocalExpr}
  | {readonly kind:'and';readonly items:readonly BslLocalExpr[]}
  | {readonly kind:'not';readonly value:BslLocalExpr};
export type BslSimpleAssign = {
  readonly kind:'assign';readonly range:RangeDto;readonly target:BslLocalPath;readonly value:BslLocalExpr;
};
export type BslSimpleCall = {readonly kind:'call';readonly range:RangeDto;readonly expression:BslLocalCall};
export type BslSimpleIf = {
  readonly kind:'if';readonly range:RangeDto;readonly condition:BslLocalExpr;
  readonly then:readonly (BslSimpleAssign|BslSimpleCall)[];
  readonly else?:readonly (BslSimpleAssign|BslSimpleCall)[];
};
export type BslLocalOperation=BslSimpleAssign|BslSimpleCall|BslSimpleIf;
export type LocalPatternBase = {
  readonly methodKey:string;readonly methodName:string;readonly bodyId:number;
  readonly range:RangeDto;
};
export type BslLocalPatternFact =
  | (LocalPatternBase & {readonly kind:'assignmentRun';readonly assignments:readonly BslSimpleAssign[]})
  | (LocalPatternBase & {readonly kind:'foreach';readonly iterator:BslLocalPath;readonly collection:BslLocalPath;
        readonly operations:readonly BslLocalOperation[];
        readonly before?:BslSimpleAssign;
        readonly usesAfter:readonly {readonly bindingKey:string;readonly count:number;
          readonly onlyCountRead?:true}[]})
  | (LocalPatternBase & {readonly kind:'if';readonly operation:BslSimpleIf});

export interface BslMemberAccess {
	readonly range: RangeDto;
	readonly receiverText: string;
	readonly name: string;
	readonly access: 'read' | 'write';
}

type FlowReady<S extends string, T> = { readonly status:'ready'; readonly section:S; readonly uri:string; readonly sourceVersion:string; readonly records: readonly T[] };
type MemberAccessesReady = FlowReady<'memberAccesses', BslMemberAccess> & { readonly incomplete: readonly UncheckedReason[] };
export type BslMemberAccessesResult = BslFlowSkipped<'memberAccesses'> | MemberAccessesReady;
export type BslFlowResult = BslFlowSkipped | MemberAccessesReady
	| (FlowReady<'calls', FlowCall> & {readonly complete:boolean; readonly providers: readonly {readonly name:string;readonly exports: readonly FlowProviderExport[]}[]})
	| FlowReady<'mutations', BslMutationFact> | FlowReady<'controlFlow', BslControlFlowFact>
	| FlowReady<'branchTails', BslBranchTailFact>
	| (FlowReady<'localPatterns', BslLocalPatternFact> & {readonly localNames:readonly string[]});
