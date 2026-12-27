'use strict';
const assert = require('node:assert/strict');

module.exports = {
	id: 'test-issue53-composition', apiVersion: 3, version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	area: 'bsl', category: 'style', sourceKinds: ['bsl'], defaultSeverity: 'warning', defaultEnabled: true,
	title: 'Состав и движения', description: 'Контрольный потребитель', documentation: 'Проверка API', changes: 'Первый выпуск',
	requires: ['metadata.properties', 'metadata.members', 'metadata.resolveType', 'metadata.resolveMember', 'metadata.relations'],
	async check({ metadata, settings }) {
		const sale = 'Document.Sale', relation = 'documentPostingRegisters';
		const ref = await metadata.properties(sale);
		assert.equal(ref.complete, false);
		assert.ok(ref.provenance.issues.some(issue => issue.includes('rows') && issue.includes('uuid')));
		assert.equal(ref.propertyOrigins['document.posting'].sourceKey, 'x');
		const narrow = await metadata.properties(sale, { select: ['document.posting'] });
		assert.ok(narrow.complete);
		assert.deepEqual(narrow.properties.document, { posting: 'ALLOW' });
		assert.deepEqual(Object.keys(narrow.propertyOrigins), ['document.posting']);
		const tables = await metadata.members(ref.object, { select: 'types', names: ['Rows', 'Document'] });
		const [document, rows] = tables.fields.map(field => field.alternatives[0].member);
		const posting = await metadata.resolveMember(document.rowType, 'Posting');
		assert.equal(posting.member.present[0].member.originObject.sourceKey, 'y');
		const base = await metadata.resolveMember(rows.rowType, 'uuid');
		assert.equal(base.member.present[0].member.originObject.sourceKey, 'cf');
		const disputed = await metadata.resolveMember(rows.rowType, 'x');
		assert.equal(disputed.member.unknown.length, 1);
		const owner = await metadata.resolveType({ object: ref.object, representation: 'reference' });
		const value = await metadata.resolveMember(owner.type, 'Value');
		assert.equal(value.member.presenceComplete, true);
		assert.equal(value.member.typeComplete, false);
		assert.deepEqual(value.member.type.alternatives.map(alt => alt.name), ['xs:string']);
		const outgoing = await metadata.relations(sale, relation, 'outgoing');
		assert.ok(outgoing.complete);
		assert.deepEqual(outgoing.objects.map(object => object.fullName), ref.properties.document.registerRecords);
		const local = await metadata.properties({ ...ref.object, view: 'local' });
		assert.deepEqual(local.properties.document.registerRecords, ['AccumulationRegister.A']);
		for (const register of outgoing.objects) {
			const incoming = await metadata.relations(register, relation, 'incoming');
			assert.deepEqual(incoming.objects.map(object => object.fullName), [sale]);
			const selected = () => metadata.members(register, { select: 'types', names: ['Recorder', 'Регистратор'] });
			const first = settings.options.reverse && await selected();
			const full = await metadata.members(register);
			const type = full.members.find(member => member.aliases.includes('Recorder')).type;
			assert.deepEqual(type.alternatives.map(alt => alt.object.fullName), [sale]);
			assert.ok(type.complete);
			assert.deepEqual(type.origins, [{ kind: 'relation', name: relation }]);
			for (const field of (first || await selected()).fields) {
				assert.deepEqual(field.alternatives[0].member.type, type);
			}
			assert.deepEqual((await metadata.properties(type.alternatives[0].object)).properties, ref.properties);
		}
		return [];
	},
};
