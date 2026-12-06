'use strict';

const list = new Intl.ListFormat('ru');

function checkCancellation(cancellation) {
	if (cancellation.isCancellationRequested) { throw new Error('Проверка отменена.'); }
}

function quote(name) {
	return `«${name}»`;
}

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
		const shared = qualifiers.filter(({ sourceId }) => sourceId !== undefined &&
			candidates.some(candidate => candidate.interpretation !== 'qualified' && candidate.sourceId === sourceId));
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
		const section = { 'order-by': 'УПОРЯДОЧИТЬ ПО', totals: 'ИТОГИ', 'index-by': 'ИНДЕКСИРОВАТЬ ПО' }[problem.section];
		const use = section ? ` в секции «${section}»` : '';
		return message + ` Устраните конфликт с именем выходной колонки и уточните обращение${use}. ` +
			'Если имя выходной колонки должно сохраниться, уточните конкурирующее обращение или измените его псевдоним.';
	}
	if (candidates.some(candidate => candidate.interpretation === 'nested-field')) {
		return message + ' Уточните имя источника вложенного поля. При необходимости задайте различимые псевдонимы.';
	}
	return message + ' Задайте источникам различимые псевдонимы и укажите псевдоним нужного источника.';
}

async function check(context) {
	const { cancellation } = context;
	checkCancellation(cancellation);
	const compatibilityError = 'Для query-ambiguous-field требуется версия Code Style с анализом неоднозначности имён полей запросов.';
	if (typeof context.analyzeQuerySemantics !== 'function') { throw new Error(compatibilityError); }
	const result = await context.analyzeQuerySemantics({ metadata: true });
	checkCancellation(cancellation);
	if (result.status === 'skipped') { return { status: 'skipped' }; }
	if (result.metadataMode !== 'query-tables' || result.nameResolutionVersion !== 1) {
		throw new Error(compatibilityError);
	}
	for (const queryPackage of result.packages) {
		checkCancellation(cancellation);
		if (!Array.isArray(queryPackage.nameProblems)) { throw new Error(compatibilityError); }
	}

	const { uri } = result.model;
	const seen = new Set();
	const issues = [];
	for (const { nameProblems } of result.packages) {
		checkCancellation(cancellation);
		for (const problem of nameProblems) {
			checkCancellation(cancellation);
			if (problem.kind !== 'ambiguous') { continue; }
			const { range } = problem;
			const { start, end } = range;
			const key = JSON.stringify([uri, start.line, start.character, end.line, end.character]);
			if (seen.has(key)) { continue; }
			seen.add(key);
			issues.push({ message: messageFor(problem), location: { uri, range } });
		}
	}
	return issues.sort((a, b) => {
		const left = a.location.range;
		const right = b.location.range;
		return left.start.line - right.start.line || left.start.character - right.start.character ||
			left.end.line - right.end.line || left.end.character - right.end.character;
	});
}

module.exports = {
	apiVersion: 1,
	rule: {
		id: 'query-ambiguous-field',
		title: 'Неоднозначное поле в запросе',
		description: 'Выявляет доказанную неоднозначность обращения к полю статического запроса 1С, указывает причину и возможное устранение.',
		area: 'queries',
		category: 'reliability',
		sourceKinds: ['bsl'],
		defaultSeverity: 'error',
		defaultEnabled: true,
		check,
	},
};
