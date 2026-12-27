// @ts-check
'use strict';

//#region Манифест
/** @satisfies {import('../docs/code-style-authoring/code-style').RuleManifest} */
const manifest = {
	apiVersion: 3,
	id: 'query-ambiguous-field',
	version: '1.3.0',
	minPlatformToolsVersion: '0.9.40-rev23',
	requires: ['analyzeQuerySemantics', 'checkCancellation'],
	title: 'Неоднозначное поле в запросе',
	description: 'Выявляет доказанную неоднозначность обращения к полю статического запроса 1С, указывает причину и возможное устранение.',
	area: 'queries',
	category: 'reliability',
	sourceKinds: ['bsl'],
	defaultSeverity: 'error',
	defaultEnabled: true,
};
//#endregion

//#region Документация
const documentation = `В статических запросах сохранённого модуля BSL проверяются обращения к полям.
Если поле доступно в нескольких источниках, укажите псевдоним нужного источника.
Если имя источника или его псевдоним совпадает с полем, выберите однозначный псевдоним
и обновите обращения в его области видимости. При конфликте с выходной колонкой
учтите имена результата, которые используются за пределами запроса.

Для каждого места обращения выводится одно замечание с подтверждёнными трактовками.
Для разрешения имён используются схемы таблиц проекта.
Отсутствующее поле или недостаток сведений о схеме сами по себе замечания не вызывают.
Динамический текст и пакеты, которые анализатор не разобрал, пропускаются.
Дополнительных параметров и автоматического исправления нет.`;
//#endregion

//#region Изменения
const changes = 'Версия 1.3.0. Используется выборка проблем имён API 3 с координатами в модуле BSL.';
//#endregion

//#region Сообщения
const list = new Intl.ListFormat('ru');
/** @type {Partial<Record<import('../docs/code-style-authoring/code-style').QueryNameSection, string>>} */
const sections = { 'order-by': 'УПОРЯДОЧИТЬ ПО', totals: 'ИТОГИ', 'index-by': 'ИНДЕКСИРОВАТЬ ПО' };

/** @param {string} name */
function quote(name) {
	return `«${name}»`;
}

/** @param {import('../docs/code-style-authoring/code-style').QueryNameCandidate} candidate */
function describeCandidate(candidate) {
	const source = quote(candidate.sourceLabel);
	const path = candidate.fieldPath.join('.');
	switch (candidate.interpretation) {
		case 'qualified': {
			const qualifier = quote(candidate.qualifier?.join('.') ?? candidate.sourceLabel);
			const kind = candidate.qualifierKind === 'explicit-alias' ? 'псевдоним источника' : 'имя источника';
			return path ? `поле ${quote(path)} с квалификатором ${qualifier} (${kind})` : `${kind} ${qualifier}`;
		}
		case 'result-column': return `выходная колонка ${quote(path)} (${source})`;
		case 'nested-field': return `вложенное поле ${quote(path)} (${source})`;
		case 'unqualified': return `поле ${quote(path)} источника ${source}`;
	}
}

/** @param {Extract<import('../docs/code-style-authoring/code-style').QueryNameProblem, { kind: 'ambiguous' }>} problem */
function messageFor(problem) {
	const name = quote(problem.displayName);
	const { candidates } = problem;
	if (problem.reason === 'multiple-field-sources') {
		const sources = list.format(candidates.map(candidate => quote(candidate.sourceLabel)));
		return `Неоднозначное поле ${name}. Поле доступно в источниках ${sources}. ` +
			'Укажите однозначный псевдоним нужного источника. При необходимости назначьте такой псевдоним.';
	}

	const interpretations = list.format(candidates.map(describeCandidate));
	const description = `Подтверждённые трактовки — ${interpretations}.`;
	if (problem.reason === 'qualifier-field-conflict') {
		const qualifiers = candidates.filter(candidate => candidate.interpretation === 'qualified');
		const fieldSources = new Set(candidates.filter(candidate => candidate.interpretation !== 'qualified')
			.map(candidate => candidate.sourceId));
		const shared = qualifiers.filter(({ sourceId }) => sourceId !== undefined && fieldSources.has(sourceId));
		const sameSource = shared.length
			? ` Квалификатор совпадает с полем того же источника в ${list.format(shared.map(candidate => quote(candidate.sourceLabel)))}.`
			: '';
		const explicit = qualifiers.some(candidate => candidate.qualifierKind === 'explicit-alias');
		const implicit = qualifiers.some(candidate => candidate.qualifierKind === 'source-name');
		const rename = explicit ? ' Переименуйте совпадающий псевдоним источника и обновите обращения к нему в его области видимости.' : '';
		const assign = implicit ? ' Назначьте источнику однозначный псевдоним и используйте его в обращениях.' : '';
		return `Неоднозначное обращение ${name}. Квалификатор совпадает с именем поля. ${description}` +
			sameSource + rename + assign;
	}

	const message = `Неоднозначное обращение ${name}. ${description}`;
	if (candidates.some(candidate => candidate.interpretation === 'result-column')) {
		const section = sections[problem.section];
		const use = section ? ` в секции «${section}»` : '';
		return message + ` Устраните конфликт с именем выходной колонки и уточните обращение${use}. ` +
			'Если имя выходной колонки должно сохраниться, уточните конкурирующее обращение или измените его псевдоним.';
	}
	if (candidates.some(candidate => candidate.interpretation === 'nested-field')) {
		return message + ' Уточните имя источника вложенного поля. При необходимости задайте различимые псевдонимы.';
	}
	return message + ' Задайте источникам различимые псевдонимы и укажите псевдоним нужного источника.';
}

//#endregion

//#region Проверка
/**
 * @param {import('../docs/code-style-authoring/code-style').RuleContext} context
 * @returns {Promise<import('../docs/code-style-authoring/code-style').RuleCheckResult>}
 */
async function check(context) {
	const { checkCancellation } = context;
	checkCancellation();
	const result = await context.analyzeQuerySemantics({ facts: ['nameProblems'] });
	checkCancellation();
	if (result.status === 'skipped') { return { status: 'skipped' }; }

	const { uri } = result;
	const seen = new Set();
	const issues = [];
	let incomplete = false;
	for (const { nameProblems } of result.packages) {
		checkCancellation();
		for (const problem of nameProblems) {
			checkCancellation();
			if (problem.kind === 'indeterminate') { incomplete = true; }
			if (problem.kind !== 'ambiguous') { continue; }
			const { range } = problem;
			const { start, end } = range;
			const key = `${start.line}:${start.character}-${end.line}:${end.character}`;
			if (seen.has(key)) { continue; }
			seen.add(key);
			issues.push({ message: messageFor(problem), location: { uri, range } });
		}
	}
	issues.sort((a, b) => {
		const left = a.location.range;
		const right = b.location.range;
		return left.start.line - right.start.line || left.start.character - right.start.character ||
			left.end.line - right.end.line || left.end.character - right.end.character;
	});
	return incomplete ? { issues, unchecked: [{ code: 'query-names-incomplete', reason: 'Часть имён запроса не удалось привязать.' }] } : issues;
}

//#endregion

//#region Экспорт
module.exports = /** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */ (
	{ ...manifest, documentation, changes, check }
);
//#endregion
