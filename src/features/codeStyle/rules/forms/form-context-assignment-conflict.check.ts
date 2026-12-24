import type { FormContextAssignmentFact } from '../../contracts/form';
import type { RuleDefinition } from '../../contracts/rule';
import { PLATFORM_TOOLS_VERSION } from '../../core/ruleCatalog/ruleVersions';
import { formRuleResult, type FormOutcome } from './formRuleResult';

// Presentation only: binding, expected types and compatibility come from the public form facts.
const typeLabels = new Map(Object.entries({
	Array: 'Массив', Structure: 'Структура', FixedStructure: 'ФиксированнаяСтруктура',
	Boolean: 'Булево', String: 'Строка', Number: 'Число', Date: 'Дата', Undefined: 'Неопределено',
}));
const typeLabel = (type: string) => typeLabels.get(type) ?? type;

function outcome(fact: FormContextAssignmentFact): FormOutcome {
	const { key, location, name, binding } = fact;
	if (fact.context === 'no-context' || binding === 'local' || binding === 'not-resolved'
		|| ['parameter', 'local-variable', 'module-variable'].includes(fact.explicitBinding)) {
		return { key, state: 'ignored' };
	}
	const unknown: FormOutcome = { key, state: 'unknown', reason: fact.reason };
	if (binding === 'unknown' || fact.context === 'unknown' || fact.explicitBinding !== 'none') {
		return unknown;
	}
	if (binding === 'platform-property' && fact.access === 'read-only') {
		return { key, location, state: 'missing',
			message: `Свойство текущей формы «${name}» доступно только для чтения. Присваивать ему значение нельзя.` };
	}
	if (fact.compatibility === 'incompatible' && fact.actualType && fact.expectedTypes?.length) {
		const target = binding === 'platform-property' ? 'свойство' : 'реквизит';
		const expected = fact.expectedTypes.map(typeLabel).join(' / ');
		return { key, location, state: 'missing', message:
			`Имя «${name}» означает ${target} текущей формы типа ${expected}, а не новую локальную переменную. ` +
			`Значение типа ${typeLabel(fact.actualType)} несовместимо. Если нужна локальная переменная, выберите другое имя.` };
	}
	return fact.compatibility === 'compatible' ? { key, state: 'present' } : unknown;
}

export const formContextAssignmentConflictRule: RuleDefinition = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: PLATFORM_TOOLS_VERSION,
	id: 'form-context-assignment-conflict',
	title: 'Несовместимое присваивание в контексте формы',
	area: 'forms',
	category: 'reliability',
	sourceKinds: ['form'],
	execution: 'worker',
	defaultEnabled: true,
	defaultSeverity: 'error',
	platformVersion: '8.3.11 и новее',
	requires: ['analyzeForm', 'checkCancellation'],
	description: 'Находит запись в свойство формы только для чтения или присваивание несовместимого значения.',
	documentation: 'Проверяет присваивания в сохранённом модуле управляемой формы. ' +
		'Если имя без префикса обозначает свойство или реквизит формы, замечание указывает на это имя в модуле. ' +
		'Явные локальные переменные и параметры не запрещены. Неизвестные типы и неоднозначные привязки не считаются ошибками.',
	changes: 'Первый выпуск: проверка непрефиксных присваиваний в контексте управляемой формы.',
	references: [{
		title: '1С: разрешение имён переменных в управляемой форме',
		url: 'https://1c-dn.com/library/v8update_461169075_changes_that_require_modification_of_configuration_and_administrative_settings/',
	}],
	async check(context) {
		const result = await context.analyzeForm({ select: [{ section: 'contextAssignments' }] });
		context.checkCancellation();
		const part = result.parts.find(p => p.section === 'contextAssignments');
		if (!part) {
			throw new Error('В ответе анализатора формы отсутствует секция contextAssignments.');
		}
		return formRuleResult(result.uri, part.coverage, part.records.map(outcome));
	},
};
