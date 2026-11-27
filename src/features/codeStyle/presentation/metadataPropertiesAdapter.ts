import * as vscode from 'vscode';
import { metadataFileVersion } from '../../metadata/metadataFileChanges';
import { metadataPresentationTarget, onMetadataPresentationChange, savedPropertyDiagnostics } from './metadataPresentation';

interface MetadataPropertiesAdapter {
	attach(panel: vscode.WebviewPanel): {
		readonly revisions: { known: string; onIdenticalContent(revision: string): void };
		onReadVersion(revision: string): void;
	};
}

/** Запоминает ревизию до чтения свойств и связывает диагностику с открытой вкладкой. */
export async function prepareMetadataPropertiesAdapter(projectRoot: string | undefined, file: string,
	objectType: string): Promise<MetadataPropertiesAdapter | undefined> {
	const target = projectRoot && metadataPresentationTarget(projectRoot, vscode.Uri.file(file), objectType);
	if (!target) {
		return undefined;
	}
	const initialRevision = await metadataFileVersion(file, true);
	return {
		attach(panel) {
			let displayedVersion = initialRevision;
			let closed = false;
			const send = (): void => {
				if (!closed) {
					void panel.webview.postMessage({
						type: 'propertyDiagnostics', fields: savedPropertyDiagnostics(target, displayedVersion),
					});
				}
			};
			const subscriptions = vscode.Disposable.from(
				onMetadataPresentationChange((uris, event) => {
					if (uris.has(target.uri) && event.projectKeys.includes(target.projectKey)) {
						send();
					}
				}),
				panel.webview.onDidReceiveMessage((msg: { type?: string } | null) => {
					if (msg?.type === 'ready') {
						send();
					}
				})
			);
			panel.onDidDispose(() => {
				closed = true;
				subscriptions.dispose();
			});
			const onReadVersion = (revision: string): void => {
				displayedVersion = revision;
				send();
			};
			return { revisions: { known: initialRevision, onIdenticalContent: onReadVersion }, onReadVersion };
		},
	};
}
