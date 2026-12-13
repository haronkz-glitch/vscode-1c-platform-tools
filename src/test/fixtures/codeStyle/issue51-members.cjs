'use strict';
const assert = require('node:assert/strict');

module.exports = {
	...require('../../../../user-rules/read-attributes-by-reference.js'),
	id: 'test-issue51-members',
	requires: ['metadata.members', 'metadata.resolveType', 'metadata.resolveMember'],
	supportsTarget: () => true,
	async check({ target, settings, metadata }) {
		const { select, width } = settings.options;
		const owner = 'Catalog.Номенклатура';
		let result;
		if (select === 'definition') {
			const selected = await metadata.members(owner, { select: 'types', names: ['Сосед1'] });
			assert.equal(selected.status, 'ready');
			const type = selected.fields[0].alternatives[0].member.type;
			assert.equal(type.complete, settings.options.complete, JSON.stringify(type));
			assert.deepEqual(type.alternatives.map(item => item.name), type.complete ? ['cfg:CatalogRef.Контрагенты'] : []);
			assert.deepEqual(type.declaration.typeSets, ['cfg:DefinedType.Отдельный1']);
			return [];
		} else if (select === 'compound') {
			const types = ['cfg:CatalogRef.Номенклатура', 'cfg:CatalogRef.Контрагенты',
				'cfg:DocumentRef.Поставка', 'cfg:CatalogRef.НетСправочника'];
			const values = [];
			for (const ordered of [types, [...types].reverse()]) {
				const input = await metadata.resolveType({ types: ordered });
				assert.equal(input.status, 'ready');
				const selected = await metadata.members(input.type, { select: 'types', names: ['ИНН', 'иНн', 'НетПоля'] });
				assert.equal(selected.status, 'ready');
				assert.equal(selected.complete, false);
				const field = selected.fields.find(field => field.name === 'инн');
				const expected = new Map([
					['cfg:CatalogRef.Номенклатура', ['present', 'xs:string']],
					['cfg:CatalogRef.Контрагенты', ['present', 'xs:decimal']],
					['cfg:DocumentRef.Поставка', ['absent', undefined]],
					['cfg:CatalogRef.НетСправочника', ['unknown', undefined]],
				]);
				const summary = alternatives => new Map(alternatives.map(({ alternative, state, member }) =>
					[alternative.name, [state, member?.type.alternatives[0]?.name]]));
				assert.deepEqual(summary(field.alternatives), expected);
				assert.ok(selected.fields.find(field => field.name === 'нетполя').alternatives.every(entry =>
					entry.state === 'absent' || entry.state === 'unknown'));
				const full = await metadata.members(input.type);
				assert.equal(full.status, 'ready');
				assert.deepEqual(summary(full.coverage.find(item => item.name.toLowerCase() === 'инн').alternatives), expected);
				const resolved = await metadata.resolveMember(input.type, 'ИНН');
				assert.equal(resolved.status, 'ready');
				assert.deepEqual(summary(resolved.member.alternatives), expected);
				const after = await metadata.resolveType(field.alternatives.find(entry => entry.member).member.type);
				assert.equal(after.status, 'ready');
				values.push(summary(field.alternatives));
			}
			assert.deepEqual(values[0], values[1]);
			return [];
		} else if (select === 'full') {
			result = await metadata.members(owner);
			assert.equal(result.status, 'ready');
			assert.equal(result.members.filter(member => /^(?:ИНН|Сосед\d+)$/u.test(member.name)).length, width);
			assert.equal(result.members.find(member => member.name === 'ИНН').type.alternatives[0].name, 'xs:string');
			assert.ok(result.members.filter(member => /^Сосед\d+$/u.test(member.name))
				.every(member => member.type.complete && member.type.alternatives[0].name === 'xs:decimal'));
		} else if (select === 'names') {
			result = await metadata.members(owner, { select });
			assert.equal(result.status, 'ready');
			assert.equal(result.names.filter(name => /^(?:ИНН|Сосед\d+)$/u.test(name)).length, width);
		} else {
			const names = select === 'empty' ? [] : ['ИНН', 'инн'];
			const projection = select === 'empty' ? 'presence' : select;
			result = await metadata.members(owner, { select: projection, names });
			assert.equal(result.status, 'ready');
			assert.deepEqual(await metadata.members(owner, { select: projection, names: [...names].reverse() }), result);
			assert.equal(result.fields.length, names.length ? 1 : 0);
			if (names.length) {
				const [{ alternatives }] = result.fields;
				assert.deepEqual(alternatives.map(entry => entry.state), ['present']);
				if (select === 'presence') { assert.ok(!('member' in alternatives[0])); }
				else {
					assert.equal(alternatives[0].member.type.alternatives[0].name, 'xs:string');
					assert.equal(alternatives[0].member.type.declaration.stringQualifiers?.length, 12, JSON.stringify(alternatives[0].member.type));
				}
			}
		}
		assert.ok(Object.isFrozen(result));
		return [];
	},
};
