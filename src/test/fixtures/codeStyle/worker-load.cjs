'use strict';

module.exports = {
	apiVersion: 3, version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: [],
	documentation: 'Создаёт 100 замечаний для модуля BSL и одно для объекта метаданных.', changes: 'Первый выпуск',
	id: 'worker-load', title: 'Worker load', description: 'Synthetic findings for the mixed-source benchmark',
	area: 'bsl', category: 'style', defaultEnabled: true, defaultSeverity: 'warning',
	sourceKinds: ['bsl', 'metadata'],
	check({ target, sourceVersion }) {
		const revision = target.uri.toLowerCase().endsWith('/module.bsl') ? ' ' + sourceVersion : '';
		return Array.from({ length: target.sourceKind === 'bsl' ? 100 : 1 }, (_, line) => ({
			message: 'Замечание ' + line + revision, anchor: 'line-' + line,
			location: { uri: target.uri, range: { start: { line, character: 0 }, end: { line, character: 1 } } },
		}));
	},
};
