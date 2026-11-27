import type { RuleDefinition, RuleIssue } from '../../core/types';
import { checkCancellation, readStoredFields, supportsStoredFields, supportsStoredObjectType } from './stored-field-types';

export const dbObjectRefNonRefTypeRule: RuleDefinition = {
	id: 'db-object-ref-non-ref-type',
	title: 'Смешение ссылочных и нессылочных типов реквизита',
	description: 'Выявляет смешение ссылочных и нессылочных типов хранимых реквизитов, которое может усложнять хранение и выполнение запросов.',
	area: 'metadata',
	category: 'performance',
	sourceKinds: ['metadata'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	supportsTarget: supportsStoredFields,
	supportsMetadataObjectType: supportsStoredObjectType,
	async check(context) {
		const fields = await readStoredFields(context);
		if (!fields) { return { status: 'skipped' }; }
		const issues: RuleIssue[] = [];
		const checkedPropertyKeys: string[] = [];
		const unverifiedPropertyKeys: string[] = [];
		for (const { propertyKey, label, types, opaque } of fields) {
			checkCancellation(context);
			const references = types.filter(({ kind }) => kind === 'broadReference' || kind === 'reference').map(({ name }) => name);
			const nonReferences = types.filter(({ kind }) => kind === 'nonReference').map(({ name }) => name);
			const violation = references.length > 0 && nonReferences.length > 0;
			if (violation) {
				const message = `${label}: составной тип смешивает ссылочные (${references.join(', ')}) и ` +
					`нессылочные (${nonReferences.join(', ')}) типы. Рекомендуется разделить хранение или использовать однородный состав типов.`;
				issues.push({ message, anchor: propertyKey,
					location: { uri: context.target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
					propertyFindings: [{ propertyKey, message }],
				});
			}
			(opaque && !violation ? unverifiedPropertyKeys : checkedPropertyKeys).push(propertyKey);
		}
		return { issues, checkedPropertyKeys, unverifiedPropertyKeys };
	},
};
