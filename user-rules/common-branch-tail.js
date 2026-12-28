// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion: 3, id: 'common-branch-tail', version: '1.1.1', minPlatformToolsVersion: '0.9.40-rev19',
	execution: 'worker', requires: ['bsl.flow', 'checkCancellation'],
	area: 'bsl', category: 'style', sourceKinds: ['bsl'],
	defaultEnabled: true, defaultSeverity: 'warning', showSuccessBadge: false,
	title: 'Общее окончание ветвей Если',
	description: 'Предлагает вынести за КонецЕсли два или более операторов, которые повторяются в конце каждой ветви.',
	documentation: 'В процедурах и функциях сравниваются все ветви Если, включая ИначеЕсли и обязательную Иначе. ' +
		'Вложенный блок останавливает сравнение. При явном выходе в любой части конструкции предупреждения нет. ' +
		'Даже если ветви совпадают целиком, сохраните вычисление условий. Перенесите общий код и согласуйте комментарии вручную.',
	changes: '1.1.1 — правило использует bsl.flow API 3.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} ctx */
	async check(ctx) {
		ctx.checkCancellation();
		const r = await ctx.bsl.flow({ section: 'branchTails' });
		ctx.checkCancellation();
		if (r.status === 'skipped') { return { status: 'skipped' }; }
		if (r.section !== 'branchTails') { throw new Error('Не получены сведения об окончаниях ветвей Если.'); }

		/** @type {import('../docs/code-style-authoring/code-style').RuleIssue[]} */
		const issues = [];
		for (const f of r.records) {
			ctx.checkCancellation();
			if (f.hasExplicitExit || f.operatorCount < 2) { continue; }
			const { start } = f.keywordRange;
			issues.push({
				anchor: 'commonBranchTail:' + f.methodKey + ':' + start.line + ':' + start.character,
				message: `В конце каждой ветви повторяется одинаковый код (операторов — ${f.operatorCount}). Вынесите его после КонецЕсли, сохранив вычисление условий`,
				location: { uri: r.uri, range: f.branchRanges[0] },
				relatedLocations: f.branchRanges.slice(1).map(range => ({ uri: r.uri, range })),
			});
		}
		return issues;
	},
};
