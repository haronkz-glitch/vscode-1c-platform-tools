// @ts-check
'use strict';

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion: 3, id: 'form-server-call-in-loop', version: '1.1.1',
	minPlatformToolsVersion: '0.9.40-rev19',
	execution: 'worker', requires: ['bsl.calls', 'checkCancellation'],
	title: 'Серверные вызовы в клиентском цикле',
	description: 'Находит прямой вызов серверного метода из повторяемой части цикла в клиентском методе управляемой формы.',
	area: 'bsl', category: 'performance', sourceKinds: ['form'],
	defaultEnabled: true, defaultSeverity: 'warning', showSuccessBadge: false,
	references: [{ title: 'Стандарт 1С №487', url: 'https://its.1c.ru/db/content/v8std/src/500/i8100487.htm' }],
	documentation: 'В теле цикла и в условии Пока отмечается имя вызываемого метода, если подтверждён переход с клиента на сервер. '
		+ 'Важен сам повтор вызова, даже без параметров или с одной ссылкой. Контекстные и внеконтекстные методы проверяются одинаково. '
		+ 'Если это допускает логика, соберите данные до обращения к серверу и передайте их одним пакетом. '
		+ 'Правило не измеряет число сетевых обменов и не меняет код.',
	changes: '1.1.1 — правило использует bsl.calls API 3.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} ctx */
	async check(ctx) {
		ctx.checkCancellation();
		const result = await ctx.bsl.calls({ resolve: 'direct', filter: {
			callerSides: ['client'], loopKinds: ['for', 'while'],
			transfers: ['client-to-server-context', 'client-to-server-no-context'],
		} });
		ctx.checkCancellation();
		if (result.status !== 'ready') { return []; }

		const issues = [];
		for (const call of result.records) {
			ctx.checkCancellation();
			if (!call.loop || call.callerSide !== 'client'
				|| (call.calleeKind !== 'formMethod' && call.calleeKind !== 'commonModule')
				|| (call.transfer !== 'client-to-server-context' && call.transfer !== 'client-to-server-no-context')) { continue; }

			const name = call.receiverName ? call.receiverName + '.' + call.calleeName : call.calleeName;
			issues.push({ anchor: call.key, location: call.location,
				message: 'Серверный вызов «' + name + '» находится в клиентском цикле. '
					+ 'По возможности передайте данные одним вызовом и обработайте их на сервере.' });
		}
		return issues;
	},
};
