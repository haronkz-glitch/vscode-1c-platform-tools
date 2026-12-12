'use strict';
const assert = require('node:assert/strict');

module.exports = {
	...require('../../../../user-rules/right-subordinate-register-update.js'),
	id: 'test-metadata-consumer',
	requires: ['readMetadataProperties', 'readMetadataRelations'],
	supportsTarget: target => target.objectType === 'Catalog',
	supportsMetadataObjectType: kind => kind === 'Catalog',
	async check(context) {
		const catalog = await context.readMetadataProperties('Catalog.Goods');
		assert.equal(catalog.properties.internalName, 'Goods');
		assert.equal(Reflect.set(catalog.properties, 'internalName', 'Other'), false);
		const links = await context.readMetadataRelations('Document.Sale', 'documentPostingRegisters', 'outgoing');
		assert.ok(links.complete);
		assert.equal(Reflect.set(links.objects, 'length', 0), false);
		const sale = await context.readMetadataProperties(links.object);
		const registers = links.objects.map(item => item.fullName);
		assert.deepEqual([...registers].sort(), [...sale.properties.document.registerRecords].sort());
		for (const register of links.objects) {
			const incoming = await context.readMetadataRelations(register, 'documentPostingRegisters', 'incoming');
			assert.ok(incoming.complete && incoming.objects.some(item => item.targetKey === sale.object.targetKey));
		}
		return [];
	},
};
