import { PLATFORM_TOOLS_VERSION } from '../../core/ruleCatalog/ruleVersions';
import type { RuleDefinition } from '../../contracts/rule';
import type { FormBindingFact } from '../../contracts/form';
import { formRuleResult } from './formRuleResult';

function missingMessage(f: FormBindingFact): string {
	if (f.bindingKind === 'localCommand') {
		return `Элемент «${f.ownerName ?? f.ownerKey}» ссылается на несуществующую команду формы «${f.reference}».`;
	}
	const owner =
		f.ownerKind === 'form'
			? 'Форма'
			: `${f.ownerKind === 'command' ? 'Команда' : 'Элемент'} «${f.ownerName ?? f.ownerKey}»`;
	return `${owner}${f.eventName ? ', событие «' + f.eventName + '»' : ''}: не найдена процедура «${f.reference}».`;
}
export const formCommandHandlerBindingRule: RuleDefinition = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: PLATFORM_TOOLS_VERSION,
	id: 'form-command-handler-binding',
	title: 'Несуществующая команда или обработчик формы',
	area: 'forms',
	category: 'reliability',
	sourceKinds: ['form'],
	execution: 'worker',
	defaultEnabled: true,
	defaultSeverity: 'error',
	requires: ['analyzeForm', 'checkCancellation'],
	description:
		'Находит явные ссылки на отсутствующую локальную команду или процедуру модуля управляемой формы.',
	documentation:
		'Для сохранённой формы сопоставляет кнопки с командами, действия команд и события с объявленными процедурами. Не проверяет стиль BSL, сигнатуры и пустые действия. Неизвестные, программные и унаследованные привязки не объявляет ошибками.',
	changes: 'Первый выпуск: проверка подтверждённых связей формы.',
	async check(context) {
		const result = await context.analyzeForm({ select: [{ section: 'bindings' }] });
		context.checkCancellation();
		const part = result.parts.find((p) => p.section === 'bindings');
		if (!part) {
			throw new Error('В ответе анализатора формы отсутствует секция bindings.');
		}
		return formRuleResult(
			result.uri,
			part.coverage,
			part.records.map((f) => ({
				key: f.bindingKey,
				state: f.status,
				reason: f.reason,
				message: f.status === 'missing' ? missingMessage(f) : undefined,
			})),
		);
	},
};
