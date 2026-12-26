import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { fixturePath } from '../fixtures/helpers/fixturePath';

const file = fixturePath('..', '..', '..', 'user-rules', 'right-predefined-data-deletion.js');
const script = createRequire(__filename)(file) as RuleDefinition;
const titles = {
	InteractiveDelete: 'Интерактивное удаление предопределённых данных',
	InteractiveDeleteMarked: 'Интерактивное удаление помеченных предопределённых данных',
	InteractiveSetDeletionMark: 'Интерактивная пометка удаления предопределённых данных',
	InteractiveClearDeletionMark: 'Интерактивное снятие пометки удаления предопределённых данных',
};
const checks = Object.entries(titles).map(([name, title], index) => ({
	key: 'check' + name, right: name + 'PredefinedData', title, origin: index % 2 ? 'default' : 'explicit',
}));
const defaults = Object.fromEntries(Object.entries(script.options!).map(([key, option]) => [key, option.default]));
const incompleteSource = { key: 'role-rights-source-unverified', reason: 'Состав неполный' };
const location = { uri: 'file:///Rights.xml', range: { start: { line: 2, character: 3 }, end: { line: 2, character: 4 } } };

suite('Code Style: right-predefined-data-deletion', () => {
	test('Манифест, предикаты и шесть настроек', () => {
		assert.equal(exportedRule(script, file).execution, 'worker');
		assert.deepEqual([script.id, script.title, script.version, script.minPlatformToolsVersion],
			['right-predefined-data-deletion', 'Удаление предопределённых данных', '1.1.0', '0.9.40-rev9']);
		assert.deepEqual(script.requires, ['metadata.roleRights', 'checkCancellation']);
		assert.deepEqual([script.area, script.category, script.defaultSeverity, script.defaultEnabled], ['rights', 'security', 'error', true]);
		assert.deepEqual(script.sourceKinds, ['metadata']);
		assert.deepEqual(defaults, { ...Object.fromEntries(checks.map(({ key }) => [key, true])),
			excludeRoleNamePattern: '', excludeObjectNamePattern: '' });
		for (const objectType of ['Role', 'Catalog']) {
			const target = { sourceKind: 'metadata', objectType } as RuleContext['target'];
			assert.equal(script.supportsMetadataObjectType!(objectType), objectType === 'Role');
			assert.equal(script.supportsTarget!(target), objectType === 'Role');
			assert.equal(script.supportsTarget!({ ...target, isSourceRoot: true }), false);
			assert.equal(script.supportsTarget!({ ...target, sourceKind: 'bsl' }), false);
		}
	});

	async function check(options: Record<string, string | boolean> = {}, { role = 'ПолныеПрава', excluded = false,
		unnamed = false, mode = 'normal', cancelAt = 0 } = {}) {
		const settings = { ...defaults, ...options };
		const active = checks.filter(({ key }) => settings[key]);
		let reads = 0, cancellations = 0;
		const calls: string[] = [];
		const result = await script.check({
			target: { name: unnamed ? undefined : role }, settings: { options: settings },
			checkCancellation() { if (++cancellations === cancelAt) { throw new Error('Отмена'); } },
			metadata: {
				roleRights: async (...args: unknown[]) => {
					assert.deepEqual(args, [{ names: active.map(item => item.right) }]);
					assert.ok(mode !== 'invalid');
					reads++;
					if (mode === 'error') { throw new Error('Ошибка чтения'); }
					if (mode === 'skip') { return { status: 'skipped', reason: 'Нет файла' }; }
					return {
						status: 'ready', roleName: role, incomplete: mode === 'partial' ? incompleteSource : undefined,
						*effectiveRights(right: string) {
							calls.push(right);
							const item = active.find(check => check.right === right);
							assert.ok(item, right);
							if (mode === 'empty') { return; }
							yield { name: 'AB', displayName: 'Справочник.AB', key: right, restricted: true, location,
								...(mode === 'partial' && item.origin === 'default' ? {
									value: 'unknown', origin: 'unknown', code: incompleteSource.key, reason: incompleteSource.reason,
								} : { value: mode !== 'false', origin: item.origin }) };
							if (mode === 'partial') {
								yield { name: 'Цены', key: right + '.Цены', value: 'unknown' };
								yield { name: 'Склады', key: right + '.Склады', value: 'unknown' };
							}
						},
					};
				},
			},
		} as unknown as RuleContext);
		assert.equal(reads, !active.length || (excluded && !unnamed) ? 0 : 1);
		if (excluded || !active.length || mode === 'skip') {
			assert.deepEqual(result, mode === 'skip' ? { issues: [], unchecked: [{ code: 'role-rights-unavailable', reason: 'Нет файла' }] } : { status: 'skipped' });
			assert.deepEqual(calls, []);
			return [];
		}
		assert.deepEqual(calls.sort(), active.map(item => item.right).sort());
		assert.ok('issues' in result);
		const unknown = mode === 'partial' ? active.map(item => item.right + '.Цены') : [];
		assert.deepEqual(result.unverifiedPropertyKeys, unknown);
		assert.deepEqual(result.unchecked, mode === 'partial' ? [
			{ code: incompleteSource.key, reason: incompleteSource.reason },
			{ code: 'role-right-unknown', reason: 'Не подтверждено действующее право.', propertyKeys: unknown },
		] : []);
		return result.issues;
	}

	test('Один снимок, независимые обходы, ключи и сообщения', async () => {
		for (const mode of ['normal', 'partial']) {
			for (const disabled of [undefined, ...checks.map(item => item.key)]) {
				const expected = checks.filter(item => item.key !== disabled && (mode === 'normal' || item.origin === 'explicit'));
				const issues = await check({ excludeObjectNamePattern: 'Склады', ...(disabled && { [disabled]: false }) }, { mode });
				assert.deepEqual(issues.map(issue => [issue.anchor, issue.location]), expected.map(({ right }) => [right, location]), mode + ': ' + disabled);
				for (const [index, { title, origin }] of expected.entries()) {
					assert.ok(issues[index].message.includes(title) && issues[index].message.includes(origin === 'explicit' ? '(явно)' : '(по умолчанию)'));
					assert.match(issues[index].message, /ПолныеПрава.*Справочник\.AB/u);
				}
			}
		}
		await check(Object.fromEntries(checks.map(({ key }) => [key, false])));
		for (const mode of ['false', 'empty']) { assert.deepEqual(await check({}, { mode }), []); }
	});

	test('Применяет общие исключения ко всем активным правам', async () => {
		const role = 'АдминистраторСистемы';
		await check({ excludeRoleNamePattern: role }, { role, excluded: true });
		await check({ excludeRoleNamePattern: 'Администратор.*' }, { role, excluded: true });
		await check({ excludeRoleNamePattern: role }, { role, excluded: true, unnamed: true });
		assert.equal((await check({ excludeRoleNamePattern: '' }, { role })).length, 4);
		assert.equal((await check({ excludeRoleNamePattern: 'полныеправа|Права', excludeObjectNamePattern: 'A|ab' })).length, 4);
		assert.deepEqual(await check({ excludeObjectNamePattern: 'A|AB' }), []);
	});

	test('Пропуск и ошибки до и после чтения', async () => {
		await check({}, { mode: 'skip' });
		for (const key of ['excludeRoleNamePattern', 'excludeObjectNamePattern']) {
			await assert.rejects(check({ [key]: 'A)|(?:B' }, { mode: 'invalid' }), new RegExp(key));
		}
		await assert.rejects(check({}, { mode: 'error' }), /Ошибка чтения/u);
		for (const cancelAt of [1, 2, 4]) { await assert.rejects(check({}, { cancelAt }), /Отмена/u); }
	});
});
