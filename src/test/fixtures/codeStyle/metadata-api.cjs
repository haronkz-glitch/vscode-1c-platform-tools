'use strict';
const assert = require('node:assert/strict');

module.exports = {
	...require('../../../../user-rules/right-subordinate-register-update.js'),
	id: 'test-metadata-api',
	requires: ['metadata.list', 'metadata.properties', 'metadata.relations', 'metadata.roleRights'],
	supportsTarget: () => true,
	supportsMetadataObjectType: () => true,
	async check({ target, settings, metadata }) {
		const { probe } = settings.options;
		const list = async kind => {
			const result = await metadata.list(kind);
			assert.ok(result.status === 'ready' && result.complete, JSON.stringify(result));
			assert.ok(Object.isFrozen(result.objects));
			assert.ok(result.objects.every(item => item.kind === kind && item.sourceKey === target.sourceKey));
			return result.objects;
		};
		if (probe === 'list') {
			assert.deepEqual((await list('Role')).map(item => item.name), ['Other', 'Test']);
			assert.deepEqual(await list('CommonModule'), []);
			assert.equal((await metadata.list('NotAType')).status, 'skipped');
			return [];
		}
		if (probe === 'missing') {
			for (const name of ['Other', 'Test']) { await metadata.roleRights('Role.' + name); }
			return { status: 'skipped' };
		}
		if (target.objectType !== 'Role') { assert.equal((await metadata.roleRights()).status, 'skipped'); }
		if (target.isSourceRoot) {
			const documents = await list('Document');
			assert.deepEqual(documents.map(item => item.name), ['Other', 'Sale']);
			for (const document of documents) {
				const result = await metadata.properties(document);
				assert.deepEqual(result.object, document);
				assert.equal(result.properties.document.postInPrivilegedMode, document.name === 'Sale');
			}
		} else if (target.objectType === 'Document') {
			const registers = await list('InformationRegister');
			assert.deepEqual(registers.map(item => item.name), ['Free', 'Stock']);
			const incoming = await metadata.relations(registers[1], 'documentPostingRegisters', 'incoming');
			assert.deepEqual(incoming.objects.map(item => item.name), ['Sale']);
			const [document] = incoming.objects;
			assert.equal((await metadata.properties(document)).properties.document.postInPrivilegedMode, true);
			const outgoing = await metadata.relations(document, 'documentPostingRegisters', 'outgoing');
			assert.ok(outgoing.objects.some(item => item.targetKey === registers[1].targetKey));
		} else {
			const check = async (name, ...args) => {
				const result = await metadata.roleRights(...args);
				assert.equal(result.status, 'ready');
				assert.ok(result.complete && !result.incomplete);
				assert.deepEqual([result.setForNewObjects, result.setForAttributesByDefault, result.independentRightsOfChildObjects], [false, true, true]);
				assert.equal(result.roleName, name);
				const implicit = [...result.effectiveRights('InteractiveDelete')].find(item => item.fullName === 'Catalog.Goods');
				assert.deepEqual([implicit.value, implicit.origin], [false, 'default']);
				const row = [...result.effectiveRights('Delete')].find(item => item.fullName === 'Catalog.Goods');
				assert.equal(row.value, true);
				assert.equal(row.location.uri, result.rightsUri);
				assert.ok(decodeURI(row.location.uri).includes('/Roles/' + name + '/'));
				return row.key;
			};
			if (probe === 'direct') {
				await check('Other', 'Role.Other');
			} else {
				const [other, current] = await list('Role');
				if (target.objectType === 'Role') {
					const key = await check('Test');
					assert.equal(await check('Other', other), key);
					assert.equal(await check('Test', 'Role.Test'), key);
					assert.equal(await check('Test', current), key);
				} else {
					await check('Other', { ...other, name: 'Test', uri: 'file:///fake' });
				}
				for (const ref of [null, undefined, other.uri, 'Catalog.Goods', 'Role.Absent', { ...other, sourceKey: 'foreign' }]) {
					assert.equal((await metadata.roleRights(ref)).status, 'skipped');
				}
			}
		}
		return [];
	},
};
