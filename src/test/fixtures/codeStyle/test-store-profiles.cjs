'use strict';

// A normal API 3 rule, independent of the Store representation.
module.exports = {
	apiVersion: 3, id: 'test-store-profiles', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['bsl.bodies', 'checkCancellation'], sourceKinds: ['bsl'],
	title: 'Профили ветви', description: 'Проверяет свойства однострочной ветви.',
	documentation: 'Два независимых профиля одной ветви.', changes: 'Первый выпуск',
	area: 'bsl', category: 'style', defaultEnabled: true, defaultSeverity: 'warning',
	fix() { throw new Error('Store must not execute fix'); },
	async check(ctx) {
		const result = await ctx.bsl.bodies({ filter: { kinds: ['else'] } });
		if (result.status === 'skipped') { return { status: 'skipped' }; }
		const issues = [];
		for (const { body } of result.records) {
			ctx.checkCancellation();
			if (body.kind !== 'else' || !body.inlineStart) { continue; }
			const position = range => ({ uri: result.uri, range });
			const common = { location: position(body.headerStart.range), message: 'Проверить ветвь', anchor: 'branch' };
			const related = position(body.boundary.range);
			issues.push({ ...common, profileId: 'p', profileLabel: 'Первый',
				propertyFindings: [{ propertyKey: 'mode', message: 'Режим' }],
				propertyDifferences: [{ propertyKey: 'mode', message: 'Проверить тип', actual: false, expected: 'false' }],
				relatedLocations: [related, related], fix: { kind: 'clarify', description: 'Уточнить режим' } },
			{ ...common, profileId: 'q', profileLabel: 'Второй', propertyFindings: [{ propertyKey: 'label', message: 'Подпись' }],
				propertyDifferences: [], relatedLocations: [] });
		}
		return { issues, checkedPropertyKeys: ['mode', 'label'] };
	},
};
