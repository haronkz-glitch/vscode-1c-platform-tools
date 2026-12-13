// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'right-predefined-data-deletion',
	version: '1.1.0',
	minPlatformToolsVersion: '0.9.40-rev9',
	requires: ['metadata.roleRights', 'checkCancellation'],
	title: 'Удаление предопределённых данных',
	description: 'Выявляет права интерактивного удаления предопределённых данных и изменения их пометки удаления.',
	references: [{
		title: 'Стандарт 1С №488 «Стандартные роли», п. 5',
		url: 'https://its.1c.ru/db/v8std#content:488:hdoc',
	}, {
		title: 'Стандарт 1С №697 «Использование предопределённых элементов», п. 1.2',
		url: 'https://its.1c.ru/db/v8std#content:697:hdoc',
	}],
	area: 'rights',
	category: 'security',
	defaultSeverity: 'error',
	defaultEnabled: true,
	sourceKinds: ['metadata'],
};
//#endregion

//#region Документация
const documentation = `Правило проверяет четыре права на операции с предопределёнными данными
во всех ролях, даже если в объекте ещё нет предопределённых элементов.
Каждая галочка включает проверку одного права. Если снять все четыре, проверка пропускается.
Ограничение доступа к данным не отменяет замечание.

Исключения действуют на все включённые проверки. Введите регулярное выражение JavaScript
без разделителей и флагов. Оно должно совпасть со всем коротким внутренним именем с учётом регистра.
Для одной роли введите ПолныеПрава, для двух — ПолныеПрава|АдминистраторСистемы,
для всех ролей с общим префиксом — Администратор.*.
Для одного объекта введите Валюты, для нескольких — Валюты|Организации|Склады,
для всех объектов с общим префиксом — Служебный.*.
Разделяйте варианты вертикальной чертой | без экранирования. Запятые, точки с запятой
и слэши не разделяют имена. Пробелы внутри шаблона значимы.
Пустые и пробельные шаблоны снимают исключения.

При неполных данных правило отмечает только подтверждённые нарушения.
Если точные координаты неизвестны, переход открывает начало файла прав (0:0).
Правило не изменяет права автоматически.

При обновлении до 1С Platform Tools 0.9.40-rev9 или новее повторно загрузите скрипт с тем же ID.`;
//#endregion

//#region Изменения
const changes = 'Версия 1.1.0. Правило запрашивает нужные права и сообщает о непроверенных умолчаниях.';
//#endregion

//#region Настройки
const checks = /** @type {const} */ ([
	{
		key: 'checkInteractiveDelete', right: 'InteractiveDeletePredefinedData',
		name: 'Интерактивное удаление предопределённых данных',
		title: 'Проверять интерактивное удаление предопределённых данных',
	},
	{
		key: 'checkInteractiveDeleteMarked', right: 'InteractiveDeleteMarkedPredefinedData',
		name: 'Интерактивное удаление помеченных предопределённых данных',
		title: 'Проверять интерактивное удаление помеченных предопределённых данных',
	},
	{
		key: 'checkInteractiveSetDeletionMark', right: 'InteractiveSetDeletionMarkPredefinedData',
		name: 'Интерактивная пометка удаления предопределённых данных',
		title: 'Проверять интерактивную пометку удаления предопределённых данных',
	},
	{
		key: 'checkInteractiveClearDeletionMark', right: 'InteractiveClearDeletionMarkPredefinedData',
		name: 'Интерактивное снятие пометки удаления предопределённых данных',
		title: 'Проверять интерактивное снятие пометки удаления предопределённых данных',
	},
]);

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	[checks[0].key]: { type: 'boolean', default: true, title: checks[0].title },
	[checks[1].key]: { type: 'boolean', default: true, title: checks[1].title },
	[checks[2].key]: { type: 'boolean', default: true, title: checks[2].title },
	[checks[3].key]: { type: 'boolean', default: true, title: checks[3].title },
	excludeRoleNamePattern: {
		type: 'string', default: '', title: 'Исключить роли',
		description: 'Регулярное выражение JavaScript для всего имени с учётом регистра. ' +
			'Примеры ввода без слэшей: ПолныеПрава, ПолныеПрава|АдминистраторСистемы или Администратор.*',
	},
	excludeObjectNamePattern: {
		type: 'string', default: '', title: 'Исключить объекты',
		description: 'Регулярное выражение JavaScript для всего имени без вида с учётом регистра. ' +
			'Примеры ввода без слэшей: Валюты, Валюты|Организации|Склады или Служебный.*',
	},
};

/**
 * @param {string} pattern
 * @param {keyof typeof options} key
 */
function exclusion(pattern, key) {
	if (!pattern.trim()) { return undefined; }
	try {
		// Обёртка сама может уравновесить скобки ошибочного шаблона A)|(?:B.
		const source = new RegExp(pattern).source;
		return new RegExp(`^(?:${source})$`);
	} catch (error) {
		throw new Error(`Некорректное регулярное выражение в параметре ${key}. ${error}`);
	}
}
//#endregion

//#region Проверка
/** @param {string | undefined} type */
function isRole(type) {
	return type === 'Role';
}

/** @param {import('../docs/code-style-authoring/code-style').TargetDescriptor} target */
function supportsTarget(target) {
	return target.sourceKind === 'metadata' && !target.isSourceRoot && isRole(target.objectType);
}

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	context.checkCancellation();
	const enabled = checks.filter(({ key }) => context.settings.options[key]);
	if (!enabled.length) { return { status: 'skipped' }; }
	const { excludeRoleNamePattern, excludeObjectNamePattern } = context.settings.options;
	const rolePattern = exclusion(excludeRoleNamePattern, 'excludeRoleNamePattern');
	const objectPattern = exclusion(excludeObjectNamePattern, 'excludeObjectNamePattern');
	if (context.target.name && rolePattern?.test(context.target.name)) { return { status: 'skipped' }; }

	const rights = await context.metadata.roleRights({ names: enabled.map(({ right }) => right) });
	context.checkCancellation();
	if (rights.status === 'skipped') {
		return { issues: [], unchecked: [{ code: 'role-rights-unavailable', reason: rights.reason }] };
	}
	if (!context.target.name && rolePattern?.test(rights.roleName)) { return { status: 'skipped' }; }

	const issues = [];
	const unverifiedPropertyKeys = [];
	for (const { right, name } of enabled) {
		context.checkCancellation();
		for (const row of rights.effectiveRights(right)) {
			context.checkCancellation();
			if (objectPattern?.test(row.name)) { continue; }
			if (row.value === 'unknown') {
				if (!row.code || row.code !== rights.incomplete?.key) { unverifiedPropertyKeys.push(row.key); }
			} else if (row.value === true) {
				const origin = row.origin === 'explicit' ? 'явно' : 'по умолчанию';
				issues.push({
					anchor: row.key,
					location: row.location,
					message: `В роли „${rights.roleName}“ для объекта „${row.displayName}“ установлено право ` +
						`„${name}“ (${origin}). Снимите указанное право.`,
				});
			}
		}
	}
	return { issues, unverifiedPropertyKeys, unchecked: [
		...(rights.incomplete ? [{ code: rights.incomplete.key, reason: rights.incomplete.reason }] : []),
		...(unverifiedPropertyKeys.length ? [{ code: 'role-right-unknown', reason: 'Не подтверждено действующее право.',
			propertyKeys: unverifiedPropertyKeys }] : []),
	] };
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, supportsMetadataObjectType: isRole, supportsTarget, check }
);
//#endregion
