// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev18',
	execution: 'worker',
	id: 'procedure-name-action',
	title: 'Имя вспомогательной процедуры должно обозначать действие',
	description: 'Отмечает вспомогательные процедуры общего модуля, имя которых однозначно начинается с существительного.',
	area: 'bsl',
	category: 'style',
	sourceKinds: ['bsl'],
	defaultEnabled: true,
	defaultSeverity: 'warning',
	showSuccessBadge: false,
	requires: ['moduleInfo', 'analyzeBslNames', 'analyzeWords', 'checkCancellation'],
	references: [
		{ title: 'Стандарт 1С №647 «Имена процедур и функций»', url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100647.htm', points: ['5'] },
	],
	documentation: 'Проверяет неэкспортные процедуры в служебной области общего модуля. Условные объявления, аннотации и возможные строковые привязки исключены. Словарь должен подтвердить единственную часть речи — существительное без специальных прочтений. Неизвестные и неоднозначные слова, функции и нестандартные имена пропускаются. Автоматически имена не меняются.',
	changes: '1.0.0: первая проверка по общим фактам имён BSL и словаря.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} context */
	async check(context) {
		context.checkCancellation();
		if (context.moduleInfo().kind !== 'common') { return []; }
		const result = await context.analyzeBslNames({
			section: 'methods', kinds: ['procedure'], regions: ['private'], exported: false,
		});
		context.checkCancellation();
		if (result.status === 'skipped') { return { status: 'skipped' }; }
		if (result.section !== 'methods') { throw new Error('Не получены факты имён методов.'); }
		const candidates = [];
		const words = new Set();
		for (const fact of result.records) {
			context.checkCancellation();
			if (fact.kind === 'procedure' && fact.region === 'private' && !fact.exported &&
				!fact.conditional && !fact.hasAnnotations && !fact.hasLocalNameLiteral && fact.firstWord !== null) {
				candidates.push({ fact, word: fact.firstWord.toLowerCase() });
				words.add(fact.firstWord.toLowerCase());
			}
		}
		if (!words.size) { return []; }
		const answer = await context.analyzeWords([...words]);
		context.checkCancellation();
		if (answer.status === 'skipped') { return { status: 'skipped' }; }
		if (answer.status !== 'ready' || answer.records.length !== words.size) { throw new Error('Не получены словарные факты.'); }
		const nouns = new Set();
		for (const fact of answer.records) {
			context.checkCancellation();
			if (fact.status === 'known' && fact.partsOfSpeech.length === 1 &&
				fact.partsOfSpeech[0] === 'NOUN' && !fact.hasSpecialNounReading) {
				nouns.add(fact.word.toLowerCase());
			}
		}
		const issues = [];
		for (const { fact, word } of candidates) {
			context.checkCancellation();
			if (nouns.has(word)) {
				issues.push({
					location: { uri: context.target.uri, range: fact.range },
					message: `Имя вспомогательной процедуры «${fact.name}» начинается с существительного «${fact.firstWord}». По стандарту 1С №647 (п. 5) обычно следует называть процедуру действием — глаголом в неопределённой форме.`,
				});
			}
		}
		return issues;
	},
};
