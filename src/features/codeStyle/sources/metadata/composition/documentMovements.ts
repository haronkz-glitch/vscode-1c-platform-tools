import { compareText } from '../../../core/stableIdentity';
import type { MetadataGroup } from './metadataComposition';

// Выгрузка подтверждает имя движения независимо от наличия описания регистра.
export function documentMovements(group: MetadataGroup) {
	const names = new Map<string, string>();
	let complete = true, available = false;
	const [base, ...extensions] = group.layers;
	extensions.sort((a, b) => compareText(a.item.object.targetKey, b.item.object.targetKey));
	for (const { properties } of [base, ...extensions]) {
		const records = properties.document?.registerRecords;
		if (!Array.isArray(records)) { complete = false; continue; }
		available = true;
		for (const name of records) {
			if (typeof name !== 'string' || !name.trim()) { complete = false; continue; }
			const key = name.toLowerCase();
			if (!names.has(key)) { names.set(key, name); }
		}
	}
	return { names: [...names.values()].sort(compareText), complete, available };
}
