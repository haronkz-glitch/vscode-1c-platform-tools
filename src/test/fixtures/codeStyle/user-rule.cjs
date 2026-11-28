let checks = 0;

module.exports = {
	apiVersion: 1,
	rule: {
		id: 'test-imported-script',
		title: 'Проверка из скрипта',
		description: 'Тестовые данные для проверки импорта',
		area: 'bsl',
		category: 'style',
		defaultEnabled: true,
		defaultSeverity: 'warning',
		sourceKinds: ['bsl'],
		check(context) {
			return [{
				message: `${context.settings.severity}: ${++checks}`,
				location: { uri: context.target.uri, range: {
					start: { line: 0, character: 0 }, end: { line: 0, character: 1 },
				} },
			}];
		},
	},
};
