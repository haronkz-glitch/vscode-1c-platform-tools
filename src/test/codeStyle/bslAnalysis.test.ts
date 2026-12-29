import * as assert from 'node:assert/strict';
import { analyzeBsl } from '../../features/codeStyle/analysis/bsl/analyzeBsl';

const uri = 'file:///test/Module.bsl';
const cancellation = { isCancellationRequested: false };
const analyze = (text: string) => analyzeBsl({ uri, version: 'fixture', text }, cancellation);
function modelOf(text: string) {
	const result = analyze(text);
	assert.equal(result.status, 'ready');
	return result.model;
}

suite('Code Style: общая структурная модель BSL', () => {
	test('API 3: токены кода и имена методов ссылаются на исходные неизменяемые лексемы', () => {
		const model = modelOf([
			'#Область Тест', '&AtClient', 'Процедура // имя ниже', 'ВыполнитьТест()',
			'If X Then', 'EndIf', 'КонецПроцедуры', 'Function Result()', 'EndFunction', '#КонецОбласти',
		].join('\n'));
		const expected = model.tokens.filter(token => token.kind !== 'comment');
		assert.ok(Object.isFrozen(model.codeTokens));
		assert.equal(model.codeTokens.length, expected.length);
		for (const [index, token] of model.codeTokens.entries()) {
			assert.strictEqual(token, expected[index]);
			assert.ok(Object.isFrozen(token));
		}
		assert.equal('name' in model.bodies[1], false);
		for (const [index, name] of [[0, 'ВыполнитьТест'], [2, 'Result']] as const) {
			const body = model.bodies[index];
			assert.ok(body.kind === 'procedure' || body.kind === 'function');
			assert.strictEqual(body.name, model.codeTokens[model.codeTokens.indexOf(body.headerStart) + 1]);
			assert.equal(body.name.text, name);
		}
	});

	test('Порядок тел, родители, общие границы и номера конструкций', () => {
		const model = modelOf([
			'&AtClient', 'Асинх Процедура Main(', '  Value = Get(Values[0])) Экспорт',
			' Если A Тогда // начало', '  For Each V In Value Do', '  EndDo;',
			' ElsIf Next(', '   Value) Then', '  While Ready Do Work();', '  EndDo;',
			' Else', '  Try', '  Except', '   For I = 1 To 2 Do', '    Work(); EndDo;', '  EndTry;',
			' EndIf;', 'КонецПроцедуры', 'Function F()', 'EndFunction',
		].join('\n'));
		assert.deepEqual(model.bodies.map(b => [b.kind, b.parentIndex, b.constructIndex, b.headerStart.text, b.headerEnd.text, b.boundary.text]), [
			['procedure', null, 0, 'Процедура', 'Экспорт', 'КонецПроцедуры'],
			['if', 0, 1, 'Если', 'Тогда', 'ElsIf'],
			['for', 1, 2, 'For', 'Do', 'EndDo'],
			['elsif', 0, 1, 'ElsIf', 'Then', 'Else'],
			['while', 3, 4, 'While', 'Do', 'EndDo'],
			['else', 0, 1, 'Else', 'Else', 'EndIf'],
			['try', 5, 6, 'Try', 'Try', 'Except'],
			['except', 5, 6, 'Except', 'Except', 'EndTry'],
			['for', 7, 8, 'For', 'Do', 'EndDo'],
			['function', null, 9, 'Function', ')', 'EndFunction'],
		]);
		assert.deepEqual(model.bodies.filter(b => b.inlineStart).map(b => b.kind), ['while']);
		assert.deepEqual(model.bodies.filter(b => b.inlineEnd).map(b => b.kind), ['for']);
		assert.equal(model.bodies[1].boundary, model.bodies[3].headerStart);
		assert.equal(model.bodies[1].boundary.range.start.line, 6);
		assert.equal(model.bodies[3].headerEnd.range.end.line, 7);
		for (const body of model.bodies) {
			for (const token of [body.headerStart, body.headerEnd, body.boundary]) { assert.ok(model.tokens.includes(token)); }
		}
	});

	test('Физические строки, UTF-16 и лексемы сохранены при LF, CR и CRLF', () => {
		function assertDeepFrozen(value: unknown): void {
			if (!value || typeof value !== 'object') { return; }
			assert.ok(Object.isFrozen(value));
			for (const child of Object.values(value)) { assertDeepFrozen(child); }
		}
		const lines = [
			'\ufeff\t&AtClient', 'aSyNc Function F() Export // текст 😀',
			'  X = "EndIf ""a"" 😀', '  // " между фрагментами', '\t', '\t|#Delete";',
			"  D = '20261128'; A = obj. // метод", '     If(); Goto ~EndIf;',
			'#Область Demo', ' ЕслиГотово = 123;', '#КонецОбласти', 'EndFunction',
		];
		for (const eol of ['\n', '\r', '\r\n']) {
			const text = lines.join(eol);
			const model = modelOf(text);
			assert.equal(model.uri, uri);
			assert.equal(model.sourceVersion, 'fixture');
			assert.equal(model.text, text);
			assert.deepEqual(model.lines, lines);
			assert.deepEqual(model.nonBlankPrefix, [0, 1, 2, 3, 4, 4, 5, 6, 7, 8, 9, 10, 11]);
			assert.deepEqual(model.tokens.filter(t => t.keyword).map(t => t.keyword), ['async', 'function', 'export', 'endfunction']);
			assert.deepEqual(model.codeTokens.filter(t => t.range.start.line === 7).map(t => t.text),
				['If', '(', ')', ';', 'Goto', '~', 'EndIf', ';']);
			assert.deepEqual(model.tokens.filter(t => t.kind !== 'word' && t.kind !== 'symbol').map(t => [t.kind, t.text]), [
				['annotation', '&AtClient'], ['comment', '// текст 😀'], ['string', '"EndIf ""a"" 😀'],
				['comment', '// " между фрагментами'], ['string', '|#Delete"'], ['date', "'20261128'"],
				['comment', '// метод'], ['preprocessor', '#Область Demo'], ['preprocessor', '#КонецОбласти'],
			]);
			assert.equal(model.tokens[0].range.start.character, 2);
			let index = 0;
			for (const token of model.tokens) {
				if (token.kind === 'symbol' || token.text === 'If' || token.text === 'EndIf') {
					assert.ok(!Object.hasOwn(token, 'keyword'), token.text);
				}
				if (token.kind === 'comment') {
					assert.ok(!Object.hasOwn(token, 'codeIndex'));
				} else {
					assert.equal(token.codeIndex, index);
					assert.strictEqual(token, model.codeTokens[index++]);
				}
				const { start, end } = token.range;
				assert.equal(start.line, end.line);
				assert.equal(model.lines[start.line].slice(start.character, end.character), token.text);
			}
			assert.equal(index, model.codeTokens.length);
			assertDeepFrozen(model);
		}
	});

	test('Целые блоки в альтернативах препроцессора разделяют родителя', () => {
		const model = modelOf('Procedure F()\n# Если Клиент Тогда\nIf X Then\nEndIf\n#Else\nFor Each X In Y Do\nEndDo\n#EndIf\nEndProcedure');
		assert.deepEqual(model.bodies.map(b => [b.kind, b.parentIndex]), [['procedure', null], ['if', 0], ['for', 0]]);
	});

	test('Причины пропуска представляют весь модуль, пустой модуль пригоден для анализа', () => {
		for (const text of ['', 'X = 1;']) {
			const { bodies, tokens, codeTokens } = modelOf(text);
			assert.deepEqual(bodies, []);
			assert.ok(Object.isFrozen(tokens) && Object.isFrozen(codeTokens));
			assert.notStrictEqual(tokens, codeTokens);
			assert.equal(tokens.length, text ? 4 : 0);
			assert.equal(codeTokens.length, tokens.length);
			tokens.forEach((token, i) => assert.strictEqual(token, codeTokens[i]));
		}
		assert.deepEqual(modelOf('#Unknown Directive').bodies, []);
		for (const [text, reason] of [
			['A = "незакрытая', 'incomplete'], ["D = '2012", 'incomplete'], ['Function F()', 'incomplete'],
			['Procedure ()\nEndProcedure', 'incomplete'], ['Функция Если()\nКонецФункции', 'incomplete'],
			['If A(B Then', 'incomplete'], ['If A; Then', 'incomplete'], ['#If X Then', 'incomplete'],
			['If X Then\nEndDo', 'ambiguous-structure'], ['Try\nEndTry', 'ambiguous-structure'],
			['EndIf;', 'ambiguous-structure'], ['EndIf;\nX = "open', 'incomplete'],
			['If X Then\nProcedure P()\nEndProcedure\nEndIf;', 'ambiguous-structure'],
			['Try\nExcept\nExcept\nEndTry', 'ambiguous-structure'],
			['If X Then\nElse\nElsIf Y Then\nEndIf', 'ambiguous-structure'],
			['Procedure F()\nProcedure G()\nEndProcedure\nEndProcedure', 'ambiguous-structure'],
			['#If Client Then\nTry\n#Else\nExcept\nEndTry\n#EndIf', 'ambiguous-structure'],
			['If X Then\n#If Client Then\nElse\n#Else\n#EndIf\nEndIf', 'ambiguous-structure'],
			['#If Client Then\n#Else\n#Else\n#EndIf', 'ambiguous-structure'],
			['#КонецУдаления', 'unsupported-preprocessor'], ['# Insert', 'unsupported-preprocessor'],
		]) {
			assert.deepEqual(analyze('Procedure Good()\nEndProcedure\n' + text), { status: 'skipped', reason }, text);
		}
	});

	test('Отмена и исключения источника выходят из анализатора', () => {
		let polls = 0;
		assert.throws(() => analyzeBsl({ uri, version: '1', text: 'If X Then\nEndIf' }, {
			get isCancellationRequested() { return ++polls > 2; },
		}), /отменена/);
		for (const value of [undefined, 42]) { assert.throws(() => analyze(value as unknown as string), TypeError); }
		const failure = new Error('unavailable');
		assert.throws(() => analyzeBsl({ uri, version: '1', get text(): string { throw failure; } }, cancellation), failure);
	});
});
