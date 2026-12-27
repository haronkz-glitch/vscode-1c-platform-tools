// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	id: 'right-related-role-consistency',
	version: '1.2.0',
	minPlatformToolsVersion: '0.9.40-rev23',
	requires: ['metadata.list', 'metadata.roleRights', 'checkCancellation'],
	title: 'Согласованность прав связанных ролей',
	description: 'Проверяет, что старшая роль включает все права ближайшей младшей роли на объекты верхнего уровня.',
	references: [{
		title: 'Стандарт 1С №689 «Настройка ролей и прав доступа», п. 3.1',
		url: 'https://its.1c.ru/db/content/v8std/src/700/i8100689.htm',
	}],
	area: 'rights',
	category: 'security',
	defaultSeverity: 'error',
	defaultEnabled: true,
	sourceKinds: ['metadata'],
};
//#endregion

//#region Документация
const documentation = `Правило сравнивает роли одного источника с одинаковой частью имени после префикса.
Учитывается регистр букв. Русские префиксы Чтение, Изменение, ДобавлениеИзменение
и английские Read, Edit, AddEdit образуют две независимые группы.

Например, права ЧтениеТоваров должны входить в ИзменениеТоваров, а права ИзменениеТоваров —
в ДобавлениеИзменениеТоваров. Если роль ИзменениеТоваров отсутствует, сравниваются крайние роли.
Создавать недостающие роли не требуется. При неполном списке сравниваются только соседние уровни.

Учитываются явные права и права по умолчанию, в том числе с ограничением доступа к данным.
Правило не сравнивает условия ограничений и права отдельных полей. Замечание указывает
на файл прав старшей роли. Проверьте назначение обеих ролей перед изменением прав.

Требуется 1С Platform Tools 0.9.40-rev23 или новее. Для перехода с API 2 повторно загрузите скрипт с тем же ID.`;
//#endregion

//#region Изменения
const changes = '1.2.0 — переход на API 3.';
//#endregion

//#region Сопоставление ролей
const prefixes = [
	['Чтение', 'Изменение', 'ДобавлениеИзменение'],
	['Read', 'Edit', 'AddEdit'],
];

/** @param {string | undefined} type */
function isRole(type) {
	return type === 'Role';
}

/** @param {string} name */
function youngerNames(name) {
	for (const group of prefixes) {
		const level = group.findIndex(prefix => name.startsWith(prefix) && name.length > prefix.length);
		if (level > 0) {
			const suffix = name.slice(group[level].length);
			return group.slice(0, level).reverse().map(prefix => prefix + suffix);
		}
	}
}

/** @param {import('../docs/code-style-authoring/code-style').TargetDescriptor} target */
function supportsTarget(target) {
	return target.sourceKind === 'metadata' && !target.isSourceRoot && isRole(target.objectType)
		&& !!youngerNames(target.name ?? '');
}
//#endregion

//#region Проверка
/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	context.checkCancellation();
	const names = youngerNames(context.target.name ?? '');
	if (!names) { return { status: 'skipped' }; }
	const roles = await context.metadata.list('Role');
	context.checkCancellation();
	if (roles.status === 'skipped') {
		return { issues: [], unchecked: [{ code: 'role-inventory-unavailable', reason: roles.reason }] };
	}

	let younger;
	for (const name of names) {
		for (const role of roles.objects) {
			context.checkCancellation();
			if (role.sourceKey !== context.target.sourceKey || role.name !== name) { continue; }
			if (younger) { return { issues: [], unchecked: [{ code: 'related-role-ambiguous', reason: 'Не подтверждена однозначная связанная роль.' }] }; }
			younger = role;
		}
		if (younger) { break; }
		if (!roles.complete) {
			return { issues: [], unchecked: [{ code: roles.incomplete.key, reason: roles.incomplete.reason }] };
		}
	}
	if (!younger) { return { issues: [], unverifiedPropertyKeys: [] }; }

	const senior = await context.metadata.roleRights();
	context.checkCancellation();
	if (senior.status === 'skipped') {
		return { issues: [], unchecked: [{ code: 'role-rights-unavailable', reason: senior.reason }] };
	}
	const junior = await context.metadata.roleRights(younger);
	context.checkCancellation();
	if (junior.status === 'skipped') {
		return { issues: [], unchecked: [{ code: 'role-rights-unavailable', reason: junior.reason }] };
	}

	const issues = [];
	const unverified = new Set();
	const causes = [roles.complete ? undefined : roles.incomplete, junior.incomplete, senior.incomplete];
	/** @type {Set<string>} */
	const kinds = new Set();
	for (const object of junior.objects) {
		context.checkCancellation();
		kinds.add(object.kind);
	}
	/** @type {Set<string>} */
	const rights = new Set();
	for (const kind of kinds) {
		context.checkCancellation();
		const catalog = junior.rightsByKind[kind];
		if (!catalog || !senior.rightsByKind[kind]) { unverified.add('role-rights-catalog'); }
		for (const right of catalog ?? []) {
			context.checkCancellation();
			rights.add(right);
		}
	}

	for (const right of rights) {
		context.checkCancellation();
		/** @type {Map<string, import('../docs/code-style-authoring/code-style').EffectiveRoleRight> | undefined} */
		let byKey;
		for (const row of junior.effectiveRights(right, { includeDenied: false })) {
			context.checkCancellation();
			if (row.value === false) { continue; }
			let other;
			if (typeof senior.effectiveRight === 'function') {
				other = senior.effectiveRight(row.fullName, right);
			} else {
				if (!byKey) {
					byKey = new Map();
					for (const entry of senior.effectiveRights(right)) {
						context.checkCancellation();
						byKey.set(entry.key, entry);
					}
				}
				other = byKey.get(row.key);
			}
			if (other?.value === true) { continue; }
			if (row.value === 'unknown' || other?.value !== false) {
				if (!(row.value === 'unknown' && row.code && row.code === junior.incomplete?.key) &&
					!(other?.value === 'unknown' && other.code && other.code === senior.incomplete?.key)) { unverified.add(row.key); }
				continue;
			}
			issues.push({
				anchor: other.key,
				location: other.location,
				message: `Роль „${senior.roleName}“ не содержит право „${right}“ объекта „${other.displayName}“, ` +
					`предоставленное связанной роли „${junior.roleName}“. Проверьте согласованность прав связанных ролей.`,
			});
		}
	}
	return { issues, unverifiedPropertyKeys: [...unverified], unchecked: [
		...causes.flatMap(cause => cause ? [{ code: cause.key, reason: cause.reason }] : []),
		...(unverified.size ? [{ code: 'related-role-right-unknown', reason: 'Не подтверждено право в связанной роли.',
			propertyKeys: [...unverified] }] : []),
	] };
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, supportsMetadataObjectType: isRole, supportsTarget, check }
);
//#endregion
