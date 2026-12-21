import * as path from 'node:path';
import * as vscode from 'vscode';
import { ensureMdSparrowRuntime } from '../../../metadata/mdSparrowBootstrap';
import { supportEnabled } from '../../../metadata/mdSparrowParams';
import { readProjectMetadataTree } from '../../../metadata/metadataTreeService';
import { runtimeSettings } from './metadataReads';
import { readTreeDisk, MetadataTreeChangedError, type TreeReader } from './treeDisk';
export { MetadataTreeChangedError, metadataTreeInventoryParams } from './treeDisk';

export function readMetadataTreeInventory(context: vscode.ExtensionContext, ...args: Parameters<TreeReader>) {
	const [project, , token] = args;
	const root = path.resolve(project.root);
	const settings = runtimeSettings(root);
	const support = supportEnabled();
	return readTreeDisk({
		storage: (context.storageUri ?? context.globalStorageUri).fsPath, support,
		runtime: () => ensureMdSparrowRuntime(context, root),
		check() {
			if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
			if (supportEnabled() !== support || runtimeSettings(root) !== settings) { throw new MetadataTreeChangedError(); }
		},
		read: (runtime, params) => readProjectMetadataTree(context, root, runtime, params, token),
	}, ...args);
}
