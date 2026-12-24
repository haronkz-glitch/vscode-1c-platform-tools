/** API 2: selection for one saved managed form. Keys are stable and scoped to that form. */
import type { MetadataTypeDescription } from '../analysis/metadata/valueTypes';

export const formFields = {
	items: [
		'title',
		'dataPath',
		'commandRef',
		'attached',
		'additionSource',
		'properties',
		'structuredProperties',
	],
	attributes: ['title', 'types', 'main', 'savedData', 'dynamicList'],
	commands: ['title', 'toolTip', 'action'],
	parameters: ['types', 'keyParameter'],
	events: ['handler', 'callType'],
	formProperties: ['title', 'properties', 'structuredProperties', 'excludedCommands', 'commandInterface'],
	bindings: [],
	dataPaths: [],
} as const;
export const formFilters = {
	items: ['keys', 'names', 'types', 'parentKeys', 'propertyNames'],
	attributes: ['keys', 'names', 'parentKeys', 'types'],
	commands: ['keys', 'names'],
	parameters: ['keys', 'names'],
	events: ['keys', 'names', 'ownerKeys'],
	formProperties: ['propertyNames'],
	bindings: ['keys', 'ownerKeys', 'ownerNames', 'kinds', 'eventNames'],
	dataPaths: ['keys', 'names', 'types'],
} as const;
export type FormSection = keyof typeof formFields;
export type FormPartSelection = {
	[S in FormSection]: {
		readonly section: S;
		readonly fields?: readonly (typeof formFields)[S][number][];
		readonly filter?: Readonly<Partial<Record<(typeof formFilters)[S][number], readonly string[]>>>;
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
	readonly properties?: Readonly<Record<string, string>>;
	readonly structuredProperties?: Readonly<Record<string, unknown>>;
	readonly types?: MetadataTypeDescription;
	readonly main?: boolean;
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
			: FormRecord)[];
};
export type FormPublicPart = { [S in FormSection]: FormPart<S> }[FormSection];
export interface FormAnalysisResult extends FormIdentity {
	readonly parts: readonly FormPublicPart[];
}

// Internal Data -> Compute projection. Never expose unresolved evidence in user scripts.
export interface FormBindingEvidence {
	readonly key: string;
	readonly bindingKey: string;
	readonly bindingKind: 'localCommand' | 'action' | 'event';
	readonly ownerKey: string;
	readonly ownerKind: 'form' | 'command' | 'item';
	readonly ownerName?: string;
	readonly eventName?: string;
	readonly reference: string;
	readonly referenceUnknown?: boolean;
	readonly targetPresent?: boolean;
	readonly closed: boolean;
}
export interface FormPathEvidence {
	readonly key: string;
	readonly itemName?: string;
	readonly rawPath: string;
	readonly rootsClosed: boolean;
	readonly rootFound: boolean;
	readonly type?: MetadataTypeDescription;
	readonly columnFound?: boolean;
	readonly columnType?: MetadataTypeDescription;
	readonly dynamicList?: boolean;
}
export interface StructuralReply {
	readonly section: Exclude<FormSection, 'bindings' | 'dataPaths'>;
	readonly records: readonly FormRecord[];
	readonly coverage: FormCoverage;
}
export interface FormPartsReply {
	readonly parts: readonly (
		| StructuralReply
		| {
				readonly section: 'bindings';
				readonly records: readonly FormBindingEvidence[];
				readonly coverage: FormCoverage;
		  }
		| {
				readonly section: 'dataPaths';
				readonly records: readonly FormPathEvidence[];
				readonly coverage: FormCoverage;
		  }
	)[];
}
