import * as assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { RuleContext, RuleDefinition } from '../../features/codeStyle/contracts/rule';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { fixturePath } from '../fixtures/helpers/fixturePath';

const file = fixturePath('..', '..', '..', 'user-rules', 'right-subordinate-register-update.js');
const script = createRequire(__filename)(file) as RuleDefinition;
const defaults = Object.fromEntries(Object.entries(script.options!).map(([key, option]) => [key, option.default]));
const location = { uri: 'file:///Rights.xml', range: { start: { line: 2, character: 3 }, end: { line: 2, character: 4 } } };
const documents = ['Поступление', 'Корректировка'].map(name => ({
	name, kind: 'Document', sourceKey: 'cf', targetKey: name, fullName: 'Document.' + name, displayName: 'Документ.' + name,
}));
const privileged = { posting: 'ALLOW', postInPrivilegedMode: true, unpostInPrivilegedMode: true };
const incomplete = { key: 'inventory', reason: 'Нет данных' };

suite('Code Style: right-subordinate-register-update', () => {
	test('Манифест и настройки', () => {
		assert.deepEqual([script.version, script.minPlatformToolsVersion], ['1.3.0', '0.9.40-rev19']);
		assert.equal(exportedRule(script, file).execution, 'worker');
		assert.deepEqual(script.requires, ['metadata.roleRights', 'metadata.relations', 'metadata.properties', 'checkCancellation']);
		assert.deepEqual([script.area, script.category, script.defaultSeverity, script.defaultEnabled], ['rights', 'security', 'warning', true]);
		assert.deepEqual(defaults, { checkUpdate: true, checkEdit: true, excludeObjectNamePattern: '', excludeRecorderNamePattern: '',
			excludeRoleNamePattern: 'ПолныеПрава|АдминистраторСистемы|FullAccess|SystemAdministrator' });
	});

	async function check({ kind = 'InformationRegister', role = 'Кладовщик', mode = '', options = {} as Record<string, unknown>, cancelAfterRead = false,
		supportsKinds = false } = {}) {
		const fullName = kind + '.AB';
		const calls: string[] = [], properties: string[] = [];
		let reads = 0, relations = 0;
		const result = await script.check({
			target: { name: role }, settings: { options: { ...defaults, ...options } },
			checkCancellation() { if (cancelAfterRead && relations) { throw new Error('Отмена'); } },
			metadata: {
				...(supportsKinds && { supportsRoleRightsObjectKinds: true }),
				roleRights: async (...args: unknown[]) => {
					const settings = { ...defaults, ...options };
					const names = ['Update', 'Edit'].filter(name => settings['check' + name]);
					const objectKinds = ['InformationRegister', 'AccumulationRegister', 'AccountingRegister', 'CalculationRegister'];
					assert.deepEqual(args, [{ names, ...(supportsKinds && { objectKinds }) }]);
					assert.notEqual(mode, 'invalid');
					reads++;
					return {
						status: 'ready', roleName: role, incomplete: mode === 'partial' ? incomplete : undefined,
						*effectiveRights(right: string) {
							calls.push(right);
							const origin = right === 'Update' ? 'explicit' : 'default';
							yield { kind, fullName, name: 'AB', displayName: 'Регистр.AB', key: right,
								value: mode !== 'false', restricted: true, location, origin };
							if (mode === 'partial') { yield { kind, name: 'Цены', key: right + '.Цены', value: 'unknown', reason: 'Право не подтверждено' }; }
						},
					};
				},
				relations: async (object: unknown, relation: string, direction: string) => {
					assert.deepEqual([object, relation, direction], [fullName, 'documentPostingRegisters', 'incoming']);
					relations++;
					if (mode === 'error') { throw new Error('Ошибка чтения'); }
					if (mode === 'skip') { return { status: 'skipped', reason: 'Нет регистра' }; }
					return { status: 'ready', complete: mode !== 'incomplete', objects: mode === 'empty' ? [] : documents,
						incomplete: mode === 'incomplete' ? incomplete : undefined };
				},
				properties: async (object: string | typeof documents[number]) => {
					if (typeof object === 'string') {
						assert.equal(object, fullName);
						assert.equal(kind, 'InformationRegister');
						properties.push(object);
						const writeMode = mode === 'independent' ? 'INDEPENDENT' : mode === 'unknown' ? undefined : 'RECORDER_SUBORDINATE';
						return { status: 'ready', complete: true, properties: { register: { writeMode } } };
					}
					assert.ok(documents.some(doc => doc.sourceKey === object.sourceKey && doc.targetKey === object.targetKey));
					properties.push(object.targetKey);
					const document = { ...privileged };
					if (mode === 'partialFalse') {
						return { status: 'ready', complete: false, incomplete, properties: { document: object.targetKey === documents[0].targetKey
							? { posting: 'ALLOW' } : { posting: 'ALLOW', postInPrivilegedMode: false } } };
					}
					if (object.targetKey === documents[1].targetKey) {
						if (mode === 'skipDocument') { return { status: 'skipped', reason: 'Нет документа' }; }
						if (mode === 'missing') { return { status: 'ready', complete: true, properties: { document: { posting: 'ALLOW' } } }; }
						if (mode === 'denied') { document.posting = 'DENY'; }
						if (mode === 'post') { document.postInPrivilegedMode = false; }
						if (mode === 'unpost') { document.unpostInPrivilegedMode = false; }
					}
					return { status: 'ready', complete: true, object, properties: { document } };
				},
			},
		} as unknown as RuleContext);
		if ('status' in result) {
			assert.deepEqual(result, { status: 'skipped' });
			assert.deepEqual([reads, relations, properties, calls], [0, 0, [], []]);
			return;
		}
		assert.ok('issues' in result);
		assert.equal(reads, 1);
		assert.ok(relations <= 1);
		return { calls, properties, relations, issues: result.issues, unchecked: result.unchecked, keys: [...(result.unverifiedPropertyKeys ?? [])].sort() };
	}

	test('#82: отбор по видам только на новой платформе сохраняет выдачу', async () => {
		for (const options of [{}, { checkEdit: false }, { checkUpdate: false }, { checkEdit: false, checkUpdate: false }]) {
			assert.deepEqual(await check({ mode: 'partial', options, supportsKinds: true }), await check({ mode: 'partial', options }));
		}
	});

	test('Два права используют одну проверку всех регистраторов независимо от их прав', async () => {
		const result = await check({ mode: 'partial' });
		assert.ok(result);
		assert.deepEqual(result.calls.sort(), ['Edit', 'Update']);
		assert.deepEqual(result.keys, ['Edit.Цены', 'Update.Цены']);
		const expectedUnchecked = (rights: readonly string[]) => [
			{ code: 'inventory', reason: 'Нет данных' },
			...rights.map(right => ({ code: 'register-right-unknown', reason: 'Право не подтверждено', propertyKeys: [right + '.Цены'] })),
		];
		assert.deepEqual(result.unchecked, expectedUnchecked(['Update', 'Edit']));
		for (const right of ['Edit', 'Update']) {
			const other = right === 'Edit' ? 'Update' : 'Edit';
			const single = await check({ mode: 'partial', options: { ['check' + right]: false } });
			assert.deepEqual(single?.unchecked, expectedUnchecked([other]));
		}
		assert.equal(result.relations, 1);
		assert.deepEqual(result.properties.sort(), ['InformationRegister.AB', 'Корректировка', 'Поступление']);
		assert.equal(result.issues.length, 2);
		for (const issue of result.issues) {
			assert.deepEqual(issue.location, location);
			assert.match(issue.message, issue.anchor === 'Update' ? /Кладовщик.*Регистр\.AB.*Изменение.*явно/u
				: /Кладовщик.*Регистр\.AB.*Редактирование.*по умолчанию/u);
		}
		for (const kind of ['AccumulationRegister', 'AccountingRegister', 'CalculationRegister']) {
			for (const right of ['Edit', 'Update']) {
				const one = await check({ kind, options: { ['check' + right]: false } });
				const other = right === 'Edit' ? 'Update' : 'Edit';
				assert.deepEqual(one?.calls, [other]);
				assert.deepEqual(one?.issues.map(issue => issue.anchor), [other]);
			}
		}
	});

	test('Различает отсутствие нарушения и непроверенные права', async () => {
		for (const mode of ['post', 'unpost', 'partialFalse', 'independent', 'unknown', 'skip', 'empty', 'incomplete', 'missing', 'denied', 'skipDocument']) {
			const result = await check({ mode });
			assert.deepEqual(result?.issues, [], mode);
			assert.deepEqual(result?.keys, ['post', 'unpost', 'partialFalse', 'independent'].includes(mode) ? []
				: ['Edit', 'Update'], mode);
			if (mode === 'independent' || mode === 'unknown') { assert.equal(result?.relations, 0); }
		}
	});

	test('Исключает весь регистр и не запрашивает лишние данные', async () => {
		assert.equal(await check({ role: 'ПолныеПрава' }), undefined);
		assert.equal(await check({ options: { excludeRoleNamePattern: 'Клад.*' } }), undefined);
		assert.equal(await check({ options: { checkEdit: false, checkUpdate: false } }), undefined);
		assert.equal((await check({ role: 'ПолныеПрава', options: { excludeRoleNamePattern: '' } }))?.issues.length, 2);
		assert.deepEqual((await check({ options: { excludeRecorderNamePattern: 'Корректировка.*' } }))?.issues, []);
		for (const scenario of [{ mode: 'false' }, { kind: 'Catalog' }, { options: { excludeObjectNamePattern: 'A|AB' } }]) {
			const result = await check(scenario);
			assert.deepEqual([result?.issues, result?.relations, result?.properties], [[], 0, []]);
		}
		for (const key of ['excludeRoleNamePattern', 'excludeObjectNamePattern', 'excludeRecorderNamePattern']) {
			await assert.rejects(check({ mode: 'invalid', options: { [key]: 'A)|(?:B' } }), new RegExp(key));
		}
		await assert.rejects(check({ mode: 'error' }), /Ошибка чтения/u);
		await assert.rejects(check({ cancelAfterRead: true }), /Отмена/u);
	});
});
