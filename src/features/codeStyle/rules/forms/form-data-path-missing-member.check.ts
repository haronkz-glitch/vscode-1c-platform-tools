import { PLATFORM_TOOLS_VERSION } from '../../core/ruleCatalog/ruleVersions';
import type { RuleDefinition } from '../../contracts/rule';
import { formRuleResult } from './formRuleResult';

export const formDataPathMissingMemberRule: RuleDefinition = {
	apiVersion: 2,
	version: '1.0.0',
	minPlatformToolsVersion: PLATFORM_TOOLS_VERSION,
	id: 'form-data-path-missing-member',
	title: 'Несуществующий реквизит в пути к данным элемента формы',
	area: 'forms',
	category: 'reliability',
	sourceKinds: ['form'],
	execution: 'worker',
	defaultEnabled: true,
	defaultSeverity: 'error',
	requires: ['analyzeForm', 'checkCancellation'],
	description: 'Находит пути к данным, для которых подтверждено отсутствие реквизита формы или поля объекта.',
	documentation:
		'Проверяет обычные статические пути. Не дублирует проверку маркера ~ в BSL Language Server. Не делает вывод об отсутствии поля динамического списка или дополнительной колонки по неполной модели.',
	references: [
		{
			title: '1С EDT: Путь к данным элемента формы',
			url: 'https://github.com/1C-Company/dt-project-checks/blob/master/bundles/com.e1c.dt.check.form/markdown/ru/form-data-path.md',
		},
	],
	changes: 'Первый выпуск: проверка статических путей к данным.',
	async check(context) {
		const result = await context.analyzeForm({ select: [{ section: 'dataPaths' }] });
		context.checkCancellation();
		const part = result.parts.find((p) => p.section === 'dataPaths');
		if (!part) {
			throw new Error('В ответе анализатора формы отсутствует секция dataPaths.');
		}
		return formRuleResult(
			result.uri,
			part.coverage,
			part.records.map((f) => ({
				key: f.itemKey + ':dataPath:' + encodeURIComponent(f.rawPath),
				state: f.state,
				reason: f.reason,
				message:
					f.state === 'missing'
						? `Элемент «${f.itemName ?? f.itemKey}»: в пути «${f.rawPath}» ${f.missingSegment ? 'не найден реквизит «' + f.missingSegment + '»' : 'не найдено возможное продолжение'}.`
						: undefined,
			})),
		);
	},
};
