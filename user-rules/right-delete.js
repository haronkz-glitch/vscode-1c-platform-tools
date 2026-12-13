// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'right-delete',
	version: '1.1.0',
	minPlatformToolsVersion: '0.9.40-rev9',
	requires: ['metadata.roleRights', 'checkCancellation'],
	title: 'Удаление',
	description: 'Выявляет право физического удаления данных, выданное ролью явно или по умолчанию.',
	references: [{
		title: 'Стандарт 1С №488 «Стандартные роли», п. 5 и 2.5',
		url: 'https://its.1c.ru/db/v8std#content:488:hdoc',
	}, {
		title: 'Стандарт 1С №689 «Настройка ролей и прав доступа», п. 1.4',
		url: 'https://its.1c.ru/db/v8std#content:689:hdoc',
	}],
	area: 'rights',
	category: 'security',
	defaultSeverity: 'error',
	defaultEnabled: true,
	sourceKinds: ['metadata'],
};
//#endregion

//#region Документация
const documentation = `Право «Удаление» позволяет физически удалять данные, в том числе программно.
В обычной работе помечайте объекты на удаление и удаляйте их централизованно.
Снимите право у прикладной роли, если оно ей не требуется. Ограничение доступа
к данным не отменяет замечание.

Чтобы исключить роли или объекты, задайте регулярные выражения JavaScript без разделителей.
Шаблон должен совпасть со всем коротким внутренним именем с учётом регистра.
По умолчанию исключены роли ПолныеПрава, АдминистраторСистемы, FullAccess и SystemAdministrator.
Если для удаления помеченных объектов нужна отдельная роль, добавьте её имя через |.
Пустые и пробельные шаблоны снимают все исключения соответствующего параметра.

При неполных данных правило отмечает только подтверждённые нарушения.
Если точные координаты неизвестны, переход открывает начало файла прав (0:0).
Правило не изменяет права автоматически.

При обновлении до 1С Platform Tools 0.9.40-rev9 или новее повторно загрузите скрипт с тем же ID.`;
//#endregion

//#region Изменения
const changes = 'Версия 1.1.0. Правило запрашивает нужные права и сообщает о непроверенных умолчаниях.';
//#endregion

//#region Настройки
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	excludeRoleNamePattern: {
		type: 'string', default: 'ПолныеПрава|АдминистраторСистемы|FullAccess|SystemAdministrator',
		title: 'Исключить роли',
		description: 'Регулярное выражение JavaScript для всего имени роли с учётом регистра.',
	},
	excludeObjectNamePattern: {
		type: 'string', default: '', title: 'Исключить объекты',
		description: 'Регулярное выражение JavaScript для всего имени объекта без вида с учётом регистра.',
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
	const { excludeRoleNamePattern, excludeObjectNamePattern } = context.settings.options;
	const rolePattern = exclusion(excludeRoleNamePattern, 'excludeRoleNamePattern');
	const objectPattern = exclusion(excludeObjectNamePattern, 'excludeObjectNamePattern');
	if (context.target.name && rolePattern?.test(context.target.name)) { return { status: 'skipped' }; }

	const rights = await context.metadata.roleRights({ names: ['Delete'] });
	context.checkCancellation();
	if (rights.status === 'skipped') {
		return { issues: [], unchecked: [{ code: 'role-rights-unavailable', reason: rights.reason }] };
	}
	if (!context.target.name && rolePattern?.test(rights.roleName)) { return { status: 'skipped' }; }

	const issues = [];
	const unverifiedPropertyKeys = [];
	for (const row of rights.effectiveRights('Delete')) {
		context.checkCancellation();
		if (objectPattern?.test(row.name)) { continue; }
		if (row.value === 'unknown') {
			if (!row.code || row.code !== rights.incomplete?.key) { unverifiedPropertyKeys.push(row.key); }
		} else if (row.value === true) {
			const origin = row.origin === 'explicit' ? 'явно' : 'по умолчанию';
			issues.push({
				anchor: row.key,
				location: row.location,
				message: `В роли „${rights.roleName}“ для объекта „${row.displayName}“ предоставлено право ` +
					`„Удаление“ (${origin}). Снимите право или включите роль в исключения при обоснованной необходимости.`,
			});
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
