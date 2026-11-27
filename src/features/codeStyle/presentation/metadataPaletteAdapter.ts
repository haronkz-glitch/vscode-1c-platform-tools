import type { Disposable } from 'vscode';
import { logger } from '../../../shared/logger';
import { watchMetadataFile, type MetadataFileWatch } from '../../metadata/metadataFileChanges';
import type { PropertyPaletteState, PropertyPaletteViewProvider } from '../../properties/propertyPaletteView';
import { onMetadataPresentationChange, savedPropertyDiagnostics, type PresentationTarget } from './metadataPresentation';

const log = logger.scope('metadata');

export function metadataPaletteDiagnostics(target: PresentationTarget, version?: string): NonNullable<PropertyPaletteState['diagnostics']> {
	return { target, version, fields: savedPropertyDiagnostics(target, version) };
}

export class MetadataPaletteAdapter implements Disposable {
	private watch: MetadataFileWatch | undefined;
	private readonly presentationChanges: Disposable;

	constructor(private readonly palette: PropertyPaletteViewProvider, owner: string) {
		this.presentationChanges = onMetadataPresentationChange((uris, event) => {
			const snapshot = palette.diagnostics;
			if (!snapshot || palette.owner !== owner) {
				return;
			}
			const { target, version } = snapshot;
			if (event.projectKeys.includes(target.projectKey) && uris.has(target.uri)) {
				palette.updateDiagnostics(target, savedPropertyDiagnostics(target, version));
			}
		});
	}

	watchSavedValues(
		filePath: string,
		contentVersion: string | undefined,
		snapshot: PropertyPaletteState['diagnostics'],
		readState: () => Promise<PropertyPaletteState>,
	): void {
		this.stopWatching();
		if (!contentVersion || !snapshot?.version) {
			return;
		}
		const { target, version } = snapshot;
		const watch = watchMetadataFile(filePath, contentVersion, undefined, {
			known: version,
			onIdenticalContent: (revision) => {
				this.palette.updateDiagnostics(target, savedPropertyDiagnostics(target, revision), revision);
			},
		});
		this.watch = watch;
		let revision = 0;
		watch.onDidChange(async () => {
			const request = ++revision;
			if (!this.palette.visible || this.palette.diagnostics?.target !== target) {
				return;
			}
			try {
				await watch.remember();
				const state = await readState();
				if (this.watch === watch && request === revision) {
					this.palette.updateSavedValues(state);
				}
			} catch (error) {
				log.warn(`палитра: не удалось обновить сохранённые значения: ${String(error)}`);
			}
		});
	}

	stopWatching(): void {
		this.watch?.dispose();
		this.watch = undefined;
	}

	dispose(): void {
		this.stopWatching();
		this.presentationChanges.dispose();
	}
}
