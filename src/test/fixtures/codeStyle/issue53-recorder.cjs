'use strict';
const assert = require('node:assert/strict');

module.exports = {
	apiVersion: 3, id: 'test-recorder', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	title: 'Регистратор', description: 'Сверка движений и типов', documentation: 'Тест', changes: 'Тест',
	area: 'queries', category: 'reliability', defaultEnabled: true, defaultSeverity: 'warning',
	sourceKinds: ['bsl'], requires: ['metadata.members', 'metadata.relations', 'metadata.properties', 'sdbl.packages'],
	async check({ metadata, sdbl, settings }) {
		const register = 'AccumulationRegister.Stock';
		const expected = settings.options.linked ? ['Other', 'Sale'] : ['Sale'];
		const links = await metadata.relations(register, 'documentPostingRegisters', 'incoming');
		assert.equal(links.complete, true, 'incoming');
		assert.deepEqual(links.objects.map(object => object.name).sort(), expected);
		for (const document of links.objects) {
			const properties = await metadata.properties(document);
			const outgoing = await metadata.relations(document, 'documentPostingRegisters', 'outgoing');
			assert.ok(outgoing.complete && properties.complete);
			assert.deepEqual([...properties.properties.document.registerRecords].sort(), outgoing.objects.map(object => object.fullName).sort());
			assert.ok(outgoing.objects.some(object => object.targetKey === links.object.targetKey));
		}
		const verify = (type, source) => {
			assert.equal(type.complete, true, source);
			assert.deepEqual(type.alternatives.map(value => value.object.name).sort(), expected);
		};
		const result = await sdbl.packages({ include: { semantics: { facts: ['memberAccesses'] } } });
		const access = result.packages[0].semantics.memberAccesses.find(item => item.name.text === 'OnlyOther');
		verify(access.potentialType, 'memberAccesses');
		const narrow = await metadata.members(links.object, { select: 'types', names: ['Recorder'] });
		verify(narrow.fields[0].alternatives[0].member.type, 'members(Recorder)');
		const full = await metadata.members(links.object);
		verify(full.members.find(member => member.name === 'Регистратор').type, 'members()');
		return [];
	},
};
