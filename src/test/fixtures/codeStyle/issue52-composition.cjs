'use strict';
const assert = require('node:assert/strict');

module.exports = {
	...require('../../../../user-rules/read-attributes-by-reference.js'),
	id: 'test-issue52-composition',
	requires: ['metadata.list', 'metadata.owner', 'metadata.properties', 'metadata.members',
		'metadata.resolveMember', 'metadata.resolveType'],
	supportsTarget: () => true,
	async check({ target, metadata, settings }) {
		const { conflict, count } = settings.options;
		const fields = settings.options.fields.split(',');
		const owner = await metadata.owner();
		assert.equal(owner.status, 'ready');
		assert.equal(owner.object.sourceKey, target.sourceKey);
		const local = await metadata.list('Catalog');
		assert.deepEqual(local.objects.map(item => item.sourceKey), [target.sourceKey]);
		const ref = { ...owner.object, view: 'local' };
		const before = await metadata.members(ref, { select: 'names' });
		assert.equal(before.status, 'ready');
		assert.ok(before.names.includes('Комментарий') && !before.names.includes('Добавлено'));
		const composed = await metadata.list('Catalog', { view: 'composed' });
		assert.equal(composed.status, 'ready');
		assert.equal(composed.objects.length, 1);
		const [object] = composed.objects;
		assert.equal(object.name, 'Контрагенты');
		if (count > 1) {
			assert.equal(object.provenance.scope, 'sources');
			assert.equal(new Set(object.provenance.sources.map(source => source.sourceKey)).size, count);
		}
		const properties = await metadata.properties(owner.object);
		assert.equal(properties.status, 'ready');
		const names = [...fields, 'Отсутствует'];
		if (conflict) { names.push('Третий'); }
		const selected = await metadata.members(object, { select: 'types', names });
		assert.equal(selected.status, 'ready');
		const state = name => selected.fields.find(item => item.name === name.toLowerCase()).alternatives[0];
		for (const name of fields) {
			const field = state(name);
			assert.equal(field.state, 'present', name);
			assert.equal(field.member.type.alternatives[0]?.name, 'xs:string', name);
			if (name !== 'Комментарий') {
				assert.notEqual(field.member.originObject.sourceKey, target.sourceKey);
			}
		}
		assert.equal(state('Отсутствует').state, 'absent');
		if (conflict) {
			assert.equal(state('Третий').state, 'unknown');
			assert.ok(!selected.complete && properties.provenance.issues.length);
		} else {
			const resolved = await metadata.resolveType({ object, representation: 'reference' });
			assert.equal(resolved.status, 'ready');
			for (const name of fields) {
				const step = await metadata.resolveMember(resolved.type, name);
				assert.equal(step.member.present[0]?.member.name, name);
			}
		}
		assert.deepEqual(await metadata.members(ref, { select: 'names' }), before);
		return [];
	},
};
