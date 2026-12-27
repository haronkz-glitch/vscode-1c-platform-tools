'use strict';
const assert = require('node:assert/strict');

const names = type => type.alternatives.map(alternative => alternative.name).sort();

async function storedStrings({ metadata }) {
	const owner = await metadata.owner();
	assert.equal(owner.status, 'ready');
	assert.equal(owner.object.fullName, 'Document.Поставка');
	const direct = await metadata.members(owner.object);
	assert.equal(direct.status, 'ready');
	const list = await metadata.list('Document');
	assert.equal(list.status, 'ready');
	assert.deepEqual(await metadata.members(list.objects.find(object => object.targetKey === owner.object.targetKey)), direct);
	return direct.members.filter(member => member.kind === 'attribute' && member.type.alternatives.some(alt => alt.name === 'xs:string'))
		.map(member => [member.name, member.type.declaration.stringQualifiers?.length]);
}

function projections(pkg) {
	const temp = pkg.tempTables[0];
	assert.ok(temp);
	const [column] = temp.columns.details;
	assert.equal(column.name, 'Основание');
	const link = pkg.memberAccesses.find(access => access.basis.path.at(-1) === 'Основание');
	assert.ok(link);
	assert.ok(link.basis.origins.some(origin => origin.tempTableStateId === temp.id));
	assert.ok(Object.isFrozen(column.origins));
	return column.origins.map(origin => names(origin.type));
}

function operands(pkg) {
	const scope = pkg.scopes.find(scope => scope.where);
	assert.ok(scope);
	const condition = scope.where;
	const comparison = condition.expression.right;
	assert.equal(comparison.kind, 'binary');
	const left = condition.operands.find(item => item.expression === comparison.left)?.binding;
	const right = condition.operands.find(item => item.expression === comparison.right)?.binding;
	assert.ok(left && right);
	return [names(left.type), names(left.allowedType), names(right.type), names(right.allowedType)];
}

module.exports = {
	apiVersion: 3,
	id: 'test-issue50-consumer',
	version: '1.0.0',
	minPlatformToolsVersion: '0.9.40-rev19',
	title: 'Потребитель фактов Code Style',
	description: 'Проверка публичного контракта',
	documentation: 'Тестовые данные',
	changes: 'Тестовые данные',
	area: 'queries',
	category: 'reliability',
	defaultEnabled: true,
	defaultSeverity: 'warning',
	sourceKinds: ['bsl'],
	requires: ['metadata.owner', 'metadata.members', 'metadata.list', 'sdbl.packages', 'checkCancellation'],
	async check(context) {
		const { probe, expected } = context.settings.options;
		if (probe === 'stored') {
			assert.deepEqual(await storedStrings(context), [['Организация', 30]]);
			return [];
		}
		const queries = await context.sdbl.packages({ include: { summary: true } });
		const first = await context.sdbl.packages({ include: { semantics: { metadata: true } } });
		const cached = await context.sdbl.packages({ include: { semantics: { metadata: true } } });
		const plain = await context.sdbl.packages({ include: { semantics: { facts: [] } } });
		assert.equal(first.status, 'ready');
		assert.strictEqual(first, cached);
		for (const result of [first, plain]) {
			assert.equal(Object.hasOwn(result, 'model'), false);
			assert.equal(Object.hasOwn(result.packages[0], 'package'), false);
			assert.strictEqual(result.packages[0].range, queries.packages[0].range);
		}
		assert.equal(plain.metadataMode, undefined);
		assert.ok(Object.isFrozen(first.packages));
		const pkg = first.packages[0].semantics;
		if (probe === 'projections') {
			assert.deepEqual(projections(pkg), [['cfg:CatalogRef.Номенклатура'], ['cfg:CatalogRef.Контрагенты']]);
		} else if (probe === 'operands') {
			assert.deepEqual(operands(pkg), [['cfg:CatalogRef.Контрагенты', 'cfg:CatalogRef.Номенклатура'],
				['cfg:CatalogRef.Контрагенты'], ['cfg:CatalogRef.Контрагенты'], ['cfg:CatalogRef.Контрагенты']]);
		} else {
			const result = pkg.memberAccesses.map(access => [access.name.text, names(access.potentialType), access.potentialType.complete]);
			assert.deepEqual(result, JSON.parse(expected));
		}
		return [];
	},
};
