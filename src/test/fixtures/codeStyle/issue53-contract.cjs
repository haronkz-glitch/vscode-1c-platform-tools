'use strict';
const assert = require('node:assert/strict');

module.exports = {
	apiVersion: 3, id: 'test-properties', version: '1.0.0', minPlatformToolsVersion: '0.9.40-rev19',
	title: 'Свойства', description: 'Выборка описаний', documentation: 'Тест', changes: 'Тест',
	area: 'metadata', category: 'reliability', defaultEnabled: true, defaultSeverity: 'warning',
	sourceKinds: ['bsl'], requires: ['metadata.properties', 'metadata.members', 'sdbl.packages'],
	async check({ metadata, sdbl, settings }) {
		const read = (ref, ...select) => metadata.properties(ref, { select });
		const subsystem = 'Subsystem.Demo';
		const catalog = 'Catalog.Goods';
		const properties = async () => {
			const select = ['catalog.codeType'];
			const pending = metadata.properties(catalog, { select });
			select[0] = 'catalog.codeLength';
			assert.deepEqual((await pending).properties.catalog, { codeType: 'STRING' });
			assert.deepEqual((await read(catalog, 'catalog.codeType')).properties.catalog, { codeType: 'STRING' });
			const codes = await read(catalog, 'catalog.codeLength', 'catalog.codeType');
			assert.equal(codes.complete, true, JSON.stringify(codes));
			assert.deepEqual(codes.properties.catalog, { codeLength: '9', codeType: 'STRING' });
			assert.deepEqual(await read(catalog, 'catalog.codeType', 'catalog.codeLength', 'catalog.codeType'), codes);
			const local = await read({ ...codes.object, view: 'local' }, 'catalog.codeLength');
			assert.deepEqual(local.properties.catalog, { codeLength: '9' });
			const pair = await read(subsystem, 'scalars.UseOneCommand', 'scalars.IncludeHelpInContents');
			assert.equal(pair.complete, true, JSON.stringify(pair));
			assert.deepEqual(pair.properties.scalars, { UseOneCommand: false, IncludeHelpInContents: true });
			assert.ok(!('scalarMeta' in pair.properties));
			const partial = await read(subsystem, 'scalars.UseOneCommand', 'scalars.useOneCommand');
			assert.equal(partial.complete, false);
			assert.match(partial.incomplete.reason, /scalars\.useOneCommand/u);
			assert.deepEqual(partial.properties.scalars, { UseOneCommand: false });
			for (const path of ['scalars.ObjectBelonging', 'scalars.UseOneCommand.value', 'catalog.owners', 'scalarMeta.UseOneCommand']) {
				assert.equal((await read(subsystem, path)).status, 'skipped');
			}
			const number = await read('Document.Sale', 'document.numberLength', 'document.numberType');
			assert.deepEqual(number.properties.document, { numberLength: '11', numberType: 'STRING' });
		};
		const checkNumber = async () => {
			const expected = settings.options.numeric ? 'xs:decimal' : 'xs:string';
			const names = await sdbl.packages({ include: { semantics: { facts: ['nameProblems'] } } });
			assert.deepEqual(names.packages[0].semantics.nameProblems, []);
			if (settings.options.namesOnly) { return; }
			const result = await sdbl.packages({ include: { semantics: { facts: ['selects'] } } });
			const type = result.packages[0].semantics.selects[0].columns.details[0].valueType;
			assert.equal(type.alternatives[0]?.name, expected, JSON.stringify(type));
			const selected = await metadata.members('Document.Sale', { select: 'types', names: ['Number'] });
			const member = selected.fields[0].alternatives[0].member;
			assert.equal(member.type.alternatives[0]?.name, expected);
			assert.deepEqual(member.type.declaration, type.declaration);
		};
		if (settings.options.namesOnly) { await checkNumber(); }
		else if (settings.options.numeric) { await checkNumber(); await properties(); }
		else { await properties(); await checkNumber(); }
		return [];
	},
};
