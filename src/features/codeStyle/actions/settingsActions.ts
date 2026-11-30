import { RULE_AREAS, RULE_CATEGORIES, SEVERITIES, type CheckMode } from '../core/types';
import { isJsonObject } from './json';
import {
	readSettings, setCheckMode, setRules, setSources, SOURCE_GROUPS,
	type RuleCondition, type SettingsSection, type SourceCondition,
} from './settingsOperations';
import type { ActionDefinition, JsonObject, JsonValue } from './types';

const sections = ['all', 'checkMode', 'sources', 'rules', 'groups'] as const satisfies readonly SettingsSection[];
const checkModes = ['all', 'changes'] as const satisfies readonly CheckMode[];
const sourceSelectors = ['sourceKeys', 'group'] as const;
const ruleSelectors = ['ruleIds', 'area', 'category', 'severity', 'all'] as const;

function objectFields(input: JsonValue, name: string, keys: readonly string[]): JsonObject {
	if (!isJsonObject(input)) { throw new Error(`${name}: ожидается JSON-объект.`); }
	for (const key of Object.keys(input)) {
		if (!keys.includes(key)) { throw new Error(`${name}: неизвестное поле ${key}.`); }
	}
	return input;
}

function request(input: JsonValue, action: string, field: string): JsonObject {
	const params = objectFields(input, 'params', ['action', field]);
	if (params.action !== action) { throw new Error(`params.action: ожидается ${action}.`); }
	return params;
}

function enumeration(value: JsonValue | undefined, field: string, values: readonly string[]): void {
	if (typeof value !== 'string' || !values.includes(value)) {
		throw new Error(`${field}: допустимые значения ${values.join(', ')}.`);
	}
}

function validateChanges(
	input: JsonValue, action: string, selectors: readonly string[], validate: (selector: string, value: JsonValue, field: string) => void,
): JsonObject {
	const params = request(input, action, 'changes');
	const { changes } = params;
	if (!Array.isArray(changes) || changes.length === 0) { throw new Error('changes: ожидается непустой массив условий.'); }
	for (const [index, change] of changes.entries()) {
		const name = `changes[${index}]`;
		const condition = objectFields(change, name, ['enabled', ...selectors]);
		if (typeof condition.enabled !== 'boolean') { throw new Error(`${name}.enabled: ожидается boolean.`); }
		const selected = selectors.filter(key => Object.hasOwn(condition, key));
		if (selected.length !== 1) { throw new Error(`${name}: укажите ровно один селектор из ${selectors.join(', ')}.`); }
		const [selector] = selected;
		validate(selector, condition[selector], `${name}.${selector}`);
	}
	return params;
}

function validateIds(input: JsonValue, field: string): void {
	if (!Array.isArray(input) || !input.length || input.some(id => typeof id !== 'string' || !id.trim())) {
		throw new Error(`${field}: ожидается непустой массив непустых строковых идентификаторов.`);
	}
}

function inputSchema(action: string, field: string, schema: JsonObject, optional = false): JsonObject {
	return {
		type: 'object',
		additionalProperties: false,
		properties: { action: { type: 'string', const: action, description: 'Идентификатор операции.' }, [field]: schema },
		required: optional ? ['action'] : ['action', field],
	};
}

function changesSchema(selectors: JsonObject): JsonObject {
	return {
		type: 'array',
		minItems: 1,
		description: 'Примените условия по порядку от общего к частному. Последнее подходящее условие определяет галочку. Сохраняются только итоговые изменения.',
		items: {
			type: 'object',
			additionalProperties: false,
			description: 'Укажите состояние галочки и ровно один селектор.',
			required: ['enabled'],
			properties: { enabled: { type: 'boolean', description: 'Включить (true) или выключить (false) галочки выбранных элементов.' }, ...selectors },
			oneOf: Object.keys(selectors).map(selector => ({ required: [selector] })),
		},
	};
}

function idSchema(description: string): JsonObject {
	return { type: 'array', description, minItems: 1, items: { type: 'string', minLength: 1, pattern: '\\S' } };
}

const classificationValues: Readonly<Record<string, readonly string[]>> = {
	area: RULE_AREAS, category: RULE_CATEGORIES, severity: SEVERITIES,
};

export const settingsActions: readonly ActionDefinition[] = [
	{
		id: 'getSettings',
		title: 'Получить настройки Code Style',
		description: 'Получить все настройки проекта либо один полный раздел: режим проверки, источники, правила или группы.',
		effect: 'read',
		inputSchema: inputSchema('getSettings', 'section', {
			type: 'string',
			enum: sections,
			default: 'all',
			description: 'all — все разделы, checkMode — режим проверки, sources — полный список источников, rules — полный список правил, groups — сводки групп правил и источников.',
		}, true),
		examples: [{ action: 'getSettings' }, ...sections.map(section => ({ action: 'getSettings', section }))],
		validate(input) {
			const params = request(input, 'getSettings', 'section');
			const section = Object.hasOwn(params, 'section') ? params.section : 'all';
			enumeration(section, 'section', sections);
			return { action: 'getSettings', section };
		},
		handle: (context, input) => readSettings(context, (input as { section: SettingsSection }).section),
	},
	{
		id: 'setCheckMode',
		title: 'Установить режим проверки',
		description: 'Установить режим проверки всего проекта или текущих изменений Git.',
		effect: 'settingsWrite',
		inputSchema: inputSchema('setCheckMode', 'checkMode', {
			type: 'string',
			enum: checkModes,
			description: 'Одно значение. all — весь проект с учётом галочек, changes — текущие изменения Git.',
		}),
		examples: [{ action: 'setCheckMode', checkMode: 'changes' }, { action: 'setCheckMode', checkMode: 'all' }],
		validate(input) {
			const params = request(input, 'setCheckMode', 'checkMode');
			enumeration(params.checkMode, 'checkMode', checkModes);
			return params;
		},
		handle: (context, input) => setCheckMode(context, (input as { checkMode: CheckMode }).checkMode),
	},
	{
		id: 'setSources',
		title: 'Изменить область проверки',
		description: 'Изменить галочки отдельных источников и групп одним упорядоченным массивом условий.',
		effect: 'settingsWrite',
		inputSchema: inputSchema('setSources', 'changes', changesSchema({
			sourceKeys: idSchema('Подставьте вместо <sourceKey из getSettings> технический идентификатор из getSettings с section=sources. Для исключения расширения возьмите sourceKey этого расширения.'),
			group: {
				type: 'string',
				enum: SOURCE_GROUPS,
				description: 'all — вся область, primary — основная конфигурация, extensions — расширения, processors — внешние обработки, reports — внешние отчёты, otherConfigurations — другие конфигурации без основной.',
			},
		})),
		examples: [
			{ action: 'setSources', changes: [{ group: 'extensions', enabled: false }] },
			{ action: 'setSources', changes: [{ sourceKeys: ['<sourceKey из getSettings>'], enabled: true }] },
			{ action: 'setSources', changes: [
				{ group: 'all', enabled: false },
				{ group: 'extensions', enabled: true },
				{ sourceKeys: ['<sourceKey из getSettings>'], enabled: false },
			] },
		],
		validate: input => validateChanges(input, 'setSources', sourceSelectors, (selector, value, field) => {
			if (selector === 'sourceKeys') { validateIds(value, field); }
			else { enumeration(value, field, SOURCE_GROUPS); }
		}),
		handle: (context, input) => setSources(context, (input as { changes: SourceCondition[] }).changes),
	},
	{
		id: 'setRules',
		title: 'Изменить галочки правил',
		description: 'Изменить галочки отдельных правил и групп по области, категории или важности одним упорядоченным массивом условий.',
		effect: 'settingsWrite',
		inputSchema: inputSchema('setRules', 'changes', changesSchema({
			ruleIds: idSchema('Технические ruleId из getSettings с section=rules.'),
			area: { type: 'string', enum: RULE_AREAS, description: 'Область правила. bsl — код BSL, metadata — метаданные, forms — формы, queries — запросы, rights — роли и права.' },
			category: { type: 'string', enum: RULE_CATEGORIES, description: 'Категория правила. style — стиль, metadata — метаданные, performance — производительность, security — безопасность, reliability — надёжность, compatibility — совместимость.' },
			severity: { type: 'string', enum: SEVERITIES, description: 'Важность правила. error — ошибка, warning — предупреждение, information — информация, hint — подсказка.' },
			all: { type: 'boolean', const: true, description: 'Выбрать все правила с доступными настройками.' },
		})),
		examples: [
			{ action: 'setRules', changes: [{ ruleIds: ['common-module-type'], enabled: false }] },
			{ action: 'setRules', changes: [{ area: 'queries', enabled: true }] },
			{ action: 'setRules', changes: [{ category: 'performance', enabled: false }, { severity: 'warning', enabled: true }] },
			{ action: 'setRules', changes: [{ all: true, enabled: false }, { area: 'metadata', enabled: true },
				{ ruleIds: ['common-module-type'], enabled: false }] },
		],
		validate: input => validateChanges(input, 'setRules', ruleSelectors, (selector, value, field) => {
			if (selector === 'ruleIds') { validateIds(value, field); }
			else if (selector === 'all') {
				if (value !== true) { throw new Error(`${field}: допустимо только true.`); }
			} else { enumeration(value, field, classificationValues[selector]); }
		}),
		handle: (context, input) => setRules(context, (input as { changes: RuleCondition[] }).changes),
	},
];
