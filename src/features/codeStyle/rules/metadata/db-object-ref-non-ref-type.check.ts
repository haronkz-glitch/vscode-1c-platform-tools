import { PLATFORM_TOOLS_VERSION } from '../../core/ruleCatalog/ruleVersions';
import type { RuleDefinition } from '../../contracts/rule';
import type { RuleIssue } from '../../contracts/diagnostics';
import { readStoredFields, supportsStoredFields, supportsStoredObjectType } from './stored-field-types';

export const dbObjectRefNonRefTypeRule: RuleDefinition = {
	apiVersion: 2,
	id: 'db-object-ref-non-ref-type',
	version: '1.2.0',
	minPlatformToolsVersion: PLATFORM_TOOLS_VERSION,
	requires: ['read', 'checkCancellation'],
	documentation: `Правило проверяет **хранимые поля** объектов и табличных частей, реквизиты адресации задач,
измерения и ресурсы регистров. Заимствованные объекты, табличные части и поля исключены.

Замечание возникает, когда поле допускает одновременно конкретную или обобщённую ссылку и нессылочный тип,
например строку или число. Если сочетание не обнаружено, но остались нераскрытые типы, например характеристики,
поле остаётся непроверенным. Правило не оценивает объём таблицы и использование поля в запросах.`,
	changes: 'Причина непроверенности объявленных типов доступна в сводке и MCP.',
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
			context.checkCancellation();
			const references: string[] = [];
			const nonReferences: string[] = [];
			for (const { name, kind } of types) {
				context.checkCancellation();
				if (kind === 'broadReference' || kind === 'reference') { references.push(name); }
				if (kind === 'nonReference') { nonReferences.push(name); }
			}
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
		return { issues, checkedPropertyKeys, unverifiedPropertyKeys, ...(unverifiedPropertyKeys.length && {
			unchecked: [{ code: 'metadata-declared-type', reason: 'Объявленный тип содержит нераскрытый состав.', propertyKeys: unverifiedPropertyKeys }],
		}) };
	},
};
