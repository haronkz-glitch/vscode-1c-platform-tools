import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { assertDeletionManifest, assertSingleDeletion, deletionRows, deletionSnapshot } from './rightDeletionFixture';
import { fixturePath } from '../fixtures/helpers/fixturePath';

const file = fixturePath('..', '..', '..', 'user-rules', 'right-delete.js');
const script = createRequire(__filename)(file) as RuleDefinition;
const defaults = 'ПолныеПрава|АдминистраторСистемы|FullAccess|SystemAdministrator';
const fixture = deletionRows('AB');
const { rows } = fixture;

suite('Code Style: right-delete', () => {
	test('Манифест и настройки по умолчанию', () => {
		assertDeletionManifest(script, file);
		assert.deepEqual([script.id, script.title], ['right-delete', 'Удаление']);
		assert.deepEqual(Object.entries(script.options!).map(([key, value]) => [key, value.type, value.default]),
			[['excludeRoleNamePattern', 'string', defaults], ['excludeObjectNamePattern', 'string', '']]);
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
						return deletionSnapshot('Delete', role, incomplete, () => selected.values());
					},
				},
			} as unknown as RuleContext);
		} finally { assert.equal(reads, expectedReads); }
	}

	test('Проверяет только Delete, сохраняет подтверждённые замечания и непроверенные ключи', async () => {
		await assertSingleDeletion((selected, incomplete) => check({ selected, incomplete }), fixture,
			/Кладовщик.*Справочник\.AB.*Удаление.*\(явно\).*Снимите право/u, /Кладовщик.*Справочник\.Склады.*\(по умолчанию\)/u);
		assert.deepEqual(await check({ selected: [rows[2]] }), { issues: [], unverifiedPropertyKeys: [], unchecked: [] });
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
