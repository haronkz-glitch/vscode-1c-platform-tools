// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'register-key-dimension-index',
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['metadata.storageStructure', 'checkCancellation'],
	execution: 'worker',
	title: 'Индексирование ключевых измерений регистров',
	description: 'Рекомендует проверить индексацию выбранных измерений регистров, когда подходящий ключ не предусмотрен метаданными.',
	area: 'metadata',
	category: 'performance',
	sourceKinds: ['metadata'],
	defaultSeverity: 'warning',
	defaultEnabled: true,
	showSuccessBadge: false,
	references: [{
		title: 'Стандарт 1С №652 «Несоответствие индексов и условий запроса» (рекомендация об индексах, список измерений — соглашение проекта)',
		url: 'https://its.1c.ru/db/content/v8std/src/300/200/i8100652.htm',
		points: [],
	}],
};
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	dimensionNames: { type: 'string', default: 'Организация, Склад, Подразделение, СтруктурноеПодразделение', title: 'Ключевые измерения' },
	checkAccumulationRegisters: { type: 'boolean', default: true, title: 'Проверять регистры накопления' },
	checkInformationRegisters: { type: 'boolean', default: true, title: 'Проверять регистры сведений' },
};

const documentation = `Соглашение проекта, не обязательное требование стандарта: проверяет индексирование
точно выбранных по внутреннему имени измерений в самостоятельных локальных регистрах.
Список разделяется запятыми; виды регистров включаются независимо. Не требуется создавать отсутствующее измерение.
Учитывает штатное Индексировать, автоматический ключ по первому измерению РС, Ведущее там,
где оно формирует индекс, и подтверждённый дополнительный ведущий ключ основной таблицы.
Для РН первое измерение само по себе не формирует индекс движений. Не проверяет реальные запросы,
планы или рабочую СУБД. При неизвестных данных отсутствие индекса не утверждается; автоматического исправления нет.`;
const changes = 'Версия 1.0.0. Добавлена проверка проектной структуры индексов выбранных измерений регистров.';

/** @param {string} type */
function supportsMetadataObjectType(type) {
	return type === 'AccumulationRegister' || type === 'InformationRegister';
}

/** @typedef {import('../docs/code-style-authoring/code-style').MetadataStorageProperties} Properties */
/** @typedef {import('../docs/code-style-authoring/code-style').MetadataDimensionStorage} Dimension */
/** @typedef {'present'|'absent'|'unknown'} Coverage */

/**
 * @param {Properties} props
 * @param {Dimension} dimension
 * @param {() => void} cancel
 * @returns {Coverage}
 */
function explicitIndex(props, dimension, cancel) {
	const indexes = props.additionalIndexes;
	if (!indexes) { return 'unknown'; }
	const name = dimension.name.toLowerCase();
	const main = props.kind + '.' + props.internalName;
	let unknown = !indexes.complete;
	for (const index of indexes.declarations) {
		cancel();
		const first = index.indexedFields[0];
		if (typeof first !== 'string' || !/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(first)) { unknown = true; continue; }
		if (first.toLowerCase() !== name) { continue; }
		if (index.table === main) { return 'present'; }
		// Another unambiguous register main table is not the current table. Do not guess
		// names of virtual/physical tables or normalize a differently cased reference.
		if (!/^(?:AccumulationRegister|InformationRegister)\.[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(index.table) ||
			index.table.toLowerCase() === main.toLowerCase()) { unknown = true; }
	}
	return unknown ? 'unknown' : 'absent';
}

/** @param {Properties} props @param {Dimension} dimension @param {() => void} cancel @returns {Coverage} */
function coverage(props, dimension, cancel) {
	if (dimension.indexing === 'INDEX') { return 'present'; }
	const additional = explicitIndex(props, dimension, cancel);
	if (additional === 'present') { return 'present'; }
	const { register } = props;
	if (props.kind === 'AccumulationRegister') {
		return dimension.indexing === 'DONT_INDEX' && additional === 'absent' ? 'absent' : 'unknown';
	}
	const position = dimension.position;
	if (position === 0) { return 'present'; }
	const mode = register?.writeMode;
	const period = register?.informationRegisterPeriodicity;
	const knownMode = mode === 'INDEPENDENT' || mode === 'RECORDER_SUBORDINATE';
	const knownPeriod = period === 'NONPERIODICAL' || period === 'RECORDER_POSITION' ||
		period === 'SECOND' || period === 'DAY' || period === 'MONTH' || period === 'QUARTER' || period === 'YEAR';
	if (knownMode && knownPeriod && period !== 'RECORDER_POSITION' && dimension.master === true) { return 'present'; }
	if (position === undefined || !Number.isSafeInteger(position) || position < 1 || !knownMode || !knownPeriod || mode === 'INDEPENDENT' && period === 'RECORDER_POSITION' ||
		dimension.indexing !== 'DONT_INDEX' || additional !== 'absent' ||
		period !== 'RECORDER_POSITION' && dimension.master !== false) { return 'unknown'; }
	return 'absent';
}

/** @param {string} name */
function anchor(name) { return 'dimensions[' + JSON.stringify(name.toLowerCase()) + '].indexing'; }

const reason = 'Не подтверждены сведения о структуре хранения регистра.';

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const cancel = context.checkCancellation;
	cancel();
	const target = context.target;
	const settings = context.settings.options;
	const kind = target.objectType;
	if (target.sourceKind !== 'metadata' || target.isSourceRoot || !kind || !supportsMetadataObjectType(kind)) { return { status: 'skipped' }; }
	const isInformation = kind === 'InformationRegister';
	if (isInformation ? !settings.checkInformationRegisters : !settings.checkAccumulationRegisters) { return []; }
	const names = [...new Set(settings.dimensionNames.split(',').map(name => name.trim().toLowerCase()).filter(name => /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name)))];
	if (!names.length) { return []; }
	const facts = await context.metadata.storageStructure({ sourceKey: target.sourceKey, targetKey: target.targetKey, view: 'local' }, {
		dimensions: { names, fields: isInformation ? ['position', 'indexing', 'master'] : ['indexing'] },
		...(isInformation && { register: ['writeMode', 'informationRegisterPeriodicity'] }),
		additionalIndexes: { leadingFields: names },
	});
	cancel();
	const props = facts.status === 'ready' ? facts.properties : undefined;
	if (!props || props.kind !== kind || !props.dimensions) {
		return { issues: [], checkedPropertyKeys: [], unverifiedPropertyKeys: [], unchecked: [{ code: 'register-storage-incomplete', reason }] };
	}
	const selected = new Set(names);
	const checkedPropertyKeys = [], unverifiedPropertyKeys = [];
	const issues = [];
	for (const dimension of props.dimensions) {
		cancel();
		if (!selected.has(dimension.name.toLowerCase())) { continue; }
		const key = anchor(dimension.name);
		const state = coverage(props, dimension, cancel);
		if (state === 'unknown') { unverifiedPropertyKeys.push(key); continue; }
		checkedPropertyKeys.push(key);
		if (state === 'present') { continue; }
		const label = isInformation ? 'Регистр сведений' : 'Регистр накопления';
		issues.push({
			message: `${label} “${props.internalName}”, измерение “${dimension.name}”: не предусмотрен отдельный индекс по измерению для отбора записей. Проверьте необходимость индексирования и включите свойство “Индексировать”, если поле используется для частых отборов (соглашение проекта).`,
			location: { uri: target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
			anchor: key,
		});
	}
	return { issues, checkedPropertyKeys, ...(unverifiedPropertyKeys.length && {
		unverifiedPropertyKeys, unchecked: [{ code: 'register-storage-incomplete', reason, propertyKeys: unverifiedPropertyKeys }],
	}) };
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, supportsMetadataObjectType, check }
);
