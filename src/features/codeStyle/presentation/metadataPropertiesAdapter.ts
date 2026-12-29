import * as vscode from 'vscode';
import type { MetadataFileReadObserver } from '../../metadata/metadataFileChanges';
import { isStoredFieldCollection, storedFieldTypeKey } from '../core/metadata/metadataPropertyKeys';
import { canonicalFileUri, targetKeyOf } from '../core/identity';
import { persistedVersion } from '../core/sourceVersion';
import {
	affectsPropertyDiagnostics, onMetadataPresentationChange, savedPropertyDiagnostics, withMetadataSource,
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
	readonly read: MetadataFileReadObserver;
	readonly check: MetadataFileReadObserver;
	attach(panel: vscode.WebviewPanel): void;
}

/** Запоминает ревизию до чтения свойств и связывает диагностику с открытой вкладкой. */
export function prepareMetadataPropertiesAdapter(owner: PresentationTarget | undefined, file: string): MetadataPropertiesAdapter | undefined {
	if (!owner) { return undefined; }
	// The editor follows an object renamed inside its source.
	const target = withMetadataSource(owner, { ...owner, uri: canonicalFileUri(vscode.Uri.file(file).toString()),
		targetKey: targetKeyOf({ key: owner.sourceKey }, 'metadata', file) });
	let displayedVersion: string | undefined;
	let displayedContent: string | undefined;
	let sequence = 0;
	let publish: (() => void) | undefined;
	const captureVersion = () => persistedVersion(target.uri, true).catch(() => undefined);
	const observe = (replacesSnapshot: boolean): MetadataFileReadObserver => async (read, contentOf) => {
		const operation = ++sequence;
		const before = await captureVersion();
		const value = await read();
		const content = contentOf(value);
		const matches = content && (replacesSnapshot || content === displayedContent);
		const version = matches && before && before === await captureVersion() ? before : undefined;
		if (operation === sequence) {
			if (replacesSnapshot) { displayedContent = version ? content : undefined; }
			displayedVersion = version;
			publish?.();
		}
		return value;
	};
	return {
		read: observe(true),
		check: observe(false),
		attach(panel) {
			const send = (): void => {
				void panel.webview.postMessage({
					type: 'propertyDiagnostics', fields: savedPropertyDiagnostics(target, displayedVersion),
				});
			};
			publish = send;
			const subscriptions = vscode.Disposable.from(
				onMetadataPresentationChange((uris, projects, readyTarget) => {
					if (affectsPropertyDiagnostics(target, uris, projects, readyTarget)) {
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
				publish = undefined;
				subscriptions.dispose();
			});
		},
	};
}
