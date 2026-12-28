// @ts-check
'use strict';

// Каждая строка — одна подтверждаемая пара одного языка, не набор взаимозаменяемых переводов.
const pairs = [
	{ module: 'ОбщегоНазначения', single: 'ЗначениеРеквизитаОбъекта', batch: 'ЗначениеРеквизитаОбъектов', contact: false },
	{ module: 'Common', single: 'ObjectAttributeValue', batch: 'ObjectsAttributeValue', contact: false },
	{ module: 'УправлениеКонтактнойИнформацией', single: 'КонтактнаяИнформацияОбъекта', batch: 'КонтактнаяИнформацияОбъектов', contact: true },
	{ module: 'ContactsManager', single: 'ObjectContactInformation', batch: 'ObjectsContactInformation', contact: true },
];
const receiverNames = pairs.map(p => p.module);
const calleeNames = pairs.map(p => p.single);
const providerExports = pairs.map(p => ({ receiverName: p.module, methodNames: [p.single, p.batch] }));
/** @param {import('../docs/code-style-authoring/code-style').BslCallFact['availabilityGuard']} guard */
const mobileGuard = guard => guard?.symbol === 'mobile-standalone-server' && guard.negated === true;
const fieldName = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

/** @satisfies {import('../docs/code-style-authoring/code-style').RuleDefinition} */
module.exports = {
	apiVersion: 3, id: 'bsp-single-read-in-loop', version: '1.1.1',
	minPlatformToolsVersion: '0.9.40-rev19',
	execution: 'worker', requires: ['bsl.calls', 'checkCancellation'],
	title: 'Поштучное чтение данных БСП в цикле',
	description: 'Ищет серверный цикл с поштучным чтением реквизита или контактной информации, когда в конфигурации есть совместимый пакетный интерфейс.',
	area: 'bsl', category: 'performance', sourceKinds: ['bsl', 'form'],
	defaultEnabled: true, defaultSeverity: 'warning', showSuccessBadge: false,
	references: [{ title: 'Стандарт 1С №436', url: 'https://its.1c.ru/db/content/v8std/src/300/100/i8100436.htm', points: ['1'] }],
	documentation: 'Правило отмечает вызов поштучной функции, только если в том же общем модуле доступны обе экспортные функции с совместимыми сигнатурами. '
		+ 'Для реквизита требуется его простое имя строкой. Пакет возвращает соответствие по ссылкам. Учитывайте пустые ссылки, отсутствие ключа, '
		+ 'права и язык; не меняйте порядок чтения, если внутри цикла данные перезаписываются. Для контактной информации результат — таблица: '
		+ 'проверьте вид, тип, дату и формат представления. Если обе функции доступны только вне мобильного автономного сервера, '
		+ 'рекомендация содержит это условие и требует совпадения доказанной доступности в месте вызова. Автозамены и гарантии числа запросов нет.',
	changes: '1.1.1 — правило использует bsl.calls API 3.',
	/** @param {import('../docs/code-style-authoring/code-style').RuleContext} ctx */
	async check(ctx) {
		ctx.checkCancellation();
		const result = await ctx.bsl.calls({ resolve: 'direct', includeSimpleConditionalExports: true, filter: {
			callerSides: ['server'], loopKinds: ['for', 'while'], transfers: ['same-side'],
			calleeKinds: ['commonModule'], receiverNames, calleeNames,
		}, argumentIndexes: [0, 1], providerExports });
		ctx.checkCancellation();
		if (result.status !== 'ready') { return []; }

		/** @type {Map<string, { pair: typeof pairs[number]; parameterCount: number; conditional: boolean }>} */
		const supported = new Map();
		const seen = new Set();
		for (const provider of result.providers) {
			const key = provider.name.toLowerCase();
			ctx.checkCancellation();
			if (seen.has(key)) { supported.delete(key); continue; }
			seen.add(key);
			const pair = pairs.find(p => p.module.toLowerCase() === key);
			if (!pair) { continue; }
			const singles = provider.exports.filter(e => e.name.toLowerCase() === pair.single.toLowerCase());
			const batches = provider.exports.filter(e => e.name.toLowerCase() === pair.batch.toLowerCase());
			if (singles.length !== 1 || batches.length !== 1) { continue; }
			const [single] = singles, [batch] = batches;
			const min = pair.contact ? 1 : 2;
			if (single?.kind !== 'function' || batch?.kind !== 'function'
				|| single.parameterCount !== batch.parameterCount
				|| single.requiredParameterCount !== min || batch.requiredParameterCount !== min
				|| single.parameterCount < (pair.contact ? 4 : 2) || single.parameterCount > 4) { continue; }
			const conditional = mobileGuard(single.availabilityGuard) && mobileGuard(batch.availabilityGuard);
			if (!conditional && (single.availabilityGuard !== undefined || batch.availabilityGuard !== undefined)) { continue; }
			supported.set(key, { pair, parameterCount: single.parameterCount, conditional });
		}

		const issues = [];
		for (const call of result.records) {
			ctx.checkCancellation();
			if (!call.loop || call.callerSide !== 'server' || call.transfer !== 'same-side' || call.calleeKind !== 'commonModule'
				|| !call.providerName || call.receiverName?.toLowerCase() !== call.providerName.toLowerCase()) { continue; }
			const support = supported.get(call.providerName.toLowerCase());
			if (!support || call.calleeName.toLowerCase() !== support.pair.single.toLowerCase() || call.argumentCount > support.parameterCount) { continue; }

			if (support.conditional ? !mobileGuard(call.availabilityGuard) : call.availabilityGuard !== undefined) { continue; }
			const { pair } = support;
			const first = call.arguments?.find(a => a.index === 0);
			if (!first || first.literalString !== undefined) { continue; }
			if (!pair.contact) {
				const field = call.arguments?.find(a => a.index === 1)?.literalString;
				if (!field || !fieldName.test(field)) { continue; }
			}
			const name = call.receiverName + '.' + call.calleeName;
			issues.push({ anchor: call.key, location: call.location,
				message: (support.conditional ? 'При выполнении вне мобильного автономного сервера, где доступны обе функции, поштучный' : 'Поштучный')
					+ ' вызов «' + name + '» в серверном цикле. Если читаемые данные не меняются в цикле, '
					+ 'рассмотрите пакетное чтение «' + call.providerName + '.' + pair.batch + '» один раз до обработки.'
					+ (pair.contact ? ' Пакетный результат сгруппируйте по объекту/виду с сохранением даты и представления.' : '') });
		}
		return issues;
	},
};
