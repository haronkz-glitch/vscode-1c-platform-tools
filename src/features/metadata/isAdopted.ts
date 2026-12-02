/** Объект заимствован из расширяемой конфигурации. */
export function isAdopted(objectBelonging: unknown): boolean {
	return typeof objectBelonging === 'string' && objectBelonging.toLowerCase() === 'adopted';
}

/** md-sparrow возвращает принадлежность в свойствах конкретного вида или в scalars. */
export function hasAdoptedProperties(...holders: readonly unknown[]): boolean {
	return holders.some(holder => {
		if (holder === null || typeof holder !== 'object' || Array.isArray(holder)) { return false; }
		const properties = holder as Readonly<Record<string, unknown>>;
		return isAdopted(properties.objectBelonging ?? properties.ObjectBelonging);
	});
}
