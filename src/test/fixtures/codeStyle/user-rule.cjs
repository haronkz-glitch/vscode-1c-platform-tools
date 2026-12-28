let checks = 0;

module.exports = {
	apiVersion: 3, version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['read'],
	documentation: 'Возвращает важность и номер вызова для каждого модуля.', changes: 'Первый выпуск',
	id: 'test-imported-script',
	title: 'Проверка из скрипта',
	description: 'Тестовые данные для проверки импорта',
	area: 'bsl',
	category: 'style',
	defaultEnabled: true,
	defaultSeverity: 'warning',
	sourceKinds: ['bsl'],
	async check(context) {
		const snapshot = await context.read();
		if (typeof snapshot.text !== 'string') { throw new Error('Ожидался сохранённый текст BSL.'); }
		return [{
			message: `${context.settings.severity}: ${++checks}`,
			location: { uri: snapshot.uri, range: {
				start: { line: 0, character: 0 }, end: { line: 0, character: 1 },
			} },
		}];
	},
};
