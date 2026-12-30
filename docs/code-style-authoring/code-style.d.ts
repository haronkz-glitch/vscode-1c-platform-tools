/** Code Style API 3 (1С Platform Tools 0.9.40-rev19). Только для разработки, распространяйте один JS-файл. */

export type RuleArea = 'bsl' | 'metadata' | 'forms' | 'queries' | 'rights';
export type RuleCategory = 'style' | 'metadata' | 'performance' | 'security' | 'reliability' | 'compatibility';
export type SourceKind = 'bsl' | 'metadata' | 'form' | 'query' | 'rights';
export type Severity = 'error' | 'warning' | 'information' | 'hint';
export type RuleContextMethod = 'read' | 'readConfiguration' | 'readRelated' | 'checkCancellation' | 'analyzeForm' | 'analyzeWords'
	| 'metadata.list' | 'metadata.properties' | 'metadata.storageStructure' | 'metadata.relations' | 'metadata.owner'
	| 'metadata.members' | 'metadata.resolveType' | 'metadata.resolveMember' | 'metadata.resolveMembers' | 'metadata.roleRights'
	| 'bsl.tokens' | 'bsl.bodies' | 'bsl.variables' | 'bsl.statements' | 'bsl.blocks' | 'bsl.alignment'
	| 'bsl.callSites' | 'bsl.calls' | 'bsl.exports' | 'bsl.flow' | 'bsl.memberAccesses'
	| 'bsl.moduleInfo' | 'bsl.readCommonModuleFlags' | 'bsl.createBranchTracker' | 'sdbl.packages' | 'sdbl.unwrapGroups';

export interface RuleReference {
	readonly title: string;
	readonly url: string;
	readonly points?: readonly string[];
}

export type RuleInput = 'target' | 'configuration';

export interface RuleManifest {
	readonly apiVersion: 3;
	readonly version: string;
	readonly minPlatformToolsVersion: string;
	readonly requires: readonly RuleContextMethod[];
	readonly platformVersion?: string;
	readonly execution?: 'worker';
	readonly prefetch?: readonly RuleInput[];
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly references?: readonly RuleReference[];
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly defaultEnabled: boolean;
	readonly defaultSeverity: Severity;
	readonly sourceKinds: readonly SourceKind[];
	readonly showSuccessBadge?: boolean;
}

export interface RuleOptionDefinition {
	readonly type: 'boolean' | 'string' | 'number' | 'enum';
	readonly default: string | boolean | number;
	readonly title?: string;
	readonly description?: string;
	readonly choices?: readonly string[];
	readonly min?: number;
	readonly max?: number;
	readonly integer?: boolean;
}

export type RuleOptions = Readonly<Record<string, RuleOptionDefinition>>;
type OptionValue<T extends RuleOptionDefinition> = {
	boolean: boolean;
	number: number;
	string: string;
	enum: NonNullable<T['choices']>[number];
}[T['type']];

export interface RuleDefinition<O extends RuleOptions = Record<never, never>> extends RuleManifest {
	readonly documentation: string;
	readonly changes: string;
	readonly options?: O;
	readonly supportsMetadataObjectType?: (type: string) => boolean;
	readonly supportsTarget?: (target: TargetDescriptor) => boolean;
	readonly check: (context: RuleContext<O>) => RuleCheckResult | Promise<RuleCheckResult>;
	readonly fix?: (issue: Issue) => unknown;
}

export interface RuleContext<O extends RuleOptions = Record<never, never>> {
	readonly project: ProjectRef;
	readonly target: TargetDescriptor;
	readonly settings: EffectiveRuleSettings<O>;
	readonly cancellation: CancellationToken;
	readonly sourceVersion: string;
	checkCancellation(): void;
	read(): Promise<TargetSnapshot>;
	/** Select facts from one saved managed form. An empty selection requests no data. */
	analyzeForm(selection?: FormSelection): Promise<FormAnalysisResult>;
	analyzeWords(words: readonly string[]): Promise<WordsAnalysisResult>;
	readonly bsl: Readonly<BslApi>;
	readonly sdbl: Readonly<SdblApi>;
	readonly metadata: Readonly<MetadataApi>;
	readConfiguration(): Promise<ConfigurationProperties>;
	/** Only existing files belonging to the same project may be requested. */
	readRelated(uri: string): Promise<DependencySnapshot>;
	/** Returns undefined when the file is absent at the start of reading. */
	readRelated(uri: string, options: { readonly optional: true }): Promise<DependencySnapshot | undefined>;
}

/** Секции, поля и отборы analyzeForm. Не являются импортами расширения во время исполнения. */
declare const formFields: {
	readonly items: readonly ['title','dataPath','commandRef','attached','additionSource','properties','structuredProperties','propertyFacts'];
	readonly attributes: readonly ['title','types','main','savedData','dynamicList','propertyFacts'];
	readonly rootAttributes: readonly ['types','main','dynamicListPresent'];
	readonly commands: readonly ['title','toolTip','action'];
	readonly parameters: readonly ['types','keyParameter'];
	readonly events: readonly ['handler','callType'];
	readonly formProperties: readonly ['title','properties','structuredProperties','excludedCommands','commandInterface'];
	readonly bindings: readonly [];
	readonly dataPaths: readonly [];
	readonly contextAssignments: readonly [];
	readonly callArguments:readonly [];
	readonly dynamicListFields:readonly ['mainTableReference','columns','columnProperties','attributeProperties','dataProperties'];
};
declare const formFilters: {
	readonly items: readonly ['keys','names','types','parentKeys','propertyNames'];
	readonly attributes: readonly ['keys','names','parentKeys','types','propertyNames'];
	readonly rootAttributes: readonly [];
	readonly commands: readonly ['keys','names'];
	readonly parameters: readonly ['keys','names'];
	readonly events: readonly ['keys','names','ownerKeys'];
	readonly formProperties: readonly ['propertyNames'];
	readonly bindings: readonly ['keys','ownerKeys','ownerNames','kinds','eventNames'];
	readonly dataPaths: readonly ['keys','names','types'];
	readonly callArguments:readonly ['callerMethods','calleeNames','receiverNames','callerSides','calleeKinds','transfers','typeNames'];
	readonly dynamicListFields:readonly ['attributeNames','tableNames','fieldNames','mainTableKinds','columnPropertyNames','attributePropertyNames','dataPropertyNames'];
	readonly contextAssignments: readonly ['names','methodNames','contexts','bindings','accessModes','compatibilities'];
};
export type FormSection = keyof typeof formFields;
export interface FormCallFilter {
	readonly callerMethods?: readonly string[];
	readonly calleeNames?: readonly string[];
	readonly receiverNames?: readonly string[];
	readonly callerSides?: readonly FormCallArgumentFact['callerSide'][];
	readonly calleeKinds?: readonly FormCallArgumentFact['calleeKind'][];
	readonly transfers?: readonly FormCallArgumentFact['transfer'][];
	readonly typeNames?: readonly string[];
}
export type FormPropertyFact =
	| { readonly name:string; readonly state:'present'; readonly value:string|number|boolean|readonly string[]|{readonly common:boolean|'unknown';readonly hasOverrides:boolean|'unknown'} }
	| { readonly name:string; readonly state:'absent'|'unknown'; readonly reason?:string };
export interface FormDynamicListFieldFact {
	readonly name:string;
	readonly columnsState?:'present'|'missing'|'unknown';
	/** Known items whose path cannot be resolved to this field. */
	readonly unresolvedColumnKeys?:readonly string[];
	readonly columns?: readonly {readonly key:string;readonly name?:string;readonly propertyFacts?:readonly FormPropertyFact[]}[];
	readonly dataProperties?:readonly FormPropertyFact[];
}
export interface FormDynamicListFact extends FormRecord {
	readonly tableKey?:string; readonly tableName?:string;
	readonly attributeKey:string; readonly attributeName:string;
	readonly mainTable?:string;readonly mainTableKind?:string;readonly mainTableReference?:'present'|'absent'|'unknown';
	readonly customQuery?:boolean; readonly attributeProperties?: readonly FormPropertyFact[];
	readonly fields:readonly FormDynamicListFieldFact[];
}
export interface FormCallArgumentFact extends FormRecord {
	readonly callKey:string;readonly callerMethod?:string;
	readonly callerSide:'client'|'server'|'both'|'unknown';
	readonly calleeName:string;readonly receiverName?:string;
	readonly calleeKind:'formMethod'|'commonModule'|'other'|'unknown';
	readonly transfer:'client-to-server-no-context'|'client-to-server-context'|'same-side'|'unknown';
	readonly argumentIndex:number;readonly location:{readonly uri:string;readonly range:RangeDto};
	readonly typeNames:readonly string[];readonly typesComplete:boolean;readonly reason?:string;
}
export interface FormAssignmentFilter {
	readonly names?: readonly string[];
	readonly methodNames?: readonly string[];
	readonly contexts?: readonly FormContextAssignmentFact['context'][];
	readonly bindings?: readonly FormContextAssignmentFact['binding'][];
	readonly accessModes?: readonly FormContextAssignmentFact['access'][];
	readonly compatibilities?: readonly FormContextAssignmentFact['compatibility'][];
}
export type FormPartSelection = {
	[S in FormSection]: {
		readonly section: S;
		readonly fields?: readonly (typeof formFields)[S][number][];
		readonly filter?: S extends 'contextAssignments' ? FormAssignmentFilter : S extends 'callArguments' ? FormCallFilter : Readonly<Partial<Record<(typeof formFilters)[S][number], readonly string[]>>>;
	};
}[FormSection];
export interface FormSelection {
	readonly select: readonly FormPartSelection[];
}
export interface FormIdentity {
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly uri: string;
	readonly format: string;
	readonly version: string;
}
export type FormFactState = 'present' | 'missing' | 'unknown' | 'ignored';
export interface FormCoverage {
	readonly complete: boolean;
	readonly status: 'ready' | 'partial';
	readonly scope: 'full' | 'filtered';
	readonly reasons: readonly string[];
	readonly unscopedReasons?:readonly string[];
	/** Known visual identities that could not be associated with a list. */
	readonly unresolvedItems?:readonly {readonly kind:'table'|'column';readonly key:string}[];
	readonly requested?: readonly {
		readonly by: 'keys' | 'names';
		readonly value: string;
		readonly status: 'present' | 'absent' | 'unknown';
	}[];
}
export interface FormRecord {
	readonly key: string;
	readonly name?: string;
	readonly id?: string;
	readonly type?: string;
	readonly parentKey?: string;
	readonly ownerKey?: string;
	readonly ownerKind?: 'form' | 'command' | 'item';
	readonly ownerName?: string;
	readonly eventName?: string;
	readonly title?: string;
	readonly dataPath?: string;
	readonly commandRef?: string;
	readonly attached?: boolean;
	readonly additionSource?: string;
	readonly propertyFacts?:readonly FormPropertyFact[];
	readonly properties?: Readonly<Record<string, string>>;
	readonly structuredProperties?: Readonly<Record<string, unknown>>;
	readonly types?: MetadataTypeDescription;
	readonly main?: boolean;
	readonly dynamicListPresent?:true;
	readonly savedData?: boolean;
	readonly dynamicList?: Readonly<Record<string, unknown>>;
	readonly action?: string;
	readonly toolTip?: string;
	readonly handler?: string;
	readonly callType?: string;
	readonly keyParameter?: boolean;
	readonly excludedCommands?: readonly string[];
	readonly commandInterface?: readonly Readonly<Record<string, unknown>>[];
}
export interface FormContextAssignmentFact extends FormRecord {
	readonly name: string;
	readonly location: { readonly uri: string; readonly range: RangeDto };
	readonly methodName?: string;
	readonly context: 'client' | 'server' | 'client-server-context' | 'no-context' | 'unknown';
	readonly explicitBinding: 'parameter' | 'module-variable' | 'local-variable' | 'none' | 'unknown';
	readonly binding: 'form-attribute' | 'platform-property' | 'local' | 'not-resolved' | 'unknown';
	readonly expectedTypes?: readonly string[];
	readonly actualType?: string;
	readonly access: 'read-only' | 'read-write' | 'unknown';
	readonly compatibility: 'compatible' | 'incompatible' | 'unknown';
	readonly memberId?: string;
	readonly reason?: string;
}
export interface FormBindingFact extends FormRecord {
	readonly bindingKey: string;
	readonly bindingKind: 'localCommand' | 'action' | 'event';
	readonly ownerKey: string;
	readonly ownerKind: 'form' | 'command' | 'item';
	readonly ownerName?: string;
	readonly eventName?: string;
	readonly reference: string;
	readonly status: FormFactState;
	readonly reason?: string;
}
export interface FormDataPathFact extends FormRecord {
	readonly itemKey: string;
	readonly itemName?: string;
	readonly rawPath: string;
	readonly state: FormFactState;
	readonly missingSegment?: string;
	readonly reason?: string;
}
export type FormPart<S extends FormSection = FormSection> = {
	readonly section: S;
	readonly status: 'ready' | 'partial';
	readonly coverage: FormCoverage;
	readonly records: readonly (S extends 'bindings'
		? FormBindingFact
		: S extends 'dataPaths'
			? FormDataPathFact
			: S extends 'contextAssignments' ? FormContextAssignmentFact : S extends 'callArguments' ? FormCallArgumentFact : S extends 'dynamicListFields' ? FormDynamicListFact : FormRecord)[];
} & (S extends 'rootAttributes' ? { readonly rootsComplete:boolean; readonly mainCertain:boolean } : {});
export type FormPublicPart = { [S in FormSection]: FormPart<S> }[FormSection];
export interface FormAnalysisResult extends FormIdentity {
	readonly parts: readonly FormPublicPart[];
}

export interface RoleRightRecord {
	readonly fullName: string;
	readonly name: string;
	readonly value: boolean;
	readonly restricted: boolean;
}

export interface RoleRightsObject {
	readonly kind: string;
	readonly name: string;
	readonly fullName: string;
	readonly displayName: string;
	readonly objectUri?: string;
}

export type EffectiveRoleRight = RoleRightsObject & {
	readonly key: string;
	readonly location: IssueLocation;
	readonly restricted?: boolean;
} & (
	| { readonly value: boolean; readonly origin: 'explicit' | 'default' }
	| { readonly value: 'unknown'; readonly origin: 'unknown'; readonly reason: string; readonly code?: string }
);

export type RoleRightsSelection =
	| { readonly names: readonly string[]; readonly objectKinds?: readonly string[] }
	| { readonly names?: readonly string[]; readonly objectKinds: readonly string[] };

export interface RoleRightsData {
	readonly status: 'ready';
	readonly roleName: string;
	readonly rightsUri: string;
	readonly setForNewObjects?: boolean;
	readonly setForAttributesByDefault?: boolean;
	readonly independentRightsOfChildObjects?: boolean;
	readonly records: readonly RoleRightRecord[];
	readonly objects: readonly RoleRightsObject[];
	readonly rightsByKind: Readonly<Record<string, readonly string[]>>;
	readonly selectedRights?: readonly string[];
	readonly complete: boolean;
	readonly incomplete?: { readonly key: string; readonly reason: string };
}

export type RoleRightsReadResult =
	| { readonly status: 'skipped'; readonly reason: string }
	| (RoleRightsData & {
		effectiveRights(rightName: string, options?: { readonly includeDenied?: boolean }): Iterable<EffectiveRoleRight>;
		/** Последняя строка перечисления без отбора с тем же ключом объекта и права. */
		effectiveRight(fullName: string, rightName: string): EffectiveRoleRight | undefined;
	});

export interface EffectiveRuleSettings<O extends RuleOptions = Record<never, never>> {
	readonly configuredEnabled: boolean;
	readonly enabled: boolean;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly options: { readonly [K in keyof O]: OptionValue<O[K]> };
	readonly revision: string;
}

interface Disposable { dispose(): void }
export interface CancellationToken {
	readonly isCancellationRequested: boolean;
	readonly onCancellationRequested: (listener: () => void, thisArgs?: unknown, disposables?: Disposable[]) => Disposable;
}

export interface PositionDto { readonly line: number; readonly character: number }

export interface RangeDto { readonly start: PositionDto; readonly end: PositionDto }

export interface IssueLocation { readonly uri: string; readonly range: RangeDto }

export interface FixAvailability {
	readonly kind: string;
	readonly description?: string;
}

export interface RuleIssue {
	readonly message: string;
	readonly location: IssueLocation;
	readonly anchor?: string;
	readonly relatedLocations?: readonly IssueLocation[];
	readonly fix?: FixAvailability;
	readonly profileId?: string;
	readonly profileLabel?: string;
	readonly propertyDifferences?: readonly PropertyDifference[];
	readonly propertyFindings?: readonly PropertyFinding[];
}

export interface PropertyFinding {
	readonly propertyKey: string;
	readonly message: string;
}

export interface PropertyDifference extends PropertyFinding {
	readonly actual: boolean | string;
	readonly expected: boolean | string;
}

export interface UncheckedReason {
	readonly code: string;
	readonly reason: string;
	readonly propertyKeys?: readonly string[];
}

export interface PropertyCoverage {
	readonly unchecked?: readonly UncheckedReason[];
	readonly checkedPropertyKeys?: readonly string[];
	readonly unverifiedPropertyKeys?: readonly string[];
}

export type RuleCheckResult = readonly RuleIssue[] | (PropertyCoverage & { readonly issues: readonly RuleIssue[] })
	| { readonly status: 'skipped' };

export interface Issue extends RuleIssue {
	readonly id: string;
	readonly ruleId: string;
	readonly area: RuleArea;
	readonly category: RuleCategory;
	readonly severity: Severity;
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly sourceKind: SourceKind;
	readonly sourceVersion: string;
}

export interface ProjectRef {
	readonly key: string;
	readonly root: string;
	readonly layout: ProjectLayout;
	readonly layoutFailures?: readonly ProjectLayoutFailure[];
	readonly candidate: boolean;
	/** Deeper registered projects/candidates belong to their own lifecycle. */
	readonly excludedRoots: readonly string[];
}

export interface TargetDescriptor {
	readonly projectKey: string;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly sourceKind: SourceKind;
	readonly uri: string;
	readonly sourceRoot: string;
	readonly sourceVersion?: string;
	readonly format: SourceFormat;
	readonly objectType?: string;
	readonly objectBelonging?: string;
	readonly name?: string;
	readonly isSourceRoot?: boolean;
	readonly form?: {
		readonly descriptorUri: string;
		readonly moduleUri: string;
		readonly ownerUri?: string;
		readonly ownerFullName?: string;
		readonly own: boolean;
	};
	readonly metadata?: {
		readonly configurationFile: string;
		readonly objectFile: string;
		readonly schemaVersion?: string;
		readonly schemaSupported?: boolean;
		/** Persisted revisions observed by the tree reader, before any rule sees this descriptor. */
		readonly targetVersion?: string;
		readonly configurationVersion?: string;
	};
}

export interface TargetSnapshot {
	readonly kind: SourceKind;
	readonly uri: string;
	readonly version: string;
	readonly text?: string;
	readonly dto?: MetadataProperties;
}

export type MetadataProperties = Readonly<Record<string, unknown>> & {
	readonly catalog?: Readonly<Record<string, unknown>> & {
		readonly codeLength?: string | number;
		readonly codeType?: 'STRING' | 'NUMBER';
		readonly descriptionLength?: string | number;
		readonly hierarchical?: boolean;
		readonly hierarchyType?: 'HIERARCHY_FOLDERS_AND_ITEMS' | 'HIERARCHY_OF_ITEMS';
		readonly limitLevelCount?: boolean;
		readonly levelCount?: string | number;
		readonly foldersOnTop?: boolean;
	};
	readonly document?: Readonly<Record<string, unknown>> & {
		readonly numberLength?: string | number;
		readonly numberType?: 'STRING' | 'NUMBER';
		readonly posting?: 'ALLOW' | 'DENY';
		readonly postInPrivilegedMode?: boolean;
		readonly unpostInPrivilegedMode?: boolean;
		readonly registerRecords?: readonly string[];
	};
	readonly register?: Readonly<Record<string, unknown>> & {
		readonly writeMode?: 'INDEPENDENT' | 'RECORDER_SUBORDINATE';
		readonly informationRegisterPeriodicity?: 'NONPERIODICAL' | 'RECORDER_POSITION' | 'SECOND' | 'DAY' | 'MONTH' | 'QUARTER' | 'YEAR';
	};
	readonly commonModule?: Readonly<Record<string, unknown>> & {
		readonly clientManagedApplication?: boolean;
		readonly clientOrdinaryApplication?: boolean;
		readonly server?: boolean;
		readonly serverCall?: boolean;
		readonly externalConnection?: boolean;
		readonly global?: boolean;
		readonly privileged?: boolean;
		readonly returnValuesReuse?: 'DONT_USE' | 'DURING_REQUEST' | 'DURING_SESSION';
	};
	readonly scalars?: Readonly<Record<string, string | boolean | number>>;
} & (
	{ readonly name: string; readonly version: string } |
	{ readonly kind: string; readonly internalName: string }
);

export interface MetadataProvenance {
	readonly matchedByName?: readonly string[];
	readonly scope: 'sources' | 'local';
	readonly sources: readonly MetadataObjectIdentity[];
	readonly issues: readonly string[];
}
export interface MetadataObjectIdentity {
	readonly view?: 'local';
	readonly provenance?: MetadataProvenance;
	readonly sourceKey: string;
	readonly targetKey: string;
	readonly kind: string;
	readonly name: string;
	readonly fullName: string;
	readonly displayName: string;
	readonly uri: string;
}
export type MetadataObjectRef = string | Pick<MetadataObjectIdentity, 'sourceKey' | 'targetKey' | 'view'>;
export type MetadataRepresentation = 'reference' | 'object';
export interface MetadataTypeAddress {
	readonly object: MetadataObjectRef | { readonly kind: string; readonly name: string };
	readonly representation: MetadataRepresentation;
}
export interface MetadataAlternativeSelection {
	readonly alternative: string;
	readonly representation?: MetadataRepresentation;
}
export type MetadataMembersSelection = { readonly select: 'names' } |
	{ readonly select: 'presence' | 'types'; readonly names: readonly string[] };
type FormListChoice = 'defaultListForm'|'defaultChoiceForm'|'auxiliaryListForm'|'auxiliaryChoiceForm';
type FormGroupedListChoice = FormListChoice|'defaultFolderChoiceForm'|'auxiliaryFolderChoiceForm';
type FormRolePath =
	| `${'catalog'|'chartOfCharacteristicTypes'}.${FormGroupedListChoice}`
	| `${'document'|'businessProcess'|'chartOfAccounts'|'chartOfCalculationTypes'|'enumeration'|'exchangePlan'|'task'}.${FormListChoice}`
	| `register.${'defaultListForm'|'auxiliaryListForm'}`
	| `documentJournal.${'defaultForm'|'auxiliaryForm'}`;
export type MetadataPropertyPath =
	| FormRolePath
	| 'constant.type'
	| 'catalog.codeLength' | 'catalog.codeType' | 'catalog.descriptionLength' | 'catalog.hierarchical'
	| 'catalog.hierarchyType' | 'catalog.limitLevelCount' | 'catalog.levelCount' | 'catalog.foldersOnTop'
	| 'document.numberLength' | 'document.numberType' | 'document.posting'
	| 'document.postInPrivilegedMode' | 'document.unpostInPrivilegedMode'
	| 'register.writeMode' | 'register.informationRegisterPeriodicity'
	| 'commonModule.clientManagedApplication' | 'commonModule.clientOrdinaryApplication' | 'commonModule.server'
	| 'commonModule.serverCall' | 'commonModule.externalConnection' | 'commonModule.global' | 'commonModule.privileged'
	| 'commonModule.returnValuesReuse' | `scalars.${string}`;
export interface MetadataPropertiesSelection { readonly select: readonly MetadataPropertyPath[] }
export type MetadataStorageSelection = {
	readonly dimensions?: {
		readonly names: readonly string[];
		readonly fields: readonly ('position' | 'indexing' | 'master')[];
	};
	readonly register?: readonly ('writeMode' | 'informationRegisterPeriodicity' | 'registerType')[];
	readonly additionalIndexes?: { readonly leadingFields?: readonly string[] };
};
export interface MetadataDimensionStorage {
	readonly name: string;
	readonly position?: number;
	readonly indexing?: 'DONT_INDEX' | 'INDEX' | 'INDEX_WITH_ADDITIONAL_ORDER';
	readonly master?: boolean;
}
export interface MetadataIndexDeclaration {
	readonly name: string;
	readonly table: string;
	readonly indexedFields: readonly string[];
	readonly additionalFields: readonly string[];
}
export interface MetadataStorageProperties {
	readonly kind: 'AccumulationRegister' | 'InformationRegister';
	readonly internalName: string;
	readonly dimensions?: readonly MetadataDimensionStorage[];
	readonly register?: {
		readonly writeMode?: 'INDEPENDENT' | 'RECORDER_SUBORDINATE';
		readonly informationRegisterPeriodicity?: 'NONPERIODICAL' | 'RECORDER_POSITION' | 'SECOND' | 'DAY' | 'MONTH' | 'QUARTER' | 'YEAR';
		readonly registerType?: string;
	};
	readonly additionalIndexes?: {
		readonly declarations: readonly MetadataIndexDeclaration[];
		readonly complete: boolean;
	};
}
export type MetadataDirection = 'incoming' | 'outgoing';
type MetadataSkipped = { readonly status: 'skipped'; readonly reason: string };
export type MetadataObjectListResult = MetadataSkipped |
	{ readonly status: 'ready'; readonly objects: readonly MetadataObjectIdentity[]; readonly complete: true } |
	{ readonly status: 'ready'; readonly objects: readonly MetadataObjectIdentity[]; readonly complete: false;
		readonly incomplete: { readonly key: string; readonly reason: string } };

export type MetadataResolvedMemberResult = MetadataResult<{ readonly member: MetadataMemberResolution }>;

export interface MetadataApi {
	list(kind: string, options?: { readonly view: 'composed' }): Promise<MetadataObjectListResult>;
	owner(): Promise<MetadataResult<{ readonly object: MetadataObjectIdentity; readonly moduleKind?: string }>>;
	members(objectOrType: MetadataObjectRef | MetadataValueType): Promise<MetadataMembersResult>;
	members(objectOrType: MetadataObjectRef | MetadataValueType, selection: { readonly select: 'names' }): Promise<MetadataNamesResult>;
	members(objectOrType: MetadataObjectRef | MetadataValueType,
		selection: { readonly select: 'presence'; readonly names: readonly string[] }): Promise<MetadataPresenceResult>;
	members(objectOrType: MetadataObjectRef | MetadataValueType,
		selection: { readonly select: 'types'; readonly names: readonly string[] }): Promise<MetadataSelectedTypesResult>;
	resolveType(description: MetadataTypeDescription | MetadataTypeAddress | MetadataValueType): Promise<MetadataResolvedTypeResult>;
	resolveType(type: MetadataValueType, selection: MetadataAlternativeSelection): Promise<MetadataResolvedTypeResult>;
	resolveMember(type: MetadataValueType, name: string): Promise<MetadataResolvedMemberResult>;
	/** При undefined пакет не начат. Правило решает, запрашивать ли поля отдельно. */
	resolveMembers(items: readonly { readonly type: MetadataValueType; readonly name: string }[]):
		readonly Promise<MetadataResolvedMemberResult>[] | undefined;
	properties(object: MetadataObjectRef, selection?: MetadataPropertiesSelection): Promise<MetadataPropertiesReadResult>;
	storageStructure(object: MetadataObjectRef, selection: MetadataStorageSelection): Promise<MetadataStorageReadResult>;
	/** По умолчанию связи всех подтверждённых слоёв. При view: 'local' обе стороны принадлежат одному источнику. */
	relations(object: MetadataObjectRef, relationKind: 'documentPostingRegisters',
		direction: MetadataDirection): Promise<MetadataRelationsReadResult>;
	readonly supportsRoleRightsObjectKinds: true;
	/** Записи выбранной роли. Адресаты явных прав расширения могут принадлежать основной конфигурации. */
	roleRights(): Promise<RoleRightsReadResult>;
	roleRights(selection: RoleRightsSelection): Promise<RoleRightsReadResult>;
	roleRights(role: MetadataObjectRef): Promise<RoleRightsReadResult>;
	roleRights(role: MetadataObjectRef, selection: RoleRightsSelection): Promise<RoleRightsReadResult>;
}

type MetadataReady = {
	readonly provenance?: MetadataProvenance;
	readonly status: 'ready';
	readonly object: MetadataObjectIdentity;
	readonly complete: boolean;
	readonly incomplete?: { readonly key: string; readonly reason: string };
};
export type MetadataRelationsReadResult = MetadataSkipped | (MetadataReady & { readonly objects: readonly MetadataObjectIdentity[] });
export type MetadataStorageReadResult = MetadataSkipped | (MetadataReady & { readonly properties?: MetadataStorageProperties });
export type MetadataPropertiesReadResult = MetadataSkipped | (MetadataReady & { readonly properties?: MetadataProperties;
	readonly propertyOrigins?: Readonly<Record<string, MetadataObjectIdentity>> });
export type MetadataMembersResult = MetadataResult<{ readonly members: readonly MetadataMember[];
	readonly coverage?: readonly MetadataMemberResolution[];
	readonly unresolvedNames?: readonly { readonly name: string; readonly incomplete: MetadataIncomplete }[];
	readonly absenceComplete?: true }>;
export type MetadataNamesResult = MetadataResult<{ readonly select: 'names'; readonly names: readonly string[] }>;
export type MetadataPresenceResult = MetadataResult<{ readonly select: 'presence'; readonly fields: readonly MetadataSelectedMember[] }>;
export type MetadataSelectedTypesResult = MetadataResult<{ readonly select: 'types'; readonly fields: readonly MetadataSelectedMember<MetadataTypedAlternative>[] }>;
export type MetadataResolvedTypeResult = MetadataResult<{ readonly type: MetadataValueType }>;

export interface DependencySnapshot {
	readonly uri: string;
	readonly version: string;
	readonly text: string;
}

export interface ConfigurationProperties {
	readonly usePurposes: readonly string[];
	readonly compatibilityMode?: string;
	readonly scriptVariant?: string;
}


export type SourceFormat = 'designer' | 'edt';

export interface SourceRoot {
	readonly dir: string;
	readonly format: SourceFormat;
	readonly name: string;
	readonly version?: string;
	readonly isExtension: boolean;
}

export type ExternalKind = 'processor' | 'report';

export interface ExternalRoot {
	readonly dir: string;
	readonly format: SourceFormat;
	readonly kind: ExternalKind;
	readonly name: string;
	readonly file: string;
}

export interface ProjectLayout {
	readonly configuration?: SourceRoot;
	readonly extensions: readonly SourceRoot[];
	readonly testExtensions: readonly SourceRoot[];
	readonly others: readonly SourceRoot[];
	readonly processors: readonly ExternalRoot[];
	readonly reports: readonly ExternalRoot[];
	readonly testProcessors: readonly ExternalRoot[];
	readonly externals: readonly string[];
	readonly subProjects: readonly string[];
}

export interface ProjectLayoutFailure {
	readonly path: string;
	readonly message: string;
}

// BSL

export interface BslApi {
	tokens(options?: BslTokensSelection): Promise<BslTokensResult>;
	bodies(options?: BslBodiesSelection): Promise<BslBodiesResult>;
	variables(options?: BslVariablesSelection): Promise<BslVariablesResult>;
	statements(): Promise<BslStatementsResult>;
	blocks(): Promise<BslBlocksResult>;
	alignment(): Promise<BslAlignmentResult>;
	callSites(options?: BslCallSitesSelection): Promise<BslCallSitesResult>;
	calls(selection: BslLocalCallsSelection | BslDirectCallsSelection): Promise<BslCallsResult>;
	calls(selection: BslFlowCallsSelection): Promise<BslFlowCallsResult>;
	calls(selection: BslCallsSelection): Promise<BslCallsResult | BslFlowCallsResult>;
	memberAccesses(options?: BslMemberAccessesSelection): Promise<BslMemberAccessesResult>;
	exports(selection: BslExportsSelection): Promise<BslExportsResult>;
	flow<S extends BslFlowSelection['section']>(selection: Extract<BslFlowSelection, { section: S }> & { readonly section: S }): Promise<BslFlowResult<S>>;
	flow(selection: BslFlowSelection): Promise<BslFlowResult>;
	moduleInfo(): BslModuleInfo;
	readCommonModuleFlags(): Promise<CommonModuleFlags | undefined>;
	createBranchTracker(all: number, resolveFlag: (lowerName: string) => readonly [yes: number, no: number] | undefined):
		(directive: BslToken) => number;
}

export type BslKeyword = BslBodyKind | 'endprocedure' | 'endfunction' | 'then' | 'endif' | 'do' | 'enddo'
	| 'endtry' | 'async' | 'export';

export type BslToken = {
	readonly text: string;
	readonly range: RangeDto;
	readonly keyword?: BslKeyword;
} & (
	| { readonly kind: 'comment'; readonly codeIndex?: never }
	| { readonly kind: 'word' | 'symbol' | 'string' | 'date' | 'preprocessor' | 'annotation'; readonly codeIndex: number }
);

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

export type BslSkipReason = 'incomplete' | 'ambiguous-structure' | 'unsupported-preprocessor';

export type BslModuleInfo =
	| { readonly kind: 'common'; readonly name: string; readonly isBase: boolean }
	| { readonly kind: 'managedApplication' | 'ordinaryApplication' | 'session' | 'form' | 'command' | 'service' | 'other' };

export interface CommonModuleFlags {
	readonly clientManagedApplication?: boolean;
	readonly clientOrdinaryApplication?: boolean;
	readonly server?: boolean;
	readonly externalConnection?: boolean;
}

// SDBL

export type QueryPackageSkipReason = 'parse-error' | 'unsupported-syntax';

type QuerySkipped = { readonly status: 'skipped'; readonly reason: BslSkipReason | 'worker-required' };

export interface QueryPackageSkip {
	readonly range: RangeDto;
	readonly reason: QueryPackageSkipReason;
}

interface QueryReady<P> {
	readonly status: 'ready';
	readonly uri: string;
	readonly sourceVersion: string;
	readonly skippedPackages: readonly QueryPackageSkip[];
	readonly packages: readonly P[];
	readonly metadataMode?: 'query-tables';
	readonly nameResolutionVersion?: 1;
}

export interface QueryLayout {
	readonly statementRange: RangeDto;
	readonly statementAnchor: RangeDto;
	readonly comments: readonly CommentRun[];
}

export interface QuerySummary {
	readonly sourceCount: number;
	readonly tempTableNames: readonly QueryIdentifier[];
	readonly subqueryAliases: readonly QueryIdentifier[];
	readonly joinConditionSubqueries: readonly RangeDto[];
}

export interface QueryPackagesSelection {
	readonly filter?: {
		readonly instructionKinds?: readonly QueryInstruction['kind'][];
		readonly hasLayout?: boolean;
	};
	readonly include?: {
		readonly layout?: true;
		readonly summary?: true;
		readonly semantics?: QuerySemanticOptions;
	};
}

export interface QueryPackageRecord {
	readonly packageIndex: number;
	readonly range: RangeDto;
	readonly instructions: readonly QueryInstruction[];
	readonly layout?: QueryLayout;
	readonly summary?: QuerySummary;
	readonly semantics?: QueryPackageFacts;
}

type PackageWithFacts<F extends QuerySemanticFact> = QueryPackageFacts &
	Required<Pick<QueryPackageFacts, Exclude<F, 'conditions'>>>;

type SelectedPackage<S> = QueryPackageRecord
	& (S extends { include: { summary: true } } ? { readonly summary: QuerySummary } : unknown)
	& (S extends { include: { layout: true }; filter: { hasLayout: true } } ? { readonly layout: QueryLayout } : unknown);

type WithSemantics<S, F extends QuerySemanticFact> =
	QueryReady<SelectedPackage<S> & { readonly semantics: PackageWithFacts<F> }>
	& ('nameProblems' extends F ? { readonly nameResolutionVersion: 1 } : unknown)
	& ([F] extends [never] ? unknown : { readonly metadataMode: 'query-tables' });

// A union in one tuple position guarantees neither fact. Distribute only over whole tuples.
type GuaranteedFacts<T extends readonly QuerySemanticFact[]> = number extends T['length'] ? never : {
	[K in QuerySemanticFact]: { [I in keyof T]: [T[I]] extends [K] ? K : never }[number]
}[QuerySemanticFact];

type WithFacts<S, T> = T extends readonly QuerySemanticFact[] ? WithSemantics<S, GuaranteedFacts<T>> : never;

export type QueryPackagesResult<S extends QueryPackagesSelection = QueryPackagesSelection> = QuerySkipped |
	(S extends { include: { semantics: { metadata: true; facts?: never } } } ? WithSemantics<S, QuerySemanticFact>
		: S extends { include: { semantics: { facts: infer T; metadata?: never } } } ? WithFacts<S, T>
		: S extends { include: { semantics: QuerySemanticOptions } } ? WithSemantics<S, never>
		: QueryReady<SelectedPackage<S>>);

export interface SdblApi {
	packages<const S extends QueryPackagesSelection>(options: S): Promise<QueryPackagesResult<S>>;
	packages(options?: QueryPackagesSelection): Promise<QueryPackagesResult>;
	unwrapGroups<T extends QueryExpression | null | undefined>(expression: T): T extends null | undefined ? T : QueryExpression;
}

interface Located {
	readonly range: RangeDto;
}

export type QueryInstruction = { readonly instructionIndex: number } & (QuerySelect | (Located & {
	readonly kind: 'destroy';
	readonly name: QueryIdentifier;
}));

export interface QuerySelect extends Located {
	readonly kind: 'select';
	readonly first: QueryBranch;
	readonly unions: readonly (Located & { readonly kind: 'union' | 'union-all'; readonly branch: QueryBranch })[];
	readonly target?: Located & {
		readonly kind: 'into' | 'add';
		readonly name: QueryIdentifier;
		/** Zero denotes the first branch. */
		readonly branchIndex: number;
	};
	readonly index?: Located & {
		readonly branchIndex: number;
		readonly sets: readonly QueryIndexSet[];
	};
	readonly additionalClauses: readonly QueryAdditionalClause[];
}

export interface QueryBranch extends Located {
	readonly allowed: boolean;
	readonly distinct: boolean;
	readonly top?: QueryLexeme & { readonly clauseRange: RangeDto };
	readonly fields: readonly QueryField[];
	readonly sources: readonly QuerySource[];
	readonly where?: QueryExpression;
	readonly groupBy?: QueryGrouping;
	readonly having?: QueryExpression;
	readonly additionalClauses: readonly QueryAdditionalClause[];
}

export interface QueryField extends Located {
	readonly expression: QueryExpression;
	readonly alias?: QueryIdentifier;
}

export interface QueryIndexSet extends Located {
	readonly unique: boolean;
	readonly fields: readonly QueryExpression[];
}

export type QueryGrouping =
	| (Located & { readonly kind: 'fields'; readonly fields: readonly QueryExpression[] })
	| (Located & {
		readonly kind: 'sets';
		readonly sets: readonly (Located & { readonly fields: readonly QueryExpression[] })[];
	});

export interface QueryAdditionalClause extends Located {
	readonly kind: 'order-by' | 'auto-order' | 'totals' | 'for-update';
	readonly subqueries: readonly QuerySubquery[];
	readonly ordering?: readonly QueryOrderingItem[];
	readonly totals?: QueryTotalsData;
}

export interface QueryOrderingItem extends Located {
	readonly expression: QueryExpression;
	readonly direction?: QueryIdentifier;
}

export interface QueryTotalsData {
	readonly general: boolean;
	readonly fields: readonly QueryField[];
	readonly groups: readonly QueryTotalsGroup[];
}

export interface QueryTotalsGroup extends QueryField {
	readonly hierarchy?: 'hierarchy' | 'only-hierarchy';
	readonly periods?: Located & {
		readonly unit: QueryIdentifier;
		readonly start?: QueryExpression;
		readonly end?: QueryExpression;
	};
}

interface QueryAliasedSource extends Located {
	readonly alias?: QueryIdentifier;
}

export type QuerySource =
	| (QueryAliasedSource & { readonly kind: 'table'; readonly name: QueryName })
	| (QueryAliasedSource & {
		readonly kind: 'virtual-table';
		readonly name: QueryName;
		readonly arguments: readonly (QueryExpression | null)[];
	})
	| (QueryAliasedSource & { readonly kind: 'parameter'; readonly parameter: QueryParameter })
	| (QueryAliasedSource & QuerySubquery)
	| (Located & {
		readonly kind: 'join';
		readonly joinKind: 'inner' | 'left' | 'right' | 'full';
		readonly left: QuerySource;
		readonly right: QuerySource;
		readonly condition: QueryExpression;
	});

export interface QueryIdentifier extends Located {
	readonly text: string;
}

export interface QueryName extends Located {
	readonly kind: 'name';
	readonly segments: readonly QueryIdentifier[];
}

export interface QueryParameter extends Located {
	readonly kind: 'parameter';
	readonly name: QueryIdentifier;
}

export interface QueryLexeme extends Located {
	readonly lexeme: string;
}

export type QueryLiteralExpression = QueryLexeme & { readonly kind: 'literal' } & (
	| { readonly literalKind: 'number' | 'date' | 'null' | 'undefined' }
	| { readonly literalKind: 'string'; readonly value: string }
	| { readonly literalKind: 'boolean'; readonly value: boolean }
	| { readonly literalKind: 'datetime'; readonly parts: readonly QueryLexeme[] }
	| { readonly literalKind: 'type'; readonly type: QueryType }
	| { readonly literalKind: 'predefined-value'; readonly name: QueryName }
);

export interface QueryType extends Located {
	readonly name: QueryName;
	readonly typeKind: 'boolean' | 'date' | 'number' | 'string' | 'reference';
	readonly length?: QueryLexeme;
	readonly precision?: QueryLexeme;
}

export interface QuerySubquery extends Located {
	readonly kind: 'subquery';
	readonly query: QuerySelect;
}

interface QueryExpressionItems extends Located {
	readonly items: readonly QueryExpression[];
}

interface QueryOperation extends Located {
	readonly operatorRange: RangeDto;
}

export type QueryBinaryOperator = 'or' | 'and' | '=' | '<>' | '<=' | '>=' | '<' | '>' | '+' | '-' | '*' | '/';

export type QueryAggregate = 'sum' | 'average' | 'min' | 'max' | 'count';

export type QueryExpression =
	| QueryName
	| QueryParameter
	| QueryLiteralExpression
	| (Located & { readonly kind: 'wildcard'; readonly qualifier?: QueryName })
	| (Located & { readonly kind: 'group'; readonly expression: QueryExpression })
	| (QueryOperation & { readonly kind: 'unary'; readonly operator: 'not' | '+' | '-'; readonly argument: QueryExpression })
	| (QueryOperation & {
		readonly kind: 'binary';
		readonly operator: QueryBinaryOperator;
		readonly left: QueryExpression;
		readonly right: QueryExpression;
	})
	| (QueryOperation & {
		readonly kind: 'membership';
		readonly left: QueryExpression | (QueryExpressionItems & { readonly kind: 'tuple' });
		readonly right: QueryExpression | QuerySubquery | (QueryExpressionItems & { readonly kind: 'list' });
		readonly negated: boolean;
		readonly hierarchy: boolean;
	})
	| (QueryOperation & {
		readonly kind: 'between';
		readonly left: QueryExpression;
		readonly lower: QueryExpression;
		readonly upper: QueryExpression;
		readonly negated: boolean;
	})
	| (QueryOperation & {
		readonly kind: 'like';
		readonly left: QueryExpression;
		readonly pattern: QueryExpression;
		readonly escape?: QueryExpression;
		readonly negated: boolean;
	})
	| (QueryOperation & { readonly kind: 'null-check'; readonly left: QueryExpression; readonly negated: boolean })
	| (QueryOperation & { readonly kind: 'reference-check'; readonly left: QueryExpression; readonly table: QueryName })
	| (Located & { readonly kind: 'call'; readonly name: QueryIdentifier; readonly arguments: readonly QueryExpression[] })
	| (Located & {
		readonly kind: 'aggregate';
		readonly aggregate: QueryAggregate;
		readonly name: QueryIdentifier;
		readonly argument: QueryExpression;
		readonly distinct: boolean;
		readonly wildcard: boolean;
	})
	| (Located & {
		readonly kind: 'case';
		readonly value?: QueryExpression;
		readonly branches: readonly (Located & { readonly condition: QueryExpression; readonly result: QueryExpression })[];
		readonly otherwise?: QueryExpression;
	})
	| (Located & { readonly kind: 'cast'; readonly value: QueryExpression; readonly targetType: QueryType })
	| (Located & { readonly kind: 'dereference'; readonly value: QueryExpression; readonly fields: readonly QueryIdentifier[] })
	| (Located & { readonly kind: 'nested-fields'; readonly table: QueryName; readonly fields: readonly QueryField[] })
	| (Located & { readonly kind: 'empty-table'; readonly fields: readonly QueryIdentifier[] });

export type QuerySemanticFact = 'nameProblems' | 'conditions' | 'memberAccesses' | 'expressionBindings' | 'selects';
export type QuerySemanticOptions =
	| { readonly facts: readonly QuerySemanticFact[]; readonly metadata?: never }
	| { readonly metadata: true; readonly facts?: never };

export interface QueryPackageFacts {
	readonly scopes: readonly QueryScope[];
	readonly tempTables: readonly QueryTempTableState[];
	readonly nameProblems?: readonly QueryNameProblem[];
	readonly memberAccesses?: readonly QueryMemberAccess[];
	readonly memberAccessesIncomplete?: true;
	readonly expressionBindings?: readonly QueryExpressionBinding[];
	readonly selects?: readonly QuerySelectFact[];
}

export interface QueryTempTableState {
	readonly id: number;
	/** Индекс инструкции создания с нуля, общий для версий одного жизненного цикла. */
	readonly createInstructionIndex: number;
	readonly name: QueryIdentifier;
	readonly columns: QueryColumns;
	readonly indexes: readonly QueryIndexSet[];
	readonly rowUpperBound: number | null;
}

export interface QueryColumns {
	readonly names: readonly QueryIdentifier[];
	readonly complete: boolean;
	readonly details?: readonly QueryColumnDetail[];
}

export interface QueryColumnDetail extends QueryColumnFact {
	readonly nameEn?: string;
	readonly declarationRange?: RangeDto;
	readonly type?: MetadataTypeDescription | null;
}

export interface QueryNameCandidate {
	readonly interpretation: 'qualified' | 'unqualified' | 'result-column' | 'nested-field';
	readonly sourceId?: number;
	readonly sourceLabel: string;
	readonly qualifier?: readonly string[];
	readonly qualifierKind?: 'explicit-alias' | 'source-name';
	readonly fieldPath: readonly string[];
	readonly declarationRange?: RangeDto;
}

export type QueryNameSection =
	'select' | 'join' | 'where' | 'group-by' | 'having' | 'order-by' | 'totals' | 'index-by' | 'virtual-argument';

export type QueryNameProblem = {
	readonly range: RangeDto;
	readonly displayName: string;
	readonly section: QueryNameSection;
} & (
	| {
		readonly kind: 'ambiguous';
		readonly reason: 'multiple-field-sources' | 'qualifier-field-conflict' | 'multiple-name-interpretations';
		readonly candidates: readonly QueryNameCandidate[];
	}
	| {
		readonly kind: 'not-found' | 'indeterminate';
		readonly candidates?: readonly QueryNameCandidate[];
	}
);

export interface QuerySourceAccess {
	readonly id: number;
	readonly source: Exclude<QuerySource, { kind: 'join' }>;
	readonly implicit?: true;
	readonly tempTableStateId?: number;
	readonly schema?: QueryTableSchema;
	readonly parameters?: readonly QueryParameterAccess[];
	readonly joinPath?: readonly QueryJoinStep[];
}

type QueryJoin = Extract<QuerySource, { kind: 'join' }>;

export interface QueryJoinStep {
	readonly join: QueryJoin;
	readonly side: 'left' | 'right';
	readonly nullable: boolean;
}

export interface QueryParameterAccess extends QueryTableParameter {
	readonly position: number;
	readonly argument: QueryExpression | null;
	readonly condition?: QueryCondition;
}

export type QueryFieldBinding = { readonly field: QueryName } & (
	| { readonly kind: 'unknown' }
	| { readonly kind: 'direct' | 'dereference'; readonly sourceId: number; readonly name: QueryIdentifier;
		readonly column?: QueryTableField }
);

export interface QueryResolvedExpression {
	readonly expression: QueryExpression;
	readonly fields: readonly QueryFieldBinding[];
}

export interface QueryProjectedColumn extends QueryResolvedExpression {
	readonly name?: QueryIdentifier;
	/** Исходная колонка, полученная при раскрытии звёздочки. */
	readonly expandedField?: { readonly sourceId: number; readonly name: QueryIdentifier; readonly column?: QueryTableField };
}

export interface QueryProjection {
	readonly items: readonly QueryProjectedColumn[];
	/** Известны позиция каждой колонки и их общее число. */
	readonly ordered: boolean;
	readonly columns: QueryColumns;
}

export interface QueryMembershipPair {
	readonly left: QueryResolvedExpression;
	readonly right: QueryProjectedColumn;
}

export interface QueryMembership {
	readonly expression: Extract<QueryExpression, { kind: 'membership' }> & { readonly right: QuerySubquery };
	readonly branches: readonly {
		readonly branch: QueryBranch;
		readonly pairs: readonly QueryMembershipPair[] | null;
	}[];
}

type MembershipExpression = Extract<QueryExpression, { kind: 'membership' }>;

export interface QueryConditionOperand {
	readonly expression: QueryExpression | MembershipExpression['left'] | MembershipExpression['right'];
	readonly possibleSourceIds: readonly number[] | null;
	readonly binding?: QueryExpressionBinding;
	readonly field?: QueryFieldBinding;
}

export interface QueryCondition extends QueryResolvedExpression {
	readonly required: readonly QueryExpression[];
	readonly memberships: readonly QueryMembership[];
	readonly operands: readonly QueryConditionOperand[];
	readonly predicate?: boolean;
	readonly key?: string;
	readonly facts?: readonly QueryConditionFact[];
	readonly mandatoryKeys?: readonly string[];
	readonly subqueryCount?: number;
	readonly alternatives: readonly (readonly QueryExpression[])[];
}

export interface QueryConditionFact {
	readonly expression: QueryExpression;
	readonly fields: readonly QueryFieldBinding[];
	readonly key?: string;
	readonly nullRejectingSourceIds: readonly number[];
	readonly fixedFields: readonly QueryFieldBinding[];
}

export interface QueryScope {
	readonly branch: QueryBranch;
	readonly sources: readonly QuerySourceAccess[];
	readonly fields: readonly QueryFieldBinding[];
	readonly where?: QueryCondition;
	readonly joins: readonly (QueryCondition & { readonly join: QueryJoin;
		readonly leftSourceIds?: readonly number[]; readonly rightSourceIds?: readonly number[] })[];
	readonly memberships: readonly QueryMembership[];
	readonly projection: QueryProjection;
	readonly otherFieldUses?: readonly QueryFieldBinding[];
}

export interface QueryTableField {
	readonly name: string;
	readonly nameEn?: string;
	readonly kind: string;
	readonly type?: MetadataTypeDescription | null;
	readonly valueType?: MetadataValueType;
	readonly source?: string;
	readonly balance?: boolean;
}

export interface QueryTableParameter {
	readonly name: string;
	readonly nameEn?: string;
	readonly kind: string;
}

export interface QueryTableSchema {
	readonly name: string;
	readonly nameEn?: string;
	readonly object: string;
	readonly objectKind: string;
	readonly owner?: MetadataObjectIdentity;
	readonly typeCompositions?: readonly MetadataTypeComposition[];
	readonly kind: 'main' | 'tabularSection' | 'standardTabularSection' | 'virtual';
	readonly complete: boolean;
	readonly fields: readonly QueryTableField[];
	readonly parameters: readonly QueryTableParameter[];
	/** Табличные части из схем подтверждённых источников владельца. */
	readonly nestedTables?: readonly QueryTableSchema[];
	/** Полнота списка частей учитывается независимо от обычных полей. */
	readonly nestedTablesComplete?: boolean;
}

export interface MetadataIncomplete {
	readonly key: string;
	readonly reason: string;
}

export interface MetadataTypeQualifiers {
	readonly stringQualifiers?: { readonly length?: number; readonly allowedLength?: string };
	readonly numberQualifiers?: { readonly digits?: number; readonly fractionDigits?: number; readonly allowedSign?: string };
	readonly dateQualifiers?: { readonly dateFractions?: string };
}

export interface MetadataTypeDescription extends MetadataTypeQualifiers {
	readonly types?: readonly string[];
	readonly typeSets?: readonly string[];
	readonly typeIds?: readonly string[];
}

export interface MetadataTypeComposition extends MetadataTypeDescription {
	readonly source: string;
}

export type MetadataDeclarationKind =
	'broadReference' | 'reference' | 'nonReference' | 'other' | 'opaque' | 'unrecognized';

export interface MetadataDeclaredType {
	readonly name: string;
	readonly canonicalName: string;
	readonly kind: MetadataDeclarationKind;
	readonly part: 'types' | 'typeSets' | 'typeIds';
	readonly definition?: { readonly kind: 'definedType' | 'characteristic'; readonly name: string };
}

export interface MetadataTypeDeclaration extends MetadataTypeDescription {
	readonly entries: readonly MetadataDeclaredType[];
}

export type MetadataAlternativeKind = 'reference' | 'object' | 'table' | 'row' | 'primitive' | 'null' | 'undefined' | 'other';

export interface MetadataTypeAlternative {
	readonly key: string;
	readonly kind: MetadataAlternativeKind;
	readonly name: string;
	readonly queryName?: string;
	readonly qualifiers?: readonly MetadataTypeQualifiers[];
	readonly object?: MetadataObjectIdentity;
	readonly metadataKind?: string;
	readonly section?: string;
}

export interface MetadataValueType {
	readonly declaration: MetadataTypeDeclaration;
	readonly alternatives: readonly MetadataTypeAlternative[];
	readonly complete: boolean;
	readonly incomplete: readonly MetadataIncomplete[];
	readonly single: boolean;
	readonly composite: boolean;
	readonly mixed: boolean;
	readonly origins?: readonly { readonly kind: 'declaration' | 'definition' | 'relation' | 'expression'; readonly name: string }[];
}

export type MetadataMemberKind =
	'attribute' | 'commonAttribute' | 'standardAttribute' | 'dimension' | 'resource' | 'addressingAttribute' |
	'accountingFlag' | 'table' | 'tableField' | 'queryField';

export interface MetadataMember {
	readonly name: string;
	readonly aliases: readonly string[];
	readonly kind: MetadataMemberKind;
	readonly owner?: MetadataObjectIdentity;
	readonly origin: string;
	readonly originObject?: MetadataObjectIdentity;
	readonly type: MetadataValueType;
	readonly rowType?: MetadataValueType;
}

export type MetadataMemberState = 'present' | 'absent' | 'unknown' | 'not-applicable';
export interface MetadataMemberAlternative {
	readonly alternative: MetadataTypeAlternative;
	readonly state: MetadataMemberState;
	readonly member?: MetadataMember;
	readonly incomplete?: MetadataIncomplete;
}

export interface MetadataPresenceAlternative {
	readonly alternative?: MetadataTypeAlternative;
	readonly state: MetadataMemberState;
	readonly incomplete?: MetadataIncomplete;
}

export interface MetadataSelectedMember<T extends MetadataPresenceAlternative = MetadataPresenceAlternative> {
	readonly name: string;
	readonly alternatives: readonly T[];
	readonly complete: boolean;
}

export type MetadataTypedAlternative = MetadataPresenceAlternative & { readonly member?: MetadataMember };

export interface MetadataMemberResolution {
	readonly name: string;
	readonly alternatives: readonly MetadataMemberAlternative[];
	readonly present: readonly MetadataMemberAlternative[];
	readonly absent: readonly MetadataMemberAlternative[];
	readonly unknown: readonly MetadataMemberAlternative[];
	readonly notApplicable: readonly MetadataMemberAlternative[];
	readonly presenceComplete: boolean;
	readonly typeComplete: boolean;
	readonly type: MetadataValueType;
}

export type MetadataResult<T> =
	| { readonly status: 'skipped'; readonly reason: string }
	| (T & { readonly status: 'ready'; readonly complete: boolean; readonly incomplete?: MetadataIncomplete });

export interface QueryColumnOrigin {
	readonly expression?: QueryExpression;
	readonly name?: string;
	readonly branch?: QueryBranch;
	readonly sourceId?: number;
	readonly path?: readonly string[];
	readonly tempTableStateId?: number;
	readonly position?: number;
	readonly type: MetadataValueType;
	readonly projection?: QueryColumnFact;
}

export interface QueryColumnFact {
	readonly name: string;
	readonly position?: number;
	readonly valueType?: MetadataValueType;
	readonly origins?: readonly QueryColumnOrigin[];
}

export interface QueryValueBasis {
	readonly expression: QueryExpression;
	readonly range: RangeDto;
	readonly path: readonly string[];
	readonly displayName: string;
	readonly sourceId?: number;
	readonly key?: string;
	readonly origins: readonly QueryColumnOrigin[];
}

export interface QueryNarrowing {
	readonly evidence: readonly QueryExpression[];
	readonly excluded: readonly MetadataTypeAlternative[];
	readonly contradictory: boolean;
}

export interface QueryExplicitCast {
	readonly expression: Extract<QueryExpression, { kind: 'cast' }>;
	readonly type: MetadataValueType;
}

export interface QueryExpressionBinding extends QueryValueBasis {
	readonly scope?: QueryBranch;
	readonly section: QueryNameSection;
	readonly type: MetadataValueType;
	readonly allowedType: MetadataValueType;
	readonly narrowing: QueryNarrowing;
	readonly incomplete?: MetadataIncomplete;
	readonly explicitCast?: QueryExplicitCast;
}

export interface QueryMemberAccess {
	readonly expression: QueryExpression;
	readonly range: RangeDto;
	readonly name: QueryIdentifier;
	readonly scope?: QueryBranch;
	readonly section: QueryNameSection;
	readonly basis: QueryValueBasis;
	readonly potentialType: MetadataValueType;
	readonly allowedType: MetadataValueType;
	readonly potentialCoverage: MetadataMemberResolution;
	readonly coverage: MetadataMemberResolution;
	readonly type: MetadataValueType;
	readonly narrowing: QueryNarrowing;
	readonly explicitCast?: QueryExplicitCast;
}

export interface QuerySelectFact {
	readonly select: QuerySelect;
	readonly columns: QueryColumns;
}

/** Neutral BSL naming and word facts. Compute Worker only. */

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

export type BslFlowSelection =
    | BslPathAssignmentsSelection
    | BslLocalPatternsSelection
    | {readonly section:'mutations'; readonly filter?: {
        readonly methodNames?:readonly string[];
        readonly methodCalledNames?:readonly string[];
      }; readonly rowSourceMethodNames?:readonly string[]}
    | {readonly section:'branchTails'}
    | {readonly section:'controlFlow'; readonly filter?: {
        readonly kinds?:readonly ('if'|'for'|'while'|'try')[];
        readonly topLevel?:true;
      }};
/** Simple, syntactic paths only. No runtime type or member-existence claims. */
export interface BslPathAssignmentsSelection {
    readonly section: 'pathAssignments';
    readonly filter?: { readonly methodNames?: readonly string[]; readonly memberNames?: readonly string[] };
    readonly include?: { readonly context?: true; readonly prefixMembers?: readonly string[] };
}
export interface BslPathAssignment {
    readonly methodKey: string;
    readonly bodyId: number;
    readonly ordinal: number;
    readonly target: readonly string[];
    readonly value?: readonly string[];
    readonly location: IssueLocation;
    readonly index: number;
}
export interface BslPathMethod {
    readonly key: string;
    readonly name: string;
    readonly kind: 'procedure' | 'function';
    readonly bodyId: number;
    readonly parameters: readonly string[];
    readonly shadows: readonly string[];
    readonly iterators: readonly string[];
    readonly noContext: boolean;
    readonly side: BslCallFact['callerSide'];
    readonly exported: boolean;
    readonly certain: boolean;
}
export interface BslPathContext {
    readonly complete: boolean;
    readonly moduleNames: readonly string[];
    readonly methods: readonly BslPathMethod[];
    readonly bareAssignments: readonly BslPathAssignment[];
    readonly calls: readonly {
        readonly callerKey: string; readonly calleeKey?: string;
        readonly range: RangeDto; readonly index: number; readonly end: number;
        readonly arguments: readonly { readonly index: number; readonly path?: readonly string[];
            readonly byValue: boolean; readonly afterCall?:true }[];
    }[];
    readonly uses: readonly { readonly methodKey: string; readonly path: readonly string[];
        readonly range: RangeDto; readonly index: number }[];
}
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
    readonly literal?: {readonly kind:'string';readonly value:string}|{readonly kind:'boolean';readonly value:boolean}|{readonly kind:'undefined'};
    readonly referenceIdentity?: {
      readonly key:string; readonly bindingName?:string;
      readonly proof:'known-reference'; readonly runStartOrdinal:number;
    };
  }[];
}
export interface FlowProviderExport extends BslExportFact {
  readonly parameters?: readonly {readonly index:number; readonly byValue:boolean;
    readonly defaultValue?: {readonly kind:'string';readonly value:string}|{readonly kind:'boolean';readonly value:boolean}|{readonly kind:'undefined'}|{readonly kind:'unknown'}}[];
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
  readonly filter?: {
    readonly kinds?: readonly LocalPatternKind[];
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

export interface BslMemberAccessesSelection {
	readonly filter?: { readonly access?: readonly ('read' | 'write')[]; readonly names?: readonly string[] };
	readonly section?: never;
	readonly select?: never;
}

export interface BslReceiverAlternative {
	readonly mode: 'ref' | 'object' | 'row' | 'section' | 'manager' | 'structure' | 'literal' | 'unknown';
	readonly object?: {
		readonly kind: string;
		readonly name: string;
		readonly sourceKey?: string;
		readonly targetKey?: string;
		readonly view?: 'local';
		readonly section?: string;
	};
	readonly state: MetadataMemberState;
	readonly receiverType?: MetadataValueType;
	readonly resolution?: MetadataMemberResolution;
	readonly reasons?: readonly MetadataIncomplete[];
}

export interface BslMemberAccess {
	readonly access: 'read' | 'write';
	readonly range: RangeDto;
	readonly receiverRange: RangeDto;
	readonly receiverText: string;
	readonly name: string;
	readonly alternatives: readonly BslReceiverAlternative[];
}

type FlowReady<S extends string, T> = { readonly status:'ready'; readonly section:S; readonly uri:string; readonly sourceVersion:string; readonly records: readonly T[] };
export type BslMemberAccessesResult =
	| Omit<BslFlowSkipped, 'section'>
	| { readonly status: 'ready'; readonly uri: string; readonly sourceVersion: string;
		readonly records: readonly BslMemberAccess[]; readonly incomplete: readonly UncheckedReason[] };

type FlowResults = {
	pathAssignments: { readonly status:'ready'; readonly section:'pathAssignments'; readonly records:readonly BslPathAssignment[];
		readonly uri?:string; readonly sourceVersion?:string; readonly complete:boolean; readonly context?:BslPathContext };
	mutations: FlowReady<'mutations', BslMutationFact>;
	controlFlow: FlowReady<'controlFlow', BslControlFlowFact>;
	branchTails: FlowReady<'branchTails', BslBranchTailFact>;
	localPatterns: FlowReady<'localPatterns', BslLocalPatternFact> & { readonly localNames: readonly string[] };
};
export type BslFlowResult<S extends keyof FlowResults = keyof FlowResults> = BslFlowSkipped<S> | FlowResults[S];

export type BslExportContext = 'managedClient'|'ordinaryClient'|'server'|'externalConnection';
export type BslExportState = 'present'|'missing'|'unknown';
export type BslExportAvailability = 'available'|'unavailable'|'unknown';
export type BslExportSite = {readonly key:string;readonly position:PositionDto};
export type BslExportRequestBase = {readonly receiverName:string;readonly sites:readonly BslExportSite[]};
export interface BslExportsSelection {
	readonly requests: readonly (
		| (BslExportRequestBase & {readonly kind:'export';readonly methodName:string})
		| (BslExportRequestBase & {readonly kind:'visibility'})
	)[];
}
export interface BslExportSiteFact extends BslExportSite {
	readonly contextComplete:boolean;
	readonly contexts:readonly BslExportContext[];
	readonly visibility:'clear'|'shadowed'|'unknown';
}
export type BslRequestedExport = {
	readonly kind:'export';readonly receiverName:string;readonly methodName:string;
	readonly state:BslExportState;
	readonly declaration?: FlowProviderExport;
	readonly sites:readonly (BslExportSiteFact & {
		readonly access:readonly {readonly context:BslExportContext;readonly state:BslExportAvailability}[];
	})[];
};
export type BslRequestedVisibility = {
	readonly kind:'visibility';readonly receiverName:string;readonly sites:readonly BslExportSiteFact[];
};
export type BslExportsResult =
	| {readonly status:'ready';readonly records:readonly (BslRequestedExport|BslRequestedVisibility)[]}
	| {readonly status:'skipped';readonly reason:'not-applicable'|'incomplete'|'ambiguous-structure'|'unsupported-preprocessor'|'worker-required'};
