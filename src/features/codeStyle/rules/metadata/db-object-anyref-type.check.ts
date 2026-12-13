import { PLATFORM_TOOLS_VERSION } from '../../core/ruleCatalog/ruleVersions';
import type { RuleDefinition } from '../../contracts/rule';
import type { RuleIssue } from '../../contracts/diagnostics';
import { readStoredFields, supportsStoredFields, supportsStoredObjectType } from './stored-field-types';

export const dbObjectAnyRefTypeRule: RuleDefinition = {
	apiVersion: 2,
	id: 'db-object-anyref-type',
	version: '1.2.0',
	minPlatformToolsVersion: PLATFORM_TOOLS_VERSION,
	requires: ['read', 'checkCancellation'],
	documentation: `Правило проверяет **хранимые поля** объектов и табличных частей, реквизиты адресации задач,
измерения и ресурсы регистров. Заимствованные объекты, табличные части и поля исключены.

Одно замечание на поле перечисляет обобщённые ссылки, например \`AnyRef\` или \`CatalogRef\` без имени справочника.
Правило не раскрывает определяемые типы и характеристики. Если есть нераскрытые типы и обобщённая ссылка
не найдена, поле остаётся непроверенным. Исключения для универсальных механизмов оценивает разработчик.`,
	changes: 'Причина непроверенности объявленных типов доступна в сводке и MCP.',
	title: 'Обобщённый ссылочный тип реквизита',
	description: 'Выявляет обобщённые ссылочные типы хранимых реквизитов. Они расширяют набор возможных таблиц, ' +
		'из-за чего в запросах могут возникать лишние соединения и снижаться производительность. ' +
		'Стандарт 728 допускает такие типы для универсальных механизмов, работающих с произвольными ссылками, ' +
		'в том числе для отдельных ведущих измерений регистров. Применимость исключений зависит от назначения реквизита.',
	references: [{
		title: '№ 728 — Ограничения на использование реквизитов составного типа',
		url: 'https://its.1c.ru/db/content/v8std/src/200/300/i8100728.htm',
		points: ['2.1', '2.2 (оговорки)'],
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
			const broad: string[] = [];
			for (const { name, kind } of types) {
				context.checkCancellation();
				if (kind === 'broadReference') { broad.push(name); }
			}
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
		return { issues, checkedPropertyKeys, unverifiedPropertyKeys, ...(unverifiedPropertyKeys.length && {
			unchecked: [{ code: 'metadata-declared-type', reason: 'Объявленный тип содержит нераскрытый состав.', propertyKeys: unverifiedPropertyKeys }],
		}) };
	},
};
