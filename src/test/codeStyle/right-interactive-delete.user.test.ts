import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import type { EffectiveRoleRight } from '../../features/codeStyle/core/metadata/roleRights';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { fixturePath } from '../fixtures/helpers/fixturePath';

const file = fixturePath('..', '..', '..', 'user-rules', 'right-interactive-delete.js');
const script = createRequire(__filename)(file) as RuleDefinition;
const location = { uri: 'file:///Rights.xml', range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } } };
type FixtureRow = Pick<EffectiveRoleRight, 'name' | 'key' | 'value'> & Partial<EffectiveRoleRight>;
const rows: FixtureRow[] = [
	{ name: 'Товары', displayName: 'Справочник.Товары', key: 'a', value: true, origin: 'explicit', restricted: true, location },
	{ name: 'Склады', displayName: 'Справочник.Склады', key: 'b', value: true, origin: 'default', location },
	{ name: 'Заказы', key: 'c', value: false },
	{ name: 'Цены', key: 'd', value: 'unknown' },
];
const incompleteSource = { key: 'role-rights-source-unverified', reason: 'Состав неполный' };
const partialRows = rows.map<FixtureRow>(row => row.key === 'b'
	? { ...row, value: 'unknown', origin: 'unknown', code: incompleteSource.key, reason: incompleteSource.reason } : row);

suite('Code Style: right-interactive-delete', () => {
	test('Манифест загружается для Worker и только для ролей', () => {
		assert.deepEqual([script.version, script.minPlatformToolsVersion], ['1.1.0', '0.9.40-rev9']);
		assert.equal(exportedRule(script, file).execution, 'worker');
		assert.deepEqual(script.requires, ['metadata.roleRights', 'checkCancellation']);
		assert.deepEqual([script.area, script.category, script.defaultSeverity, script.defaultEnabled], ['rights', 'security', 'error', true]);
		assert.deepEqual(script.sourceKinds, ['metadata']);
		for (const objectType of ['Role', 'Catalog']) {
			const target = { sourceKind: 'metadata', objectType } as RuleContext['target'];
			assert.equal(script.supportsMetadataObjectType!(objectType), objectType === 'Role');
			assert.equal(script.supportsTarget!(target), objectType === 'Role');
			assert.equal(script.supportsTarget!({ ...target, isSourceRoot: true }), false);
			assert.equal(script.supportsTarget!({ ...target, sourceKind: 'bsl' }), false);
		}
	});

	async function check(excludeRoleNamePattern = '', excludeObjectNamePattern = '', selected = rows, incomplete = false,
		expectedReads = 1) {
		let reads = 0;
		const result = await script.check({
			target: { name: 'ПолныеПрава' }, settings: { options: { excludeRoleNamePattern, excludeObjectNamePattern } },
			checkCancellation() {},
			metadata: {
				roleRights: async (...args: unknown[]) => {
					assert.deepEqual(args, [{ names: ['InteractiveDelete'] }]);
					reads++;
					return new Proxy({
						status: 'ready', roleName: 'ПолныеПрава', incomplete: incomplete ? incompleteSource : undefined,
						effectiveRights(name: string) {
							assert.equal(name, 'InteractiveDelete');
							return selected;
						},
					}, { get(target, key) {
						assert.ok(key === 'then' || Object.hasOwn(target, key), 'Чтение исходных данных: ' + String(key));
						return Reflect.get(target, key);
					} });
				},
			},
		} as unknown as RuleContext);
		assert.equal(reads, expectedReads);
		if (!expectedReads) { assert.deepEqual(result, { status: 'skipped' }); return []; }
		assert.ok('issues' in result);
		const unknown = selected.some(row => row.key === 'd') ? ['d'] : [];
		assert.deepEqual(result.unverifiedPropertyKeys, unknown);
		assert.deepEqual(result.unchecked, [
			...(incomplete ? [{ code: incompleteSource.key, reason: incompleteSource.reason }] : []),
			...(unknown.length ? [{ code: 'role-right-unknown', reason: 'Не подтверждено действующее право.', propertyKeys: unknown }] : []),
		]);
		assert.equal(result.checkedPropertyKeys, undefined);
		return result.issues;
	}

	test('Использует только готовые строки, сохраняет локацию, происхождение и неполное покрытие', async () => {
		const issues = await check();
		assert.deepEqual(issues.map(issue => [issue.anchor, issue.location]), [['a', location], ['b', location]]);
		assert.match(issues[0].message, /ПолныеПрава.*Справочник\.Товары.*\(явно\).*Снимите право/u);
		assert.match(issues[1].message, /ПолныеПрава.*Справочник\.Склады.*\(по умолчанию\)/u);
		const partial = await check('', '', partialRows, true);
		assert.deepEqual(partial.map(issue => [issue.anchor, issue.location]), [['a', location]]);
		assert.match(partial[0].message, /ПолныеПрава.*Справочник\.Товары.*\(явно\).*Снимите право/u);
		assert.deepEqual(await check('', '', [], true), []);
		assert.deepEqual(await check('', '', []), []);
	});

	test('Исключает только полные совпадения, проверяет оба шаблона до чтения', async () => {
		await check('Полные.*', '', rows, false, 0);
		for (const pattern of [' ', 'Права', 'полныеправа']) {
			assert.equal((await check(pattern, 'товары|Склад')).length, 2);
		}
		assert.deepEqual((await check('', 'Това|Товары')).map(issue => issue.anchor), ['b']);
		await assert.rejects(check('[', ''), /excludeRoleNamePattern/u);
		await assert.rejects(check('A)|(?:B'), /excludeRoleNamePattern/u);
		await assert.rejects(check('.*', '['), /excludeObjectNamePattern/u);
	});
});
