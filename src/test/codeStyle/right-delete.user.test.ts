import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { EffectiveRoleRight } from '../../features/codeStyle/core/metadata/roleRights';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { fixturePath } from '../fixtures/helpers/fixturePath';

const file = fixturePath('..', '..', '..', 'user-rules', 'right-delete.js');
const script = createRequire(__filename)(file) as RuleDefinition;
const defaults = 'ПолныеПрава|АдминистраторСистемы|FullAccess|SystemAdministrator';
const location = { uri: 'file:///Rights.xml', range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } } };
type FixtureRow = Pick<EffectiveRoleRight, 'name' | 'key' | 'value'> & Partial<EffectiveRoleRight>;
const rows: FixtureRow[] = [
	{ name: 'AB', displayName: 'Справочник.AB', key: 'a', value: true, origin: 'explicit', restricted: true, location },
	{ name: 'Склады', displayName: 'Справочник.Склады', key: 'b', value: true, origin: 'default', location },
	{ name: 'Заказы', key: 'c', value: false },
	{ name: 'Цены', key: 'd', value: 'unknown' },
];
const incompleteSource = { key: 'role-rights-source-unverified', reason: 'Состав неполный' };
const partialRows = rows.map<FixtureRow>(row => row.key === 'b'
	? { ...row, value: 'unknown', origin: 'unknown', code: incompleteSource.key, reason: incompleteSource.reason } : row);

suite('Code Style: right-delete', () => {
	test('Манифест и настройки по умолчанию', () => {
		assert.equal(exportedRule(script, file).execution, 'worker');
		assert.deepEqual([script.id, script.title, script.version, script.minPlatformToolsVersion],
			['right-delete', 'Удаление', '1.1.0', '0.9.40-rev9']);
		assert.deepEqual(script.requires, ['metadata.roleRights', 'checkCancellation']);
		assert.deepEqual([script.area, script.category, script.defaultSeverity, script.defaultEnabled], ['rights', 'security', 'error', true]);
		assert.deepEqual(script.sourceKinds, ['metadata']);
		assert.deepEqual(Object.entries(script.options!).map(([key, value]) => [key, value.type, value.default]),
			[['excludeRoleNamePattern', 'string', defaults], ['excludeObjectNamePattern', 'string', '']]);
		for (const objectType of ['Role', 'Catalog']) {
			const target = { sourceKind: 'metadata', objectType } as RuleContext['target'];
			assert.equal(script.supportsMetadataObjectType!(objectType), objectType === 'Role');
			assert.equal(script.supportsTarget!(target), objectType === 'Role');
			assert.equal(script.supportsTarget!({ ...target, isSourceRoot: true }), false);
			assert.equal(script.supportsTarget!({ ...target, sourceKind: 'bsl' }), false);
		}
	});

	async function check({ role = 'Кладовщик', excludeRoleNamePattern = defaults, excludeObjectNamePattern = '',
		selected = rows, incomplete = false, expectedReads = 1, unnamed = false, skip = false, error = false, cancelAt = 0 } = {}) {
		let reads = 0, checks = 0;
		try {
			return await script.check({
				target: { name: unnamed ? undefined : role }, settings: { options: { excludeRoleNamePattern, excludeObjectNamePattern } },
				checkCancellation() { if (++checks === cancelAt) { throw new Error('Отмена'); } },
				metadata: {
					roleRights: async (...args: unknown[]) => {
						assert.deepEqual(args, [{ names: ['Delete'] }]);
						reads++;
						if (error) { throw new Error('Ошибка чтения'); }
						if (skip) { return { status: 'skipped', reason: 'Нет файла' }; }
						return new Proxy({
							status: 'ready', roleName: role, incomplete: incomplete ? incompleteSource : undefined,
							effectiveRights(name: string) {
								assert.equal(name, 'Delete');
								return selected.values();
							},
						}, { get(target, key) {
							assert.ok(key === 'then' || Object.hasOwn(target, key), String(key));
							return Reflect.get(target, key);
						} });
					},
				},
			} as unknown as RuleContext);
		} finally { assert.equal(reads, expectedReads); }
	}

	test('Проверяет только Delete, сохраняет подтверждённые замечания и непроверенные ключи', async () => {
		const result = await check();
		assert.ok('issues' in result);
		assert.deepEqual(result.issues.map(issue => [issue.anchor, issue.location]), [['a', location], ['b', location]]);
		assert.match(result.issues[0].message, /Кладовщик.*Справочник\.AB.*Удаление.*\(явно\).*Снимите право/u);
		assert.match(result.issues[1].message, /Кладовщик.*Справочник\.Склады.*\(по умолчанию\)/u);
		assert.deepEqual(result.unverifiedPropertyKeys, ['d']);
		const unknown = { code: 'role-right-unknown', reason: 'Не подтверждено действующее право.', propertyKeys: ['d'] };
		assert.deepEqual(result.unchecked, [unknown]);
		const partial = await check({ selected: partialRows, incomplete: true });
		assert.ok('issues' in partial);
		assert.deepEqual(partial.issues.map(issue => [issue.anchor, issue.location]), [['a', location]]);
		assert.match(partial.issues[0].message, /Кладовщик.*Справочник\.AB.*Удаление.*\(явно\).*Снимите право/u);
		assert.deepEqual(partial.unverifiedPropertyKeys, ['d']);
		assert.deepEqual(partial.unchecked, [{ code: incompleteSource.key, reason: incompleteSource.reason }, unknown]);
		assert.deepEqual(await check({ selected: [], incomplete: true }), { issues: [], unverifiedPropertyKeys: [], unchecked: [{ code: incompleteSource.key, reason: incompleteSource.reason }] });
		for (const selected of [[], [rows[2]]]) {
			assert.deepEqual(await check({ selected }), { issues: [], unverifiedPropertyKeys: [], unchecked: [] });
		}
	});

	test('Использует текущие исключения и полное совпадение коротких имён', async () => {
		const skipped = { status: 'skipped' };
		for (const role of defaults.split('|')) {
			assert.deepEqual(await check({ role, expectedReads: 0 }), skipped);
		}
		assert.deepEqual(await check({ role: 'FullAccess', unnamed: true }), skipped);
		assert.deepEqual(await check({ excludeRoleNamePattern: defaults + '|Кладовщик', expectedReads: 0 }), skipped);
		for (const options of [{ role: 'ПолныеПраваДополнительные' }, { role: 'fullaccess' }, { excludeRoleNamePattern: '' },
			{ role: 'ПолныеПрава', excludeRoleNamePattern: '' }, { role: 'FullAccess', excludeRoleNamePattern: '  ' }]) {
			const result = await check({ ...options, excludeObjectNamePattern: 'ab|Склад' });
			assert.ok('issues' in result && result.issues.length === 2);
		}
		const result = await check({ excludeObjectNamePattern: 'A|AB|Цены' });
		assert.ok('issues' in result);
		assert.deepEqual(result.issues.map(issue => issue.anchor), ['b']);
		assert.deepEqual(result.unverifiedPropertyKeys, []);
	});

	test('Не маскирует пропуск, ошибки шаблонов, чтения и отмену', async () => {
		assert.deepEqual(await check({ skip: true }), { issues: [], unchecked: [{ code: 'role-rights-unavailable', reason: 'Нет файла' }] });
		await assert.rejects(check({ excludeRoleNamePattern: 'A)|(?:B', expectedReads: 0 }), /excludeRoleNamePattern/u);
		await assert.rejects(check({ role: 'FullAccess', excludeObjectNamePattern: '[', expectedReads: 0 }), /excludeObjectNamePattern/u);
		await assert.rejects(check({ error: true }), /Ошибка чтения/u);
		for (const cancelAt of [1, 2, 3]) {
			await assert.rejects(check({ cancelAt, expectedReads: cancelAt === 1 ? 0 : 1 }), /Отмена/u);
		}
	});
});
