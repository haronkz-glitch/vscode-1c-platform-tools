import type { RuleDefinition, RuleIssue } from '../../core/types';
import { checkCancellation, readStoredFields, supportsStoredFields, supportsStoredObjectType } from './stored-field-types';

export const dbObjectAnyRefTypeRule: RuleDefinition = {
	id: 'db-object-anyref-type',
	title: 'Обобщённый ссылочный тип реквизита',
	description: 'Выявляет обобщённые ссылочные типы хранимых реквизитов, которые могут приводить к лишним соединениям в запросах.',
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
			const broad = types.filter(({ kind }) => kind === 'broadReference').map(({ name }) => name);
			if (broad.length > 0) {
				const message = `${label}: обобщённые ссылочные типы (${broad.join(', ')}). ` +
					'Рекомендуется указать конкретные допустимые ссылочные типы.';
				issues.push({ message, anchor: propertyKey,
					location: { uri: context.target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
					propertyFindings: [{ propertyKey, message }],
				});
			}
			(opaque && broad.length === 0 ? unverifiedPropertyKeys : checkedPropertyKeys).push(propertyKey);
		}
		return { issues, checkedPropertyKeys, unverifiedPropertyKeys };
	},
};
