// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion: 3,
	version: '1.1.1',
	minPlatformToolsVersion: '0.9.40-rev19',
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
	requires: ['bsl.moduleInfo', 'bsl.bodies', 'analyzeWords', 'checkCancellation'],
	references: [
		{ title: 'Стандарт 1С №647 «Имена процедур и функций»', url: 'https://its.1c.ru/db/content/v8std/src/400/100/i8100647.htm', points: ['5'] },
	],
	documentation: 'Проверяет неэкспортные процедуры в служебной области общего модуля. Условные объявления, аннотации и возможные строковые привязки исключены. Словарь должен подтвердить единственную часть речи — существительное без специальных прочтений. Неизвестные и неоднозначные слова, функции и нестандартные имена пропускаются. Автоматически имена не меняются.',
	changes: '1.1.1 — правило использует bsl.moduleInfo, bsl.bodies API 3.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} context */
	async check(context) {
		context.checkCancellation();
		if (context.bsl.moduleInfo().kind !== 'common') { return []; }
		const result = await context.bsl.bodies({
			filter: { kinds: ['procedure'], regions: ['private'], exported: false },
			include: { naming: true },
		});
		context.checkCancellation();
		if (result.status === 'skipped') { return { status: 'skipped' }; }
		const candidates = [];
		const words = new Set();
		for (const { body, naming } of result.records) {
			context.checkCancellation();
			if (body.kind === 'procedure' && naming && !naming.conditional && !naming.hasAnnotations &&
				!naming.hasLocalNameLiteral && naming.firstWord !== null) {
				const word = naming.firstWord.toLowerCase();
				candidates.push({ name: body.name, firstWord: naming.firstWord, word });
				words.add(word);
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
		for (const { name, firstWord, word } of candidates) {
			context.checkCancellation();
			if (nouns.has(word)) {
				issues.push({
					location: { uri: result.uri, range: name.range },
					message: `Имя вспомогательной процедуры «${name.text}» начинается с существительного «${firstWord}». По стандарту 1С №647 (п. 5) обычно следует называть процедуру действием — глаголом в неопределённой форме.`,
				});
			}
		}
		return issues;
	},
};
