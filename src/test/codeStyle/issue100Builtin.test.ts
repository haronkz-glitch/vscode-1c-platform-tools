import * as assert from 'node:assert/strict';
import type { FormContextAssignmentFact, FormCoverage, FormSelection } from '../../features/codeStyle/contracts/form';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import { formContextAssignmentConflictRule as rule } from '../../features/codeStyle/rules/forms/form-context-assignment-conflict.check';

const uri = 'file:///project/Documents/Sale/Forms/Editor/Ext/Form/Module.bsl';
const location = { uri, range: { start: { line: 4, character: 1 }, end: { line: 4, character: 16 } } };
const complete: FormCoverage = { complete: true, status: 'ready', scope: 'full', reasons: [] };
function fact(overrides: Partial<FormContextAssignmentFact> = {}): FormContextAssignmentFact {
	return { key: 'lhs:4:1', location, name: 'ПараметрыВыбора', context: 'server', explicitBinding: 'none',
		binding: 'platform-property', access: 'read-write', expectedTypes: ['FixedStructure'],
		actualType: 'Array', compatibility: 'incompatible', ...overrides };
}

async function run(records: FormContextAssignmentFact[], coverage = complete) {
	const result = await rule.check({
		async analyzeForm(selection: FormSelection) {
			assert.deepEqual(selection, { select: [{ section: 'contextAssignments' }] });
			return { uri: 'file:///project/Form.xml', parts: [{ section: 'contextAssignments', coverage, records }] };
		},
		checkCancellation() {},
	} as unknown as RuleContext);
	assert.ok('issues' in result);
	return result;
}

suite('Task 100: предопределённое правило потребляет готовые факты формы', () => {
	test('A1: сообщает тип свойства, а не параметра открытия, и выделяет только имя в Module.bsl', async () => {
		const { issues, checkedPropertyKeys } = await run([fact()]);
		assert.equal(issues.length, 1);
		assert.deepEqual(issues[0].location, location);
		assert.equal(issues[0].message, 'Имя «ПараметрыВыбора» означает свойство текущей формы типа ' +
			'ФиксированнаяСтруктура, а не новую локальную переменную. Значение типа Массив несовместимо. ' +
			'Если нужна локальная переменная, выберите другое имя.');
		assert.equal(issues[0].anchor, fact().key);
		assert.equal(issues[0].fix, undefined);
		assert.deepEqual(checkedPropertyKeys, [fact().key]);
	});

	test('A2/A3: только подтверждённые факты; запрет записи имеет приоритет над несовместимостью', async () => {
		const records = [
			fact({ key: 'r', name: 'Параметры', access: 'read-only' }),
			fact({ key: 'ok', name: 'Модифицированность', actualType: 'Boolean', expectedTypes: ['Boolean'], compatibility: 'compatible' }),
			fact({ key: 'attribute', name: 'Дополнение', binding: 'form-attribute', expectedTypes: ['Structure'] }),
			fact({ key: 'parameter', explicitBinding: 'parameter', binding: 'local' }),
			fact({ key: 'noContext', context: 'no-context', binding: 'not-resolved' }),
			fact({ key: 'newLocal', name: 'МассивПараметровВыбора', binding: 'not-resolved' }),
			fact({ key: 'ambiguous', binding: 'unknown', reason: 'Привязка неоднозначна.' }),
			fact({ key: 'rhs', actualType: undefined, compatibility: 'unknown', reason: 'Тип выражения не установлен.' }),
		];
		const { issues, checkedPropertyKeys, unverifiedPropertyKeys, unchecked } = await run(records, {
			...complete, complete: false, status: 'partial', reasons: ['Привязка неоднозначна.'],
		});
		assert.deepEqual(issues.map(x => x.anchor), ['r', 'attribute']);
		assert.match(issues[0].message, /Параметры.*только для чтения/);
		assert.doesNotMatch(issues[0].message, /несовместимо/);
		assert.match(issues[1].message, /«Дополнение» означает реквизит текущей формы/);
		assert.deepEqual(checkedPropertyKeys, ['r', 'ok', 'attribute']);
		assert.deepEqual(unverifiedPropertyKeys, ['ambiguous', 'rhs']);
		assert.equal(unchecked?.length, 2);
	});
});
