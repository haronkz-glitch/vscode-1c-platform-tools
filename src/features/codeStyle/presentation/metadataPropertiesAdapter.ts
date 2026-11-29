import * as vscode from 'vscode';
import { metadataFileVersion } from '../../metadata/metadataFileChanges';
import { isStoredFieldCollection, storedFieldTypeKey } from '../core/metadataPropertyKeys';
import { canonicalFileUri, targetKeyOf } from '../core/identity';
import {
	currentMetadataPresentationTarget, onMetadataPresentationChange, savedPropertyDiagnostics, withMetadataSource,
	type PresentationTarget,
} from './metadataPresentation';
export type { PresentationTarget } from './metadataPresentation';

export function metadataStructurePropertyKey(collection: string, name: string, tabularSection?: string): string | undefined {
	return isStoredFieldCollection(collection) ? storedFieldTypeKey(collection, name, tabularSection) : undefined;
}

export function withStructurePropertyKeys<Row extends { name: string }>(
	rows: Row[], collection: string, section?: string,
): Array<Row & { propertyKey?: string }> {
	if (!isStoredFieldCollection(collection)) { return rows; }
	return rows.map((row) => ({ ...row, propertyKey: metadataStructurePropertyKey(collection, row.name, section) }));
}

export function withTabularPropertyKeys<Row extends { name: string }, Section extends { name: string; attributes: Row[] }>(
	rows: Section[],
): Section[] {
	return rows.map((row) => ({ ...row, attributes: withStructurePropertyKeys(row.attributes, 'attributes', row.name) }));
}

export function metadataStructurePropertyKeys(collection: string, names: string[]): Record<string, string> | undefined {
	if (!isStoredFieldCollection(collection)) { return undefined; }
	return Object.fromEntries(names.map((name) => [name, storedFieldTypeKey(collection, name)]));
}

interface MetadataPropertiesAdapter {
	attach(panel: vscode.WebviewPanel): {
		readonly revisions: { known: string; onIdenticalContent(revision: string): void };
		onReadVersion(revision: string): void;
	};
}

/** Запоминает ревизию до чтения свойств и связывает диагностику с открытой вкладкой. */
export async function prepareMetadataPropertiesAdapter(owner: PresentationTarget | undefined, file: string): Promise<MetadataPropertiesAdapter | undefined> {
	if (!owner) { return undefined; }
	// The editor follows an object renamed inside its source.
	const target = withMetadataSource(owner, { ...owner, uri: canonicalFileUri(vscode.Uri.file(file).toString()),
		targetKey: targetKeyOf({ key: owner.sourceKey }, 'metadata', file) });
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
				onMetadataPresentationChange((uris, projects) => {
					if (!uris || (uris.has(target.uri) && projects?.includes(currentMetadataPresentationTarget(target).projectKey))) {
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
