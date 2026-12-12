export { registerCodeStyleFeature, getCodeStyleService } from './registerCodeStyleFeature';
export type { CodeStyleService } from './service';
export type {
	RuleContext, RuleContextMethod, RuleDefinition, RuleArea, RuleCategory, SourceKind, Issue, IssueFilter, IssueQueryResult, ScanScope, ScanResult,
	SourceSettingsChange, SourceSettingsEntry, SourceSettingsState,
} from './core/types';
export type { BslModuleInfo, CommonModuleFlags } from './analysis/bsl/types';
export type {
	QuerySemanticAnalysisResult, QueryMetadataAnalysisResult, QuerySemanticPackage, QueryTempTableState, QueryColumnDetail, QueryColumns,
	QueryNameCandidate, QueryNameProblem, QueryNameSection,
} from './analysis/sdbl/semanticTypes';
export type {
	QueryCondition, QueryConditionOperand, QueryFieldBinding, QueryMembership, QueryMembershipPair,
	QueryProjectedColumn, QueryProjection, QueryResolvedExpression, QueryScope, QuerySourceAccess,
} from './analysis/sdbl/sourceResolutionTypes';
