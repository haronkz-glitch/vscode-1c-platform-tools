import type { Disposable } from 'vscode';
import type { PropertyPaletteState, PropertyPaletteViewProvider } from '../../properties/propertyPaletteView';
import { createWeakCache } from '../cache/cache';
import { storedFieldCollection, storedFieldTypeKey } from '../core/metadata/metadataPropertyKeys';
import {
	affectsPropertyDiagnostics, onMetadataPresentationChange, savedPropertyDiagnostics, withMetadataSource,
	type PresentationTarget,
} from './metadataPresentation';

export interface PalettePresentationTarget extends PresentationTarget {
	readonly propertyKey?: string;
}

const childTargets = createWeakCache<object, PalettePresentationTarget>();

export function metadataChildPaletteTarget(owner: PresentationTarget | undefined, child: {
	readonly nodeKind: string;
	readonly name: string;
	readonly tabularSectionName?: string;
}): PalettePresentationTarget | undefined {
	const collection = storedFieldCollection(child.nodeKind);
	if (!owner || !collection || (child.nodeKind === 'tabularAttribute' && !child.tabularSectionName)) {
		return undefined;
	}
	return childTargets.getOrCompute(child, () => withMetadataSource(owner, {
		...owner,
		propertyKey: storedFieldTypeKey(collection, child.name, child.tabularSectionName),
	}));
}

export function metadataPaletteDiagnostics(target: PalettePresentationTarget, version?: string): NonNullable<PropertyPaletteState['diagnostics']> {
	const fields = savedPropertyDiagnostics(target, version);
	if (!target.propertyKey) {
		return { target, version, fields };
	}
	const type = fields[target.propertyKey];
	return { target, version, fields: type ? { typeSingle: type, typeText: type } : {} };
}

export class MetadataPaletteAdapter implements Disposable {
	private readonly presentationChanges: Disposable;

	constructor(palette: PropertyPaletteViewProvider, owner: string) {
		this.presentationChanges = onMetadataPresentationChange((uris, projects) => {
			const snapshot = palette.diagnostics;
			if (!snapshot || palette.owner !== owner) {
				return;
			}
			const { target, version } = snapshot;
			if (affectsPropertyDiagnostics(target, uris, projects)) {
				palette.updateDiagnostics(target, metadataPaletteDiagnostics(target, version).fields);
			}
		});
	}

	dispose(): void {
		this.presentationChanges.dispose();
	}
}
