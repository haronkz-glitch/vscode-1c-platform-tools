import type { RuleDefinition, RuleIssue } from '../../core/types';
import { checkCancellation, readStoredFields, supportsStoredFields, supportsStoredObjectType } from './stored-field-types';

export const dbObjectRefNonRefTypeRule: RuleDefinition = {
	id: 'db-object-ref-non-ref-type',
	title: 'Смешение ссылочных и нессылочных типов реквизита',
	description: 'Выявляет смешение ссылочных и нессылочных типов хранимых реквизитов, которое может замедлять запросы. ' +
		'Пункт 1.1 стандарта 728 относится к реквизитам, используемым в соединениях, отборах и сортировке. ' +
		'Пункт 1.3 допускает исключение для таблиц с заведомо небольшим объёмом данных. Проверка выявляет потенциальное ' +
		'несоответствие по составу типов. Для оценки применимости стандарта нужно учесть запросы и объём данных.',
	references: [{
		title: '№ 728 — Ограничения на использование реквизитов составного типа',
		url: 'https://its.1c.ru/db/content/v8std/src/200/300/i8100728.htm',
		points: ['1.1', '1.3 (исключение)'],
	}],
	area: 'metadata',
	category: 'performance',
	sourceKinds: ['metadata'],
	prefetch: ['target'],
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
