/** Объект заимствован из расширяемой конфигурации. */
export function isAdopted(objectBelonging: unknown): boolean {
	return typeof objectBelonging === 'string' && objectBelonging.toLowerCase() === 'adopted';
}
