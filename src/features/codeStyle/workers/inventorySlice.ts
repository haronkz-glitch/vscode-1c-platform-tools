import type { InventoryChange, InventorySlice } from '../contracts/inputs';
import type { Slice, SliceLookup } from './dataProtocol';

/** Pack selected, proven projections only. Map presence distinguishes a known empty lookup from an unknown one. */
export function packInventorySlice(slice: InventorySlice, kinds: readonly string[], lookup?: SliceLookup): Slice {
	const result: Slice = { version: slice.version, complete: slice.complete, lists: new Map(), names: new Map(), keys: new Map() };
	for (const kind of new Set(kinds)) { result.lists.set(kind, slice.list(kind)); }
	if (lookup) {
		const { name, key } = lookup;
		if (slice.coversLookup?.(name) !== false) { result.names.set(name, slice.lookup(name)); }
		if (slice.coversLookup?.(undefined, key) !== false) { result.keys.set(key, slice.lookup(undefined, key)); }
	}
	return result;
}

export function unpackInventorySlice(dto: Slice): InventorySlice {
	return { version: dto.version, complete: dto.complete, list: kind => dto.lists.get(kind),
		coversLookup: (name, key) => name ? dto.names.has(name) : key ? dto.keys.has(key) : true,
		lookup: (name, key) => (name ? dto.names.get(name) : key ? dto.keys.get(key) : undefined) ?? [] };
}

export type DescriptorDto = Omit<InventoryChange, 'current'> & { readonly current?: Slice };

/** No domain facade or arbitrary properties cross the port, including on the conservative path. */
export function descriptorFields({ projectKey, root, kind, name, key, contentOnly, uncertain }: InventoryChange) {
	return { projectKey, root, kind, name, key, contentOnly, uncertain };
}

export function packDescriptor(change: InventoryChange): DescriptorDto {
	const fields = descriptorFields(change);
	return change.current ? { ...fields, current: packInventorySlice(change.current, [change.kind], fields) } : fields;
}

export function unpackDescriptor({ current, ...fields }: DescriptorDto): InventoryChange {
	return current ? { ...fields, current: unpackInventorySlice(current) } : fields;
}
