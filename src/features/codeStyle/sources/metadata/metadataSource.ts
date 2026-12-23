import type * as vscode from 'vscode';
import { MetadataReads } from './metadataReads';
import { MetadataSourceProvider as Provider } from './metadataProvider';
import { readMetadataTreeInventory } from './metadataTreeInventory';

export class MetadataSourceProvider extends Provider {
	constructor(context: vscode.ExtensionContext, revision?: (projectKey: string) => number, environmentChanged?: () => void) {
		super(new MetadataReads(context, environmentChanged), (...args) => readMetadataTreeInventory(context, ...args), revision);
	}
}
