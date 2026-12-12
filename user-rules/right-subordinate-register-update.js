// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'right-subordinate-register-update',
	version: '1.0.1',
	minPlatformToolsVersion: '0.9.40-rev7',
	requires: ['metadata.roleRights', 'metadata.relations', 'metadata.properties', 'checkCancellation'],
	title: 'Избыточные права изменения подчинённых регистров',
	description: 'Проверяет прямые права изменения регистров с привилегированным проведением и отменой проведения всех регистраторов.',
	references: [{
		title: 'Стандарт 1С №689 «Настройка ролей и прав доступа», п. 1.7 и 3.2',
		url: 'https://its.1c.ru/db/v8std#content:689:hdoc',
	}, {
		title: 'Стандарт 1С №485 «Использование привилегированного режима», п. 2.1 и 4',
		url: 'https://its.1c.ru/db/v8std#content:485:hdoc',
	}],
	area: 'rights',
	category: 'security',
	defaultSeverity: 'warning',
	defaultEnabled: true,
	sourceKinds: ['metadata'],
};
//#endregion

//#region Документация
const documentation = `Когда все документы-регистраторы проводят и отменяют проведение
в привилегированном режиме, пользователю обычно не нужны права «Изменение» и «Редактирование»
самого регистра. Проверки этих прав включаются независимо. Перед снятием права проверьте
другие способы записи, в том числе документы корректировки. Правило не анализирует код BSL.
При неполных сведениях о регистраторах или их свойствах право остаётся непроверенным.

Задавайте исключения регулярными выражениями JavaScript для всего короткого имени с учётом регистра.
Разделяйте варианты вертикальной чертой | без экранирования, запятых и слэшей. Пробелы значимы.
Примеры для ролей — ПолныеПрава|АдминистраторСистемы, для регистров — ТоварыНаСкладах|ПартииТоваров,
для документов — КорректировкаРегистров|ОперацияБух или Корректировка.*.
Совпадение хотя бы одного документа исключает весь связанный регистр.
Пустой или пробельный шаблон снимает исключение, в том числе для административных ролей.

При обновлении до 1С Platform Tools 0.9.40-rev7 или новее повторно загрузите скрипт с тем же ID.`;
//#endregion

//#region Изменения
const changes = 'Версия 1.0.1. Правило получает данные через context.metadata. Настройки сохранены.';
//#endregion

//#region Настройки
const syntax = 'Всё короткое имя с учётом регистра. Варианты разделяйте | без экранирования, запятых и слэшей. Пробелы значимы. ';
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	checkUpdate: { type: 'boolean', default: true, title: 'Проверять право «Изменение»' },
	checkEdit: { type: 'boolean', default: true, title: 'Проверять право «Редактирование»' },
	excludeRoleNamePattern: {
		type: 'string', default: 'ПолныеПрава|АдминистраторСистемы|FullAccess|SystemAdministrator',
		title: 'Исключить роли',
		description: syntax + 'Например, ПолныеПрава|АдминистраторСистемы',
	},
	excludeObjectNamePattern: {
		type: 'string', default: '', title: 'Исключить регистры',
		description: syntax + 'Например, ТоварыНаСкладах|ПартииТоваров',
	},
	excludeRecorderNamePattern: {
		type: 'string', default: '', title: 'Исключить регистр по имени любого документа-регистратора',
		description: syntax + 'Например, КорректировкаРегистров|ОперацияБух или Корректировка.*',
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

const registers = new Set(['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister']);

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @param {import('../docs/code-style-authoring/code-style').EffectiveRoleRight} row
 * @param {RegExp | undefined} recorderPattern
 * @param {Set<string>} unverified
 * @returns {Promise<boolean | undefined>}
 */
async function privileged(context, row, recorderPattern, unverified) {
	if (row.kind === 'InformationRegister') {
		const result = await context.metadata.properties(row.fullName);
		context.checkCancellation();
		if (result.status === 'skipped') { return undefined; }
		if (result.incomplete) { unverified.add(result.incomplete.key); }
		const mode = result.complete && result.properties?.register?.writeMode;
		if (mode === 'INDEPENDENT') { return false; }
		if (mode !== 'RECORDER_SUBORDINATE') { return undefined; }
	}
	const links = await context.metadata.relations(row.fullName, 'documentPostingRegisters', 'incoming');
	context.checkCancellation();
	if (links.status === 'skipped') { return undefined; }
	for (const doc of links.objects) {
		context.checkCancellation();
		if (recorderPattern?.test(doc.name)) { return false; }
	}
	if (links.incomplete) { unverified.add(links.incomplete.key); }
	if (!links.complete || !links.objects.length) { return undefined; }
	for (const doc of links.objects) {
		context.checkCancellation();
		const result = await context.metadata.properties(doc);
		context.checkCancellation();
		if (result.status === 'skipped') { return undefined; }
		if (result.incomplete) { unverified.add(result.incomplete.key); }
		const document = result.complete && result.properties?.document;
		if (!document || document.posting !== 'ALLOW') { return undefined; }
		if (document.postInPrivilegedMode === false || document.unpostInPrivilegedMode === false) { return false; }
		if (document.postInPrivilegedMode !== true || document.unpostInPrivilegedMode !== true) { return undefined; }
	}
	return true;
}

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	context.checkCancellation();
	const { checkUpdate, checkEdit, excludeRoleNamePattern, excludeObjectNamePattern, excludeRecorderNamePattern } = context.settings.options;
	if (!checkUpdate && !checkEdit) { return { status: 'skipped' }; }
	const rolePattern = exclusion(excludeRoleNamePattern, 'excludeRoleNamePattern');
	const objectPattern = exclusion(excludeObjectNamePattern, 'excludeObjectNamePattern');
	const recorderPattern = exclusion(excludeRecorderNamePattern, 'excludeRecorderNamePattern');
	if (context.target.name && rolePattern?.test(context.target.name)) { return { status: 'skipped' }; }

	const rights = await context.metadata.roleRights();
	context.checkCancellation();
	if (rights.status === 'skipped') { return { status: 'skipped' }; }
	if (!context.target.name && rolePattern?.test(rights.roleName)) { return { status: 'skipped' }; }

	const issues = [];
	const unverified = new Set(rights.incomplete ? [rights.incomplete.key] : []);
	/** @type {Map<string, boolean | undefined>} */
	const results = new Map();
	const checks = [
		{ enabled: checkUpdate, right: 'Update', name: 'Изменение' },
		{ enabled: checkEdit, right: 'Edit', name: 'Редактирование' },
	];
	for (const { enabled, right, name } of checks) {
		if (!enabled) { continue; }
		context.checkCancellation();
		for (const row of rights.effectiveRights(right)) {
			context.checkCancellation();
			if (row.value === false || !registers.has(row.kind) || objectPattern?.test(row.name)) { continue; }
			if (row.value === 'unknown') { unverified.add(row.key); continue; }
			if (!results.has(row.fullName)) {
				results.set(row.fullName, await privileged(context, row, recorderPattern, unverified));
				context.checkCancellation();
			}
			const result = results.get(row.fullName);
			if (result === undefined) { unverified.add(row.key); continue; }
			if (!result) { continue; }
			const origin = row.origin === 'explicit' ? 'явно' : 'по умолчанию';
			issues.push({
				anchor: row.key,
				location: row.location,
				message: `В роли „${rights.roleName}“ для объекта „${row.displayName}“ установлено право „${name}“ (${origin}). ` +
					'У всех документов-регистраторов включены привилегированное проведение и отмена проведения. ' +
					'Проверьте необходимость прямого права изменения регистра. Если оно не требуется, снимите его.',
			});
		}
	}
	return { issues, unverifiedPropertyKeys: [...unverified] };
}
//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, supportsMetadataObjectType: isRole, supportsTarget, check }
);
//#endregion
