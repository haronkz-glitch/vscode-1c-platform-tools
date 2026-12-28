'use strict';
const assert = require('node:assert/strict');

module.exports = {
	apiVersion: 3, id: 'test-repeated-destroy', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	requires: ['sdbl.packages', 'checkCancellation'], sourceKinds: ['bsl'],
	title: 'Повторное уничтожение ВТ', description: 'Проверка времени жизни временных таблиц.',
	documentation: 'В одном пакете нельзя дважды уничтожить таблицу без её пересоздания.', changes: 'Первый выпуск',
	area: 'queries', category: 'reliability', defaultEnabled: true, defaultSeverity: 'warning',
	async check(ctx) {
		const result = await ctx.sdbl.packages();
		if (result.status === 'skipped') { return { status: 'skipped' }; }
		const issues = [];
		for (const { instructions } of result.packages) {
			const destroyed = new Set();
			for (const instruction of instructions) {
				ctx.checkCancellation();
				if (instruction.kind === 'destroy') {
					const key = instruction.name.text.toLowerCase();
					if (destroyed.has(key)) {
						issues.push({ message: 'Повторное уничтожение временной таблицы',
							location: { uri: result.uri, range: instruction.name.range } });
					}
					destroyed.add(key);
				} else if (instruction.target?.kind === 'into') {
					destroyed.delete(instruction.target.name.text.toLowerCase());
				}
			}
		}
		if (!issues.length) {
			assert.deepEqual(result.skippedPackages, []);
			assert.deepEqual(result.packages.map(pkg => pkg.instructions.map(i =>
				i.kind === 'destroy' ? 'destroy ' + i.name.text : i.target ? i.target.kind + ' ' + i.target.name.text : 'select')), [
				['into ВТ_Список', 'destroy ВТ_Список', 'into ВТ_Список', 'destroy ВТ_Список'],
				['select', 'destroy ВТ_Список'],
			]);
		}
		return issues;
	},
};
