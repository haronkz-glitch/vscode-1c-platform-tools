import type { FlowProviderExport } from './bslFlow';
import type { PositionDto } from './diagnostics';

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
