import type { MetadataObjectIdentity } from './targets';

export type Usage =
	| { readonly reason: 'version' | 'direct' | 'all' }
	| { readonly reason: 'kind' | 'content'; readonly kind: string; readonly local?: true }
	| { readonly reason: 'lookup'; readonly name?: string; readonly key?: string; readonly local?: true;
		readonly candidates: readonly string[]; readonly complete: boolean };

export interface ListProjection {
	readonly uri: string;
	readonly sourceKey: string;
	readonly kind: string;
	readonly schema?: string;
	readonly runtimeRevision?: number;
	readonly ownership?: readonly (string | undefined)[];
	readonly objects: readonly MetadataObjectIdentity[];
}

export type VersionCheck = 'required' | { expected: ReadonlyMap<string, string | null> };

export interface FileVersion {
	batch?(verify?: VersionCheck): FileVersion;
	(uri: string, usage?: Usage): Promise<string>;
	observe?(uri: string, usage: Usage, projection?: ListProjection): void;
}

/** null records a checked absence, not a file revision. */
export interface Dependency {
	readonly uri: string;
	readonly version: string | null;
	readonly generation: number;
	readonly inventory?: true;
	readonly usages?: readonly Usage[];
}

export interface InventoryChange {
	readonly projectKey: string;
	readonly root: string;
	readonly kind: string;
	readonly name: string;
	readonly key: string;
	readonly contentOnly?: boolean;
	readonly uncertain?: boolean;
	readonly current?: InventorySlice;
}

export interface InventorySlice {
	readonly version: string;
	readonly complete: boolean;
	list(kind: string): ListProjection | undefined;
	lookup(name?: string, key?: string): readonly string[];
}
