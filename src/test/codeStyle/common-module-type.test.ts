import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { CodeStyleEngine } from '../../features/codeStyle/execution/engine';
import { targetKeyOf } from '../../features/codeStyle/core/identity';
import { persistedVersion } from '../../features/codeStyle/core/sourceVersion';
import type { ConfigurationProperties, MetadataProperties, TargetDescriptor } from '../../features/codeStyle/contracts/targets';
import type { RuleContext } from '../../features/codeStyle/contracts/rule';
import type { SourceProvider } from '../../features/codeStyle/contracts/sourceProvider';
import { commonModuleTypeRule } from '../../features/codeStyle/rules/metadata/common-module-type.check';
import { fileUri, sourceRoots } from '../../features/codeStyle/sources/project/projectSource';
import { unusedContextMethods, effective, environment, token, type Environment } from './helpers';
import { ruleCancellation } from './ruleCancellation';

const propertyKeys = [
	'clientManagedApplication', 'clientOrdinaryApplication', 'server', 'serverCall',
	'externalConnection', 'global', 'privileged', 'returnValuesReuse',
] as const;
const checkedKeys = propertyKeys.map((key) => `commonModule.${key}`);
const mobileKeys = checkedKeys.filter((key) => key !== 'commonModule.externalConnection' && key !== 'commonModule.privileged');

// Flag order follows the specification: M, O, S, C, E, G, P, then R.
const profiles = [
	['SERVER', '', '', '0110100N'],
	['CLIENT', 'Клиент', 'Client', '1100000N'],
	['CLIENT_SERVER', 'КлиентСервер', 'ClientServer', '1110100N'],
	['SERVER_CALL', 'ВызовСервера', 'ServerCall', '0011000N'],
	['SERVER_CALL_CACHED', 'ВызовСервераПовтИсп', 'ServerCallCached', '0011000T'],
	['CLIENT_GLOBAL', 'Глобальный', 'Global', '1100010N'],
	['SERVER_GLOBAL', 'СерверГлобальный', 'ServerGlobal', '0110110N'],
	['CLIENT_CACHED', 'КлиентПовтИсп', 'ClientCached', '1100000T'],
	['SERVER_CACHED', 'ПовтИсп', 'Cached', '0110100T'],
	['SERVER_FULL_ACCESS', 'ПолныеПрава', 'FullAccess', '0010001N'],
	['SERVER_OVERRIDABLE', 'Переопределяемый', 'Overridable', '0110100N'],
	['CLIENT_OVERRIDABLE', 'КлиентПереопределяемый', 'ClientOverridable', '1100000N'],
	['SERVER_LOCALIZATION', 'Локализация', 'Localization', '0110100N'],
	['CLIENT_LOCALIZATION', 'КлиентЛокализация', 'ClientLocalization', '1100000N'],
] as const;

function flags(values: string): Record<string, unknown> {
	return Object.fromEntries(propertyKeys.map((key, index) => [
		key, key === 'returnValuesReuse' ? (values[index] === 'T' ? 'DURING_SESSION' : 'DONT_USE') : values[index] === '1',
	]));
}

function context(
	module: Readonly<Record<string, unknown>>,
	name: string,
	configuration: ConfigurationProperties = { usePurposes: [] },
	target: Partial<TargetDescriptor> = {},
): RuleContext {
	const uri = 'file:///CommonModules/Test.xml';
	return {
		...unusedContextMethods,
		project: {} as RuleContext['project'],
		target: {
			projectKey: 'test', sourceKey: 'test-source', targetKey: 'test-target', sourceKind: 'metadata',
			format: 'designer', uri, sourceRoot: '/', objectType: 'CommonModule', name: 'ИмяИзДерева', ...target,
		},
		settings: effective, ...ruleCancellation(token), sourceVersion: '1',
		analyzeBsl: async () => assert.fail('Запрошен анализ BSL для метаданных'),
		analyzeBslNames: async () => assert.fail('Не запрошен анализ имён'),
		analyzeBslCalls: async () => assert.fail('Неожиданный запрос вызовов BSL'),
		analyzeBslFlow: async () => assert.fail('Неожиданный запрос BSL flow'),
		analyzeBslLayout: async () => assert.fail('Неожиданный запрос разметки BSL'),
		analyzeWords: async () => assert.fail('Не запрошен словарь'),
		analyzeQueries: async () => assert.fail('Запрошен анализ запросов для метаданных'),
		analyzeQuerySemantics: async () => assert.fail('Запрошен семантический анализ запросов для метаданных'),
		read: async () => ({ kind: 'metadata', uri, version: '1', dto: { kind: 'commonModule', internalName: name, commonModule: module } }),
		readConfiguration: async () => configuration,
		readRelated: async () => assert.fail('Чтение постороннего файла'),
	};
}

async function check(input: RuleContext) {
	const result = await commonModuleTypeRule.check(input);
	assert.ok('issues' in result);
	return result;
}

suite('Code Style: common-module-type', () => {
	test('Объявляет настройки правила и проверяет только общие модули', async () => {
		const rule = commonModuleTypeRule;
		assert.strictEqual(rule.title, 'Некорректный тип общего модуля');
		assert.strictEqual(rule.area, 'metadata');
		assert.strictEqual(rule.category, 'metadata');
		assert.deepStrictEqual(rule.sourceKinds, ['metadata']);
		assert.deepStrictEqual(rule.requires, ['read', 'readConfiguration', 'checkCancellation']);
		assert.strictEqual(rule.defaultEnabled, true);
		assert.strictEqual(rule.defaultSeverity, 'error');
		assert.strictEqual(rule.options, undefined);
		assert.strictEqual(rule.fix, undefined);
		for (const target of [
			{ sourceKind: 'bsl' }, { isSourceRoot: true }, { objectType: 'Catalog' }, { objectBelonging: 'Adopted' },
		] as const) {
			const input = context({}, 'Test', undefined, target);
			assert.strictEqual(rule.supportsTarget?.(input.target), false);
			assert.deepStrictEqual(await rule.check({
				...input, read: async () => assert.fail('Пропущенная цель не читается'),
			}), { status: 'skipped' });
		}
		for (const objectType of ['CommonModule', 'commonModule', 'CommonModules']) {
			assert.strictEqual(rule.supportsTarget?.(context({}, 'Test', undefined, { objectType }).target), true);
		}
		const adopted = context({ objectBelonging: 'ADOPTED' }, 'Test');
		assert.deepStrictEqual(await rule.check({
			...adopted, readConfiguration: async () => assert.fail('Пропущенная цель не читает конфигурацию'),
		}), { status: 'skipped' });
	});

	test('Проверяет отмену до чтения и после каждого ожидания', async () => {
		const input = context(flags('0110100N'), 'Test');
		const cancellation = { ...token, isCancellationRequested: true };
		const current = { ...input, ...ruleCancellation(cancellation) };
		await assert.rejects(check({ ...current, read: async () => assert.fail('Проверка уже отменена') }), { code: 'cancelled' });
		cancellation.isCancellationRequested = false;
		await assert.rejects(check({
			...current, read: async () => { cancellation.isCancellationRequested = true; return input.read(); },
			readConfiguration: async () => assert.fail('Лишнее чтение конфигурации'),
		}), { code: 'cancelled' });
		cancellation.isCancellationRequested = false;
		await assert.rejects(check({
			...current, readConfiguration: async () => { cancellation.isCancellationRequested = true; return input.readConfiguration(); },
		}), { code: 'cancelled' });
	});

	for (const [id, ru, en, values] of profiles) {
		test(`Принимает ${id} с неподходящим суффиксом и на мобильном устройстве`, async () => {
			const module = flags(values);
			const valid = await check(context({ ...module, client: 'Значение вне правила' }, 'МодульServerGlobal'));
			assert.deepStrictEqual(valid, { issues: [], checkedPropertyKeys: checkedKeys });
			delete module.externalConnection;
			delete module.privileged;
			const mobile = await check(context(module, 'МодульServerGlobal', { usePurposes: ['MobileDevice'] }));
			assert.deepStrictEqual(mobile, { issues: [], checkedPropertyKeys: mobileKeys });
		});

		test(`Определяет ожидаемый тип ${id} по суффиксу RU и EN`, async () => {
			const module = { ...flags(values), returnValuesReuse: 'DURING_REQUEST' };
			for (const [scriptVariant, suffix] of [['russian', ru], ['english', en]]) {
				const name = `Модуль${suffix}`;
				const { issues, checkedPropertyKeys } = await check(context(module, name, { usePurposes: [], scriptVariant }));
				assert.deepStrictEqual(checkedPropertyKeys, checkedKeys);
				assert.strictEqual(issues.length, 1);
				assert.strictEqual(issues[0].profileId, id);
				assert.deepStrictEqual(issues[0].propertyDifferences, [{
					propertyKey: 'commonModule.returnValuesReuse',
					actual: 'DURING_REQUEST',
					expected: values.endsWith('T') ? 'DURING_SESSION' : 'DONT_USE',
					message: 'Повторное использование возвращаемых значений: На время вызова → ' +
						(values.endsWith('T') ? 'На время сеанса' : 'Не использовать'),
				}]);
				assert.ok(issues[0].message.includes(name));
			}
		});
	}

	test('Использует совпадение в конце имени с учётом регистра и языка конфигурации', async () => {
		const module = { ...flags('1100000T'), returnValuesReuse: 'DURING_REQUEST' };
		for (const [name, scriptVariant] of [
			['Testclientcached', 'ENGLISH'], ['TestClientCachedMore', 'ENGLISH'],
			['TestClientCached', 'RUSSIAN'], ['МодульКлиентПовтИсп', 'ENGLISH'], ['NoSuffix', undefined],
		] as const) {
			const { issues } = await check(context(module, name, { usePurposes: [], scriptVariant }));
			assert.strictEqual(issues[0].profileId, 'SERVER', name);
			assert.deepStrictEqual(issues[0].propertyDifferences?.map((difference) => difference.propertyKey), [
				'commonModule.clientManagedApplication', 'commonModule.server',
				'commonModule.externalConnection', 'commonModule.returnValuesReuse',
			]);
		}
		const { issues } = await check(context(module, 'TestClientCached'));
		assert.strictEqual(issues[0].profileId, 'CLIENT_CACHED');
	});

	test('Возвращает одно стабильное замечание со всеми отличиями по порядку', async () => {
		const input = context(flags('0111101N'), 'РаботаСФайлами');
		const { issues } = await check(input);
		assert.strictEqual(issues.length, 1);
		assert.deepStrictEqual(issues[0], {
			anchor: 'module-properties',
			location: { uri: input.target.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
			profileId: 'SERVER',
			profileLabel: 'серверный',
			propertyDifferences: [
				{ propertyKey: 'commonModule.serverCall', actual: true, expected: false, message: 'Вызов сервера: Да → Нет' },
				{ propertyKey: 'commonModule.privileged', actual: true, expected: false, message: 'Привилегированный: Да → Нет' },
			],
			message: 'Общий модуль РаботаСФайлами: некорректные свойства. Предполагаемый тип — серверный. Вызов сервера: Да → Нет; Привилегированный: Да → Нет',
		});
		assert.deepStrictEqual(await check(input), await check(input));
	});

	test('Исключает два свойства только при непустом и полностью мобильном назначении', async () => {
		const module = flags('0110001N');
		for (const usePurposes of [['MobilePlatformApplication'], ['MOBILE_DEVICE', 'mobile_platform_application']]) {
			assert.deepStrictEqual(await check(context(module, 'Test', { usePurposes })), {
				issues: [], checkedPropertyKeys: mobileKeys,
			});
		}
		for (const usePurposes of [[], ['MOBILE_DEVICE', 'PersonalComputer'], ['PLATFORM_APPLICATION'], ['PERSONAL_COMPUTER']]) {
			const { issues, checkedPropertyKeys } = await check(context(module, 'Test', { usePurposes }));
			assert.deepStrictEqual(checkedPropertyKeys, checkedKeys);
			assert.deepStrictEqual(issues[0].propertyDifferences?.map((difference) => difference.propertyKey), [
				'commonModule.externalConnection', 'commonModule.privileged',
			]);
		}
	});

	test('Ошибки чтения и неполные свойства дают технический результат движка', async () => {
		let fixture: Environment | undefined;
		const cancellation = new vscode.CancellationTokenSource();
		try {
			fixture = await environment();
			const { project, write } = fixture;
			const objectFile = await write('CommonModules/Standalone.xml', '<CommonModule/>');
			const configurationFile = await write('Configuration.xml', '<Configuration/>');
			const source = sourceRoots(project)[0];
			const uri = fileUri(objectFile);
			const targetVersion = await persistedVersion(uri);
			const configurationVersion = await persistedVersion(fileUri(configurationFile));
			const target: TargetDescriptor = {
				...fixture.target, sourceKind: 'metadata', objectType: 'CommonModule', uri,
				targetKey: targetKeyOf(source, 'metadata', objectFile),
				metadata: { objectFile, configurationFile, targetVersion, configurationVersion },
			};
			const dto: MetadataProperties = { kind: 'commonModule', internalName: 'Standalone', commonModule: flags('0110100N') };
			const provider: SourceProvider = {
				kind: 'metadata', enumerate: async () => assert.fail('Проверяется одна цель'),
				read: async () => ({ kind: 'metadata', uri, version: targetVersion, dto }),
				readConfiguration: async () => ({ usePurposes: [] }),
			};
			const run = async (overrides: Partial<SourceProvider> = {}, enabled = true) =>
				(await new CodeStyleEngine().checkTarget(project, target, { ...provider, ...overrides }, [commonModuleTypeRule],
					{ [commonModuleTypeRule.id]: { ...effective, enabled } }, cancellation.token, () => 0)).pairs;
			const [valid] = await run();
			assert.strictEqual(valid.status, 'completed');
			assert.deepStrictEqual(valid.issues, []);
			assert.deepStrictEqual(valid.checkedPropertyKeys, checkedKeys);

			for (const badDto of [undefined, { ...dto, internalName: '' }, { ...dto, kind: 'catalog' },
				{ ...dto, commonModule: {} }, { ...dto, commonModule: { ...flags('0110100N'), returnValuesReuse: undefined } },
				{ ...dto, commonModule: { ...flags('0110100N'), returnValuesReuse: 'Unknown' } },
				{ ...dto, commonModule: { ...flags('0110100N'), server: 'true' } },
			]) {
				const [invalid] = await run({ read: async () => ({ kind: 'metadata', uri, version: targetVersion, dto: badDto as MetadataProperties | undefined }) });
				assert.strictEqual(invalid.status, 'error');
				assert.strictEqual(invalid.checkedPropertyKeys, undefined);
				assert.deepStrictEqual(invalid.issues, []);
			}
			for (const overrides of [
				{ read: async () => { throw new Error('Сбой чтения объекта'); } },
				{ readConfiguration: async () => { throw new Error('Сбой чтения конфигурации'); } },
				{ readConfiguration: async () => ({ usePurposes: [], scriptVariant: 'Unknown' }) },
				{ readConfiguration: async () => ({ usePurposes: ['UNKNOWN'] }) },
				{ readConfiguration: async () => ({ usePurposes: ['PersonalComputer', 'UNKNOWN'] }) },
			]) {
				const [invalid] = await run(overrides);
				assert.strictEqual(invalid.status, 'error');
				assert.strictEqual(invalid.checkedPropertyKeys, undefined);
				assert.deepStrictEqual(invalid.issues, []);
			}
			const [invalid] = await run({ read: async () => ({
				kind: 'metadata', uri, version: targetVersion,
				dto: { ...dto, commonModule: flags('0111101N') },
			}) });
			assert.strictEqual(invalid.status, 'completed');
			assert.strictEqual(invalid.issues.length, 1);
			assert.strictEqual(invalid.issues[0].severity, 'warning');
			assert.strictEqual(invalid.issues[0].profileId, 'SERVER');
			assert.deepStrictEqual(invalid.issues[0].propertyDifferences?.map((difference) => difference.propertyKey), [
				'commonModule.serverCall', 'commonModule.privileged',
			]);
			assert.deepStrictEqual(await run({ read: async () => assert.fail('Правило отключено') }, false), []);
			const [cancelled] = await run({ readConfiguration: async () => {
				cancellation.cancel();
				return { usePurposes: [] };
			} });
			assert.strictEqual(cancelled.status, 'cancelled');
			assert.strictEqual(cancelled.checkedPropertyKeys, undefined);
			assert.deepStrictEqual(cancelled.issues, []);
		} finally {
			cancellation.dispose();
			await fixture?.cleanup();
		}
	});
});
