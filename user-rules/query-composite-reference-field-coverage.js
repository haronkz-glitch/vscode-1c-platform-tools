// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	id: 'query-composite-reference-field-coverage',
	version: '1.2.0',
	minPlatformToolsVersion: '0.9.40-rev23',
	requires: ['analyzeQuerySemantics', 'checkCancellation'],
	title: 'Разыменование полей составного типа в запросах',
	description: 'Проверяет доступность реквизита для допустимых типов составного значения и предлагает явное приведение при подтверждённом сужении.',
	references: [{
		title: 'Стандарт 1С №654 «Разыменование ссылочных полей составного типа в языке запросов»',
		url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100654.htm',
		points: ['1.1', '1.2', '2.3'],
	}],
	area: 'queries',
	category: 'reliability',
	defaultSeverity: 'warning',
	defaultEnabled: true,
	sourceKinds: ['bsl'],
};
//#endregion

//#region Документация
const documentation = `Правило проверяет каждое обращение к реквизиту составного значения в статических запросах сохранённого BSL.
Замечание показывает доказанное отсутствие реквизита, неполное покрытие ссылочных типов или неприменимость доступа
для нессылочных значений. Проверка покрытия служит внутренним критерием Code Style. NULL и Неопределено
не входят в долю ссылочных типов. Одиночная ссылка и неподтверждённый состав не дают замечания.
Если сведений о типах или полях недостаточно, правило отмечает неполноту проверки.

Если условие уже ограничивает состав, правило может предложить ВЫРАЗИТЬ для одного оставшегося типа или ВЫБОР
с приведением нескольких типов. Рекомендация появляется, когда исключён хотя бы один тип с доступным реквизитом.
Сохраните исходный отбор и обработку допустимых значений. Фактический эффект зависит от запроса и плана СУБД.`;

const changes = 'Версия 1.2.0. Используется выборка разыменований API 3 со сведениями о неполноте.';
//#endregion

/**
 * @typedef {import('../docs/code-style-authoring/code-style').MetadataTypeAlternative} Alternative
 * @typedef {import('../docs/code-style-authoring/code-style').QueryMemberAccess} Access
 */

/** @param {readonly Alternative[]} types */
function labels(types) {
	const limit = 4;
	const shown = types.slice(0, limit).map(type => type.queryName ?? type.name).join(', ');
	return types.length > limit ? shown + ' и ещё ' + (types.length - limit) : shown;
}

/** @param {Access} access */
function message(access) {
	const { potentialType, allowedType, coverage, potentialCoverage, narrowing } = access;
	if (!potentialType.composite || !potentialType.alternatives.some(type => type.kind === 'reference') ||
		!allowedType.complete || !coverage.presenceComplete || narrowing.contradictory) { return undefined; }

	const present = coverage.present.map(item => item.alternative).filter(type => type.kind === 'reference');
	const absent = coverage.absent.map(item => item.alternative).filter(type => type.kind === 'reference');
	const notApplicable = coverage.notApplicable.map(item => item.alternative).filter(type =>
		type.kind !== 'null' && type.kind !== 'undefined');
	const receiver = access.basis.displayName || access.basis.path.join('.');
	const member = access.name.text;
	const accessName = receiver ? receiver + '.' + member : member;
	const nonReferences = notApplicable.length ? ' Доступ неприменим для нессылочных типов (' + labels(notApplicable) + ').' : '';
	const total = present.length + absent.length;
	if (absent.length && !present.length) {
		return 'В «' + accessName + '» реквизит отсутствует у всех ' + total + ' допустимых ссылочных типов (' + labels(absent) + ').' +
			nonReferences + ' Обработайте допустимые типы отдельно с учётом ожидаемого результата.';
	}
	if (absent.length) {
		return 'В «' + accessName + '» реквизит доступен у ' + present.length + ' из ' + total +
			' ссылочных типов. Реквизит отсутствует у типов (' + labels(absent) + ').' + nonReferences +
			' Обработайте эти варианты явно и сохраните нужные строки запроса.';
	}
	if (notApplicable.length) {
		return 'В «' + accessName + '» разыменование неприменимо для нессылочных типов (' + labels(notApplicable) + '). ' +
			'Обработайте эти варианты отдельно от ссылок.';
	}
	if (!present.length || access.explicitCast || !narrowing.evidence.length) { return undefined; }
	const excluded = new Set(narrowing.excluded.map(type => type.key));
	const wider = potentialCoverage.present.map(item => item.alternative).filter(type => type.kind === 'reference' && excluded.has(type.key));
	if (!wider.length) { return undefined; }

	const narrowed = 'Для «' + accessName + '» условие исключает типы с этим реквизитом (' + labels(wider) + '). ';
	if (present.length === 1 && present[0].queryName) {
		return narrowed + 'Для оставшегося типа укажите ВЫРАЗИТЬ(' + receiver + ' КАК ' + present[0].queryName + ').' + member +
			', сохранив исходное условие.';
	}
	if (present.length > 1) {
		return narrowed + 'Обработайте допустимые типы (' + labels(present) + ') через ВЫБОР/КОГДА и ВЫРАЗИТЬ, сохранив результат запроса.';
	}
	return undefined;
}

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.analyzeQuerySemantics({ facts: ['memberAccesses'] });
	checkCancellation();
	if (result.status === 'skipped' || !result.packages.length && result.skippedPackages.length) { return { status: 'skipped' }; }
	const issues = [];
	let incomplete = false;
	for (const { memberAccesses, memberAccessesIncomplete } of result.packages) {
		checkCancellation();
		if (memberAccessesIncomplete) { incomplete = true; }
		for (const access of memberAccesses) {
			checkCancellation();
			if (!access.narrowing.contradictory && (!access.allowedType.complete || !access.coverage.presenceComplete)) { incomplete = true; }
			const text = message(access);
			if (text) { issues.push({ message: text, location: { uri: result.uri, range: access.range } }); }
		}
	}
	return incomplete ? { issues, unchecked: [{ code: 'query-member-access-incomplete', reason: 'Состав допустимых типов или доступность поля не подтверждены.' }] } : issues;
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
