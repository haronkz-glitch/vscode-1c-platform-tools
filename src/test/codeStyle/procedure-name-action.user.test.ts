import * as assert from 'node:assert/strict';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';
import { collectMethodFacts } from '../../features/codeStyle/analysis/bsl/methodDeclarations';
import type { BslMethodNamesSelection, WordFacts } from '../../features/codeStyle/contracts/bslNames';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';

const uri = 'file:///cf/CommonModules/Example/Ext/Module.bsl';
const check = () => {};
const rule = require(fixturePath('..','..','..','user-rules','procedure-name-action.js')) as RuleDefinition;
async function run(text: string, kind = 'common', skipped = false) {
	const requests: string[][] = [];
	let build = 0;
	const result = await rule.check({
		target: { uri }, moduleInfo: () => ({ kind }),
		checkCancellation: check,
		analyzeBslNames: async (selection: BslMethodNamesSelection) => {
			build++;
			return { ...collectMethodFacts(analyzeBsl({ uri, version:'1', text }, { isCancellationRequested: false }), selection, check), section:'methods' };
		},
		analyzeWords: async (words: string[]) => {
			requests.push(words);
			const records: WordFacts[] = words.map(word => ({
				word, status: word === 'печь' ? 'ambiguous' : word === 'неведомослово' ? 'unknown' : 'known',
				partsOfSpeech: word === 'печь' ? ['INFN','NOUN'] : word === 'неведомослово' ? [] :
					word === 'загрузить' ? ['INFN'] : ['NOUN'],
				hasSpecialNounReading: word === 'имя',
			}));
			return skipped ? { status: 'skipped', reason: 'worker-required' } : { status:'ready', records };
		},
	} as unknown as Parameters<RuleDefinition['check']>[0]);
	return { result, requests, build };
}
suite('Task104: пользовательское имя вспомогательной процедуры', () => {
	test('A1/A2/A3: только подтверждённые кандидаты, одна пачка и точная позиция', async () => {
		const text = [
			'#Region InternalProceduresAndFunctions // helper',
			'Procedure ЗагрузкаОстатков()', 'EndProcedure',
			'#Region Nested', 'Procedure ЗагрузкаXMLФайла()', 'EndProcedure', '#EndRegion',
			'Procedure ЗагрузитьОстатки()', 'EndProcedure',
			'Procedure ПечьХлеб()', 'EndProcedure',
			'Procedure ИмяОбъекта()', 'EndProcedure',
			'Procedure Неведомослово()', 'EndProcedure',
			'Procedure ОсобаяПривязка()', 'EndProcedure',
			'Procedure Выгрузка() Export', 'EndProcedure',
			'&Before("Б")', 'Procedure ЗаменаМетода()', 'EndProcedure',
			'Function Загрузка()', 'EndFunction',
			'#Region Interface', 'Procedure ПубличнаяПроцедура()', 'EndProcedure', '#EndRegion',
			'#If ThinClient Then', 'Procedure УсловнаяПроцедура()', 'EndProcedure', '#EndIf',
			'Procedure CallIt()', 'Message("ОсобаяПривязка");', 'EndProcedure',
			'#EndRegion // helper',
		].join('\n');
		const { result, requests } = await run(text);
		assert.ok(Array.isArray(result));
		assert.deepEqual(result.map(issue => issue.location), [1, 4].map(line => ({
			uri, range: { start: { line, character: 10 }, end: { line, character: 26 } },
		})));
		assert.equal(requests.length, 1);
		assert.equal(requests[0].filter(word => word === 'загрузка').length, 1);
		assert.ok(result.every(issue => issue.message.includes('существительного «Загрузка»')));
	});
	test('A4: пропуск словаря и BSL для нецелевого модуля; skipped не является clean', async () => {
		const nonCommon = await run('Procedure Test()\nEndProcedure', 'form');
		assert.equal(nonCommon.build, 0);
		assert.deepEqual(nonCommon.requests, []);
		const noCandidates = await run('Procedure Загрузка()\nEndProcedure');
		assert.deepEqual(noCandidates.requests, []);
		const skipped = await run('#Region Private\nProcedure Загрузка()\nEndProcedure\n#EndRegion', 'common', true);
		assert.deepEqual(skipped.result, { status:'skipped' });
	});
});
