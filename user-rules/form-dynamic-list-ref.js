// @ts-check
'use strict';
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	checkPresence: { type: 'boolean', title: 'Поле Ссылка выведено в таблицу', default: true },
	checkUserVisibility: { type: 'boolean', title: 'Отключена пользовательская видимость ссылки', default: true },
	checkUseAlways: { type: 'boolean', title: 'Использовать всегда для ссылки (БСП)', default: true },
};
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */
module.exports = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev18',
	execution: 'worker',
	id: 'form-dynamic-list-ref',
	title: 'Настройка поля „Ссылка“ динамического списка',
	description:
		'Три независимые проверки: колонка ссылки, её общая пользовательская видимость и использование поля данных для команд БСП.',
	area: 'forms',
	category: 'style',
	sourceKinds: ['form'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	requires: ['analyzeForm', 'checkCancellation'],
	options,
	references: [
		{ title: 'Стандарт №702, п. 2.2', url: 'https://its.1c.ru/db/v8std#content:702:hdoc:2.2' },
		...[
			'form-list-field-ref-not-added',
			'form-list-ref-user-visibility-enabled',
			'form-list-ref-use-always-flag-disabled',
		].map((id) => ({
			title: id,
			url:
				'https://github.com/1C-Company/v8-code-style/blob/master/bundles/com.e1c.v8codestyle.form/markdown/ru/' +
				id +
				'.md',
		})),
	],
	documentation:
		'Проверки относятся к сохранённой форме динамического списка. Поле данных проверяется и без визуальной таблицы. Проверка пользовательской видимости относится к общему значению, а не к правам конкретной роли. Наличие/работа печати не анализируются.',
	changes: '1.0.0: независимые настройки проверок по секции dynamicListFields.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} ctx */
	async check(ctx) {
		const {
			checkPresence: presence,
			checkUserVisibility: visibility,
			checkUseAlways: always,
		} = ctx.settings.options;
		if (!presence && !visibility && !always) {
			return [];
		}
		ctx.checkCancellation();
		/** @type {('mainTableReference'|'columns'|'columnProperties'|'dataProperties')[]} */
		const fields = [];
		if (presence || always) {
			fields.push('mainTableReference');
		}
		if (presence || visibility) {
			fields.push('columns');
		}
		if (visibility) {
			fields.push('columnProperties');
		}
		if (always) {
			fields.push('dataProperties');
		}
		const result = await ctx.analyzeForm({
			select: [
				{
					section: 'dynamicListFields',
					fields,
					filter: {
						fieldNames: ['Ref', 'Ссылка'],
						...(visibility && { columnPropertyNames: ['UserVisible'] }),
						...(always && { dataPropertyNames: ['UseAlways'] }),
					},
				},
			],
		});
		ctx.checkCancellation();
		const part = result.parts[0];
		if (part.section !== 'dynamicListFields') {
			throw Error('Не получены поля списков.');
		}
		const location = {
			uri: result.uri,
			range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
		};
		/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */
		const issues = [];
		/** @type {string[]} */ const checkedPropertyKeys = [];
		/** @type {string[]} */ const unverifiedPropertyKeys = [];
		/** @type {import('../docs/code-style-authoring/code-style').UncheckedReason[]} */
		const unchecked = (part.coverage.unscopedReasons ?? []).map((reason) => ({
			code: 'form-source-partial',
			reason,
		}));
		/** @param {string} key @param {boolean|undefined} violation @param {string} message */
		function outcome(key, violation, message) {
			if (violation === undefined) {
				unverifiedPropertyKeys.push(key);
				unchecked.push({
					code: 'form-list-unknown',
					reason: 'Свойство списка не подтверждено.',
					propertyKeys: [key],
				});
			} else {
				checkedPropertyKeys.push(key);
				if (violation) {
					issues.push({
						anchor: key,
						location,
						message,
						propertyFindings: [{ propertyKey: key, message }],
					});
				}
			}
		}
		const done = new Set();
		for (const item of part.coverage.unresolvedItems ?? []) {
			if (presence && item.kind === 'table') {
				outcome(item.key + ':missingRef', undefined, 'Не подтверждена таблица списка.');
			}
			if (visibility && item.kind === 'column') {
				const anchor = item.key + ':userVisibility';
				done.add(anchor);
				outcome(anchor, undefined, 'Не подтверждена таблица колонки.');
			}
		}
		for (const row of part.records) {
			ctx.checkCancellation();
			const reference = row.mainTableReference,
				fs = row.fields;
			if (presence && row.tableKey) {
				const has = fs.some((f) => f.columnsState === 'present');
				outcome(
					row.tableKey + ':missingRef',
					has || reference === 'absent'
						? false
						: reference === 'present' && fs.length === 2 && fs.every((f) => f.columnsState === 'missing')
							? true
							: undefined,
					'В таблице „' +
						row.tableName +
						'“ не выведено поле Ссылка. Добавьте его для настройки списка пользователем (стандарт 702).',
				);
			}
			if (visibility) {
				for (const f of fs) {
					for (const key of f.unresolvedColumnKeys ?? []) {
						const anchor = key + ':userVisibility';
						if (!done.has(anchor)) {
							done.add(anchor);
							outcome(anchor, undefined, 'Не подтверждён путь колонки.');
						}
					}
					for (const col of f.columns ?? []) {
						const v = col.propertyFacts?.find((p) => p.name === 'UserVisible'),
							obj = v?.state === 'present' ? v.value : undefined;
						const common = obj && typeof obj === 'object' && 'common' in obj ? obj.common : undefined;
						outcome(
							col.key + ':userVisibility',
							typeof common === 'boolean' ? common : undefined,
							'У поля Ссылка в таблице „' +
								row.tableName +
								'“ включено общее значение „Пользовательская видимость“. Отключите его, чтобы колонка не отображалась по умолчанию.',
						);
					}
				}
			}
			if (always && !done.has(row.attributeKey)) {
				done.add(row.attributeKey);
				const used = fs
					.map((f) => f.dataProperties?.find((p) => p.name === 'UseAlways'))
					.map((p) => (p?.state === 'present' ? p.value : undefined));
				outcome(
					row.attributeKey + ':useAlwaysRef',
					reference === 'absent' || used.includes(true)
						? false
						: reference === 'present' && used.length === 2 && used.every((v) => v === false)
							? true
							: undefined,
					'Для команд печати БСП установите „Использовать всегда“ у поля Ссылка списка „' +
						row.attributeName +
						'“ (стандарт 702).',
				);
			}
		}
		return { issues, checkedPropertyKeys, unverifiedPropertyKeys, unchecked };
	},
};
