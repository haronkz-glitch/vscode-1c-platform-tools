import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { assertDeletionManifest, assertSingleDeletion, checkedDeletion, deletionRows, deletionSnapshot, runSingleDeletion } from './rightDeletionFixture';
import { fixturePath } from '../fixtures/helpers/fixturePath';

const file = fixturePath('..', '..', '..', 'user-rules', 'right-interactive-delete.js');
const script = createRequire(__filename)(file) as RuleDefinition;
const fixture = deletionRows('Товары');
const { rows } = fixture;

suite('Code Style: right-interactive-delete', () => {
	test('Манифест загружается для Worker и только для ролей', () => {
		assertDeletionManifest(script, file);
	});

	async function run(excludeRoleNamePattern = '', excludeObjectNamePattern = '', selected = rows, incomplete = false,
		expectedReads = 1) {
		const result = await runSingleDeletion(script, 'InteractiveDelete', 'ПолныеПрава', { excludeRoleNamePattern, excludeObjectNamePattern },
			expectedReads, () => deletionSnapshot('InteractiveDelete', 'ПолныеПрава', incomplete, () => selected));
		if (!expectedReads) { assert.deepEqual(result, { status: 'skipped' }); }
		else {
			assert.ok('issues' in result);
			assert.equal(result.checkedPropertyKeys, undefined);
		}
		return result;
	}

	async function check(excludeRoleNamePattern = '', excludeObjectNamePattern = '', expectedReads = 1) {
		const result = await run(excludeRoleNamePattern, excludeObjectNamePattern, rows, false, expectedReads);
		return expectedReads ? checkedDeletion(result, false, ['d']) : [];
	}

	test('Использует только готовые строки, сохраняет локацию, происхождение и неполное покрытие', async () => {
		await assertSingleDeletion((selected, incomplete) => run('', '', selected, incomplete), fixture,
			/ПолныеПрава.*Справочник\.Товары.*\(явно\).*Снимите право/u, /ПолныеПрава.*Справочник\.Склады.*\(по умолчанию\)/u);
	});

	test('Исключает только полные совпадения, проверяет оба шаблона до чтения', async () => {
		await check('Полные.*', '', 0);
		for (const pattern of [' ', 'Права', 'полныеправа']) {
			assert.equal((await check(pattern, 'товары|Склад')).length, 2);
		}
		assert.deepEqual((await check('', 'Това|Товары')).map(issue => issue.anchor), ['b']);
		await assert.rejects(check('[', '', 0), /excludeRoleNamePattern/u);
		await assert.rejects(check('A)|(?:B', '', 0), /excludeRoleNamePattern/u);
		await assert.rejects(check('.*', '[', 0), /excludeObjectNamePattern/u);
	});
});
