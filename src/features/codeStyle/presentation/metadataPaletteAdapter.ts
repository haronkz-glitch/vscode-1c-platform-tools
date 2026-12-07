import type { Disposable } from 'vscode';
import { logger } from '../../../shared/logger';
import { watchMetadataFile, type MetadataFileWatch } from '../../metadata/metadataFileChanges';
import type { PropertyPaletteState, PropertyPaletteViewProvider } from '../../properties/propertyPaletteView';
import { storedFieldCollection, storedFieldTypeKey } from '../core/metadataPropertyKeys';
import {
	currentMetadataPresentationTarget, onMetadataPresentationChange, savedPropertyDiagnostics, withMetadataSource,
	type PresentationTarget,
} from './metadataPresentation';

const log = logger.scope('metadata');

export interface PalettePresentationTarget extends PresentationTarget {
	readonly propertyKey?: string;
}

const childTargets = new WeakMap<object, PalettePresentationTarget>();

export function metadataChildPaletteTarget(owner: PresentationTarget | undefined, child: {
	readonly nodeKind: string;
	readonly name: string;
	readonly tabularSectionName?: string;
}): PalettePresentationTarget | undefined {
	const collection = storedFieldCollection(child.nodeKind);
	if (!owner || !collection || (child.nodeKind === 'tabularAttribute' && !child.tabularSectionName)) {
		return undefined;
	}
	const existing = childTargets.get(child);
	if (existing) {
		return existing;
	}
	const target = withMetadataSource(owner, {
		...owner,
		propertyKey: storedFieldTypeKey(collection, child.name, child.tabularSectionName),
	});
	childTargets.set(child, target);
	return target;
}

export function metadataPaletteDiagnostics(target: PalettePresentationTarget, version?: string): NonNullable<PropertyPaletteState['diagnostics']> {
	const fields = savedPropertyDiagnostics(target, version);
	if (!target.propertyKey) {
		return { target, version, fields };
	}
	const type = fields[target.propertyKey];
	return { target, version, fields: type ? { types: type, typeSingle: type, typeText: type } : {} };
}

export class MetadataPaletteAdapter implements Disposable {
	private watch: MetadataFileWatch | undefined;
	private readonly presentationChanges: Disposable;

	constructor(private readonly palette: PropertyPaletteViewProvider, owner: string) {
		this.presentationChanges = onMetadataPresentationChange((uris, projects) => {
			const snapshot = palette.diagnostics;
			if (!snapshot || palette.owner !== owner) {
				return;
			}
			const { target, version } = snapshot;
			if (!uris || (uris.has(target.uri) && projects?.includes(currentMetadataPresentationTarget(target).projectKey))) {
				palette.updateDiagnostics(target, metadataPaletteDiagnostics(target, version).fields);
			}
		});
	}

	watchSavedValues(
		filePath: string,
		contentVersion: string | undefined,
		snapshot: PropertyPaletteState['diagnostics'],
		readState: () => Promise<{ state: PropertyPaletteState; accept(): void }>,
	): void {
		this.stopWatching();
		if (!contentVersion || !snapshot?.version) {
			return;
		}
		const { target, version } = snapshot;
		const watch = watchMetadataFile(filePath, contentVersion, undefined, {
			known: version,
			onIdenticalContent: (revision) => {
				this.palette.updateDiagnostics(target, metadataPaletteDiagnostics(target, revision).fields, revision);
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
				const { state, accept } = await readState();
				if (this.watch === watch && request === revision && this.palette.diagnostics?.target === target) {
					accept();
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
