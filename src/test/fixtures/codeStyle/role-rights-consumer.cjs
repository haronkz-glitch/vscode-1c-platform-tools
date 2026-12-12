'use strict';
const assert = require('node:assert/strict');

module.exports = {
	...require('../../../../user-rules/right-interactive-delete.js'),
	id: 'test-delete',
	async check(context) {
		const rights = await context.metadata.roleRights();
		if (rights.status === 'skipped') { return { status: 'skipped' }; }
		const rows = [...rights.effectiveRights('Delete')];
		assert.deepEqual(rows, [...rights.effectiveRights('Delete')]);
		assert.equal(Reflect.set(rights.records[0], 'value', false), false);
		assert.equal(Reflect.set(rows[0].location, 'uri', 'file:///other'), false);
		return rows.map(row => ({
			message: JSON.stringify(row), location: row.location, anchor: row.key,
		}));
	},
};
