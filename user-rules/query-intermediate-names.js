// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 2,
	id: 'query-intermediate-names',
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev8',
	requires: ['analyzeQueries', 'checkCancellation'],
	execution: 'worker',
	title: 'Наименование временных таблиц и вложенных запросов',
	description: 'Проверяет согласованное соглашение проекта ВТ_/ВЗ_ в именах объявлений промежуточных выборок.',
	area: 'queries',
	category: 'style',
	sourceKinds: ['bsl'],
	defaultSeverity: 'warning',
	defaultEnabled: true,
	showSuccessBadge: false,
};

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleOptions} */
const options = {
	checkTempTables: { type: 'boolean', default: true, title: 'Проверять имена временных таблиц' },
	checkSubqueryAliases: { type: 'boolean', default: true, title: 'Проверять имена вложенных запросов' },
};

const documentation = `Соглашение проекта (не требование стандарта 1С): имена объявлений ПОМЕСТИТЬ/INTO
начинаются точным кириллическим префиксом ВТ_, а псевдонимы вложенных SELECT-источников — ВЗ_.
После префикса нужна прописная буква, затем буквы или цифры без подчёркиваний. Аббревиатуры допустимы.
Проверяются объявления, не ссылки, поля, ДОБАВИТЬ/УНИЧТОЖИТЬ или безымянные подзапросы.
Две галочки независимы; автоматического переименования нет.`;
const changes = 'Версия 1.0.0. Добавлено наименование ВТ и именованных вложенных запросов.';

/** @typedef {import('../docs/code-style-authoring/code-style').QueryIdentifier} Identifier */
/** @typedef {import('../docs/code-style-authoring/code-style').RuleIssue} Issue */

/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext<typeof options>} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const cancel = context.checkCancellation;
	cancel();
	const { checkTempTables, checkSubqueryAliases } = context.settings.options;
	if (!checkTempTables && !checkSubqueryAliases) { return []; }
	const result = await context.analyzeQueries();
	cancel();
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	const { model } = result;
	if (!model.packages.length && model.skippedPackages.length) { return { status: 'skipped' }; }
	/** @type {unknown[]} */
	const pending = [model.packages];
	const visited = new WeakSet();
	/** @type {Map<string, Issue>} */
	const issues = new Map();
	/** @param {Identifier} name @param {'ВТ_'|'ВЗ_'} prefix @param {string} label */
	function inspect(name, prefix, label) {
		const hasPrefix = name.text.startsWith(prefix);
		if (hasPrefix && /^\p{Lu}[\p{L}\p{Nd}]*$/u.test(name.text.slice(prefix.length))) { return; }
		const { start, end } = name.range;
		const advice = hasPrefix
			? `после префикса ${prefix} требуется непустое имя с прописной буквы без дополнительных подчёркиваний`
			: `требуется префикс ${prefix}, затем непустое имя с прописной буквы без дополнительных подчёркиваний`;
		issues.set(`${start.line}:${start.character}:${end.line}:${end.character}`, {
			message: `${label} “${name.text}”: ${advice} (соглашение проекта).`,
			location: { uri: model.uri, range: name.range },
		});
	}
	while (pending.length) {
		cancel();
		const value = pending.pop();
		if (!value || typeof value !== 'object' || visited.has(value)) { continue; }
		visited.add(value);
		const record = /** @type {Readonly<Record<string, unknown>>} */ (value);
		if (checkTempTables && record.kind === 'select') {
			const { target } = /** @type {import('../docs/code-style-authoring/code-style').QuerySelect} */ (value);
			if (target?.kind === 'into') { inspect(target.name, 'ВТ_', 'Имя временной таблицы'); }
		}
		if (checkSubqueryAliases && record.kind === 'subquery') {
			const { alias } = /** @type {Extract<import('../docs/code-style-authoring/code-style').QuerySource, {kind: 'subquery'}>} */ (value);
			if (alias) { inspect(alias, 'ВЗ_', 'Псевдоним вложенного запроса'); }
		}
		for (const [key, child] of Object.entries(record)) {
			cancel();
			if (key !== 'range' && key !== 'operatorRange' && child && typeof child === 'object') { pending.push(child); }
		}
	}
	return [...issues.values()].sort((a, b) => {
		cancel();
		const ar = a.location.range, br = b.location.range;
		return ar.start.line - br.start.line || ar.start.character - br.start.character ||
			ar.end.line - br.end.line || ar.end.character - br.end.character;
	});
}

module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition<typeof options>} */ (
	{ ...manifest, documentation, changes, options, check }
);
