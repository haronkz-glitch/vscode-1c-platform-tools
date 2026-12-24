// @ts-check
'use strict';

const types = new Set([
	'FormDataStructure',
	'FormDataCollection',
	'FormDataStructureAndCollection',
	'FormDataTree',
	'SpreadsheetDocument',
]);

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev18',
	execution: 'worker',
	id: 'form-data-by-value-to-server',
	title: 'Передача данных формы по значению на сервер',
	description: 'Ищет тяжёлые аргументы при переходе из клиентского метода формы во внеконтекстный серверный.',
	area: 'forms',
	category: 'performance',
	sourceKinds: ['form'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	requires: ['analyzeForm', 'checkCancellation'],
	references: [
		{ title: 'Стандарт №636', url: 'https://its.1c.ru/db/v8std#content:636:hdoc' },
		{
			title: 'Проверка 1С EDT',
			url: 'https://github.com/1C-Company/v8-code-style/blob/master/bundles/com.e1c.v8codestyle.bsl/markdown/ru/form-data-by-value-to-server.md',
		},
	],
	documentation:
		'Проверяется сохранённый модуль формы. Один вызов даёт не более одного замечания, на первом аргументе с подтверждённым типом данных формы. Скалярные значения и вызовы с контекстом не отмечаются.',
	changes: '1.0.0: проверка по общей секции callArguments.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} ctx */
	async check(ctx) {
		ctx.checkCancellation();
		const result = await ctx.analyzeForm({
			select: [
				{
					section: 'callArguments',
					filter: {
						callerSides: ['client'],
						transfers: ['client-to-server-no-context'],
						typeNames: [...types],
					},
				},
			],
		});
		ctx.checkCancellation();
		const part = result.parts[0];
		if (part.section !== 'callArguments') {
			throw Error('Не получены аргументы вызовов.');
		}
		const groups = new Map();
		for (const fact of part.records) {
			ctx.checkCancellation();
			const group = groups.get(fact.callKey) ?? {};
			groups.set(fact.callKey, group);
			if (
				fact.callerSide === 'client' &&
				fact.transfer === 'client-to-server-no-context' &&
				fact.typesComplete &&
				fact.typeNames.length &&
				fact.typeNames.every((n) => types.has(n))
			) {
				if (!group.heavy || group.heavy.argumentIndex > fact.argumentIndex) {
					group.heavy = fact;
				}
			} else if (
				!fact.typesComplete ||
				fact.transfer === 'unknown' ||
				fact.callerSide === 'unknown' ||
				fact.typeNames.some((n) => types.has(n))
			) {
				group.reason = fact.reason ?? 'Тип аргумента или переход на сервер не подтверждён.';
			}
		}
		const issues = [],
			checkedPropertyKeys = [],
			unverifiedPropertyKeys = [];
		/** @type {import('../docs/code-style-authoring/code-style').UncheckedReason[]} */
		const unchecked = (part.coverage.unscopedReasons ?? []).map((reason) => ({
			code: 'form-source-partial',
			reason,
		}));
		/** @type {Map<string, string[]>} */
		const keysByReason = new Map();
		for (const [key, group] of groups) {
			ctx.checkCancellation();
			if (group.heavy) {
				const message =
					'Во внеконтекстный серверный вызов передаются данные формы целиком (тип ' +
					group.heavy.typeNames.join(', ') +
					'). Передайте только необходимые значения либо обработайте данные текущей формы в контекстном серверном методе.';
				issues.push({
					anchor: key,
					location: group.heavy.location,
					message,
					propertyFindings: [{ propertyKey: key, message }],
				});
			} else if (group.reason) {
				unverifiedPropertyKeys.push(key);
				const keys = keysByReason.get(group.reason) ?? [];
				keys.push(key);
				keysByReason.set(group.reason, keys);
				continue;
			}
			checkedPropertyKeys.push(key);
		}
		for (const [reason, propertyKeys] of keysByReason) {
			unchecked.push({ code: 'form-call-unknown', reason, propertyKeys });
		}
		return { issues, checkedPropertyKeys, unverifiedPropertyKeys, unchecked };
	},
};
