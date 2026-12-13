const collections = ['attributes', 'dimensions', 'resources', 'addressingAttributes'] as const;
export type StoredFieldCollection = typeof collections[number];
export function isStoredFieldCollection(value: string): value is StoredFieldCollection {
	return collections.some(item => item === value);
}

export function storedFieldCollection(nodeKind: string): StoredFieldCollection | undefined {
	switch (nodeKind) {
		case 'attribute':
		case 'tabularAttribute': return 'attributes';
		case 'dimension': return 'dimensions';
		case 'resource': return 'resources';
		case 'addressingAttribute': return 'addressingAttributes';
		default: return undefined;
	}
}

function itemPath(collection: string, name: string): string {
	return `${collection}[${JSON.stringify(name.toLowerCase())}]`;
}

export function tabularSectionPath(name: string): string {
	return itemPath('tabularSections', name);
}

export function storedFieldPath(collection: StoredFieldCollection, name: string, tabularSectionName?: string): string {
	const fieldPath = itemPath(collection, name);
	return tabularSectionName === undefined ? fieldPath : `${tabularSectionPath(tabularSectionName)}.${fieldPath}`;
}

export function storedFieldTypeKey(collection: StoredFieldCollection, name: string, tabularSectionName?: string): string {
	return `${storedFieldPath(collection, name, tabularSectionName)}.type`;
}

export function memberPath(kind: string, name: string, section?: string): string {
	if (kind === 'table') { return tabularSectionPath(name); }
	const collection = section ? 'attributes' : storedFieldCollection(kind);
	return collection ? storedFieldPath(collection, name, section) : itemPath(kind, name);
}
