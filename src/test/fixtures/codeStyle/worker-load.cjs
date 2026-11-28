'use strict';

module.exports = {
	apiVersion: 1,
	rule: {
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
	},
};
