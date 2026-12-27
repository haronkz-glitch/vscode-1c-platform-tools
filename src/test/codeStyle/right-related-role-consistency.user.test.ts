import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { fixturePath } from '../fixtures/helpers/fixturePath';

const file = fixturePath('..', '..', '..', 'user-rules', 'right-related-role-consistency.js');
const script = createRequire(__filename)(file) as RuleDefinition;
const role = (name: string, sourceKey = 'cf', targetKey = name) => ({
	name, sourceKey, targetKey, kind: 'Role', fullName: 'Role.' + name, displayName: 'Роль.' + name, uri: 'file:///' + name,
});
const read = role('ReadGoods'), edit = role('EditGoods'), add = role('AddEditGoods');
const location = (name: string) => {
	const start = { line: 0, character: 0 };
	return { uri: 'file:///' + name + '/Rights.xml', range: { start, end: start } };
};
const goods = { kind: 'Catalog', name: 'Goods', fullName: 'Catalog.Goods', displayName: 'Справочник.Goods' };
const sale = { kind: 'Document', name: 'Sale', fullName: 'Document.Sale', displayName: 'Документ.Sale' };
type Value = boolean | 'unknown' | undefined;
type Row = [typeof goods, string, Value, Value];
const incomplete = { key: 'partial', reason: 'Неполный состав' };

async function run(target = edit, objects = [read, edit], younger?: typeof read, mode = '', rows: Row[] = [],
	seniorReads: string[] = [], point = false) {
	const calls: unknown[][] = [];
	const rights = (name: string, junior: boolean) => ({
		status: 'ready', roleName: name, rightsUri: location(name).uri, objects: [goods, sale],
		complete: mode !== 'partial', incomplete: mode === 'partial' ? incomplete : undefined,
		rightsByKind: mode === 'noCatalog' ? {} : { Catalog: ['Read', 'Delete'], Document: ['Read', 'Post'] },
		effectiveRights(right: string) {
			if (!junior) {
				assert.ok(!point, 'Полный обход старшей роли');
				seniorReads.push(right);
			}
			return entries(name, junior, right);
		},
		effectiveRight: point && !junior ? (fullName: string, right: string) => {
			seniorReads.push(fullName + '/' + right);
			return entries(name, false, right).find(entry => entry.fullName === fullName);
		} : undefined,
	});
	function entries(name: string, junior: boolean, right: string) {
		return rows.flatMap(([object, action, a, b]) => {
			const value = junior ? a : b;
			if (right !== action || value === undefined) { return []; }
			return [{ ...object, key: object.name + '/' + right, location: location(name), value, restricted: true,
				origin: value === 'unknown' ? 'unknown' : junior ? 'default' : 'explicit' }];
		});
	}
	const result = await script.check({
		target: { ...target, sourceKind: 'metadata', objectType: 'Role' },
		checkCancellation() {
			if (mode === 'cancel' + calls.length) { throw new Error(mode); }
		},
		metadata: {
			async list(kind: string) {
				calls.push([kind]);
				if (mode === 'skipList') { return { status: 'skipped', reason: 'Нет данных' }; }
				return { status: 'ready', objects, complete: mode !== 'partial', incomplete: mode === 'partial' ? incomplete : undefined };
			},
			async roleRights(...args: (typeof read)[]) {
				calls.push(args);
				if (mode === 'error') { throw new Error('Ошибка чтения'); }
				if (mode === 'skipRights' && args.length) { return { status: 'skipped', reason: 'Нет данных' }; }
				return rights((args[0] ?? target).name, !!args.length);
			},
		},
	} as unknown as RuleContext);
	assert.deepEqual(calls[0], ['Role']);
	assert.deepEqual(calls.slice(1), younger ? [[], [younger]] : []);
	return result;
}

suite('Code Style: right-related-role-consistency', () => {
	test('Манифест и применимость к старшим ролям', () => {
		assert.equal(exportedRule(script, file).execution, 'worker');
		assert.deepEqual([script.id, script.title, script.version, script.minPlatformToolsVersion, script.apiVersion],
			['right-related-role-consistency', 'Согласованность прав связанных ролей', '1.2.0', '0.9.40-rev23', 3]);
		assert.deepEqual([script.area, script.category, script.defaultSeverity, script.defaultEnabled], ['rights', 'security', 'error', true]);
		assert.deepEqual(script.requires, ['metadata.list', 'metadata.roleRights', 'checkCancellation']);
		assert.deepEqual(script.sourceKinds, ['metadata']);
		assert.equal(Object.keys(script.options ?? {}).length, 0);
		for (const name of ['EditGoods', 'AddEditGoods', 'ИзменениеТ', 'ДобавлениеИзменениеТ', 'Edit', 'ReadGoods', 'editGoods', 'ДобавлениеИзменение']) {
			const target = { sourceKind: 'metadata', objectType: 'Role', name } as RuleContext['target'];
			assert.equal(script.supportsTarget!(target), ['EditGoods', 'AddEditGoods', 'ИзменениеТ', 'ДобавлениеИзменениеТ'].includes(name));
			assert.equal(script.supportsTarget!({ ...target, isSourceRoot: true }), false);
			assert.equal(script.supportsTarget!({ ...target, sourceKind: 'bsl' }), false);
			assert.equal(script.supportsTarget!({ ...target, objectType: 'Catalog' }), false);
		}
	});

	test('Выбирает ближайшую пару с точным остатком и общим источником', async () => {
		const ru = role('ЧтениеТоваров'), ruEdit = role('ИзменениеТоваров'), ruAdd = role('ДобавлениеИзменениеТоваров');
		for (const [target, younger, objects] of [
			[edit, read, [read, edit, add]], [add, edit, [add, read, edit]], [add, read, [read, add]],
			[edit, read, [edit, read]], [add, edit, [edit, add]], [ruEdit, ru, [ru, ruEdit]], [ruAdd, ruEdit, [ru, ruEdit, ruAdd]],
		] as const) {
			const result = await run(target, [...objects], younger);
			assert.ok('issues' in result);
			assert.deepEqual(result.issues, []);
			assert.deepEqual(result.unverifiedPropertyKeys, []);
			assert.ok(!result.unchecked?.length);
		}
		for (const objects of [[edit], [edit, role('ЧтениеGoods'), role('readGoods'), role('Readgoods'), role('ReadGoodsX'),
			role('ReadGoods', 'cfe'), role('Read')]]) {
			const result = await run(edit, objects);
			assert.deepEqual('issues' in result ? result.issues : result, []);
		}
		assert.deepEqual(await run(add, [read, add], undefined, 'partial'), { issues: [], unchecked: [{ code: 'partial', reason: 'Неполный состав' }] });
		assert.deepEqual(await run(edit, [read, edit, role(read.name, 'cf', 'duplicate')]), {
			issues: [], unchecked: [{ code: 'related-role-ambiguous', reason: 'Не подтверждена однозначная связанная роль.' }],
		});
	});

	test('Сравнивает выдачу по ключу и сохраняет только подтверждённые замечания', async () => {
		const result = await run(edit, [read, edit], read, 'partial', [
			[goods, 'Delete', true, false], [sale, 'Post', true, false], [goods, 'Read', 'unknown', false], [sale, 'Read', true, undefined],
		]);
		assert.ok('issues' in result);
		assert.deepEqual(result.issues.map(issue => issue.anchor), ['Goods/Delete', 'Sale/Post']);
		assert.deepEqual(result.unverifiedPropertyKeys, ['Goods/Read', 'Sale/Read']);
		for (const issue of result.issues) {
			assert.deepEqual(issue.location, location(edit.name));
			for (const text of [edit.name, read.name, ...issue.anchor!.split('/')]) { assert.ok(issue.message.includes(text), issue.message); }
		}
		assert.deepEqual(await run(edit, [read, edit], read, '', [
			[goods, 'Delete', true, true], [sale, 'Post', false, false], [goods, 'Read', 'unknown', true], [sale, 'Read', false, undefined],
		]), { issues: [], unverifiedPropertyKeys: [], unchecked: [] });
		const unknown = await run(edit, [read, edit], read, 'noCatalog');
		assert.ok('issues' in unknown && unknown.unverifiedPropertyKeys?.length && !unknown.issues.length);
	});

	test('Не перебирает старшую роль для снятых прав, остальные сравнивает один раз по порядку', async () => {
		const seniorReads: string[] = [];
		const rows: Row[] = [
			[goods, 'Read', true, false], [sale, 'Read', true, false],
			[goods, 'Delete', false, true], [sale, 'Post', 'unknown', false],
		];
		const result = await run(edit, [read, edit], read, '', rows, seniorReads);
		assert.deepEqual(seniorReads, ['Read', 'Post']);
		const requests: string[] = [];
		assert.deepEqual(await run(edit, [read, edit], read, '', rows, requests, true), result);
		assert.deepEqual(requests, ['Catalog.Goods/Read', 'Document.Sale/Read', 'Document.Sale/Post']);
		for (const point of [true, false]) {
			const skipped: string[] = [];
			await run(edit, [read, edit], read, '', [[goods, 'Read', false, true]], skipped, point);
			assert.deepEqual(skipped, []);
		}
		assert.ok('issues' in result);
		assert.deepEqual(result.issues.map(issue => issue.anchor), ['Goods/Read', 'Sale/Read']);
		assert.deepEqual(result.unverifiedPropertyKeys, ['Sale/Post']);
	});

	test('Пропуски, ошибка и отмена до и после ожиданий', async () => {
		assert.deepEqual(await run(edit, [read, edit], undefined, 'skipList'), { issues: [], unchecked: [{ code: 'role-inventory-unavailable', reason: 'Нет данных' }] });
		assert.deepEqual(await run(edit, [read, edit], read, 'skipRights'), { issues: [], unchecked: [{ code: 'role-rights-unavailable', reason: 'Нет данных' }] });
		await assert.rejects(run(edit, [read, edit], read, 'error'), /Ошибка чтения/);
		for (const mode of ['cancel0', 'cancel1', 'cancel2', 'cancel3']) {
			await assert.rejects(run(edit, [read, edit], read, mode), new RegExp(mode));
		}
	});
});
