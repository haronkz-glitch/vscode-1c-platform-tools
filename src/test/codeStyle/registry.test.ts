import * as versionModule from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import * as ruleContracts from '../../features/codeStyle/contracts/rule';
import { loadRuleValidator } from './userRuleImportFixture';
import * as assert from 'node:assert';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fixturePath } from '../fixtures/helpers/fixturePath';
import { RuleRegistry } from '../../features/codeStyle/core/ruleCatalog/ruleRegistry';
import { comparePlatformToolsVersions, PLATFORM_TOOLS_VERSION } from '../../features/codeStyle/core/ruleCatalog/ruleVersions';
import { exportedRule } from '../../features/codeStyle/userRules/ruleModule';
import { builtinRules, registerRules } from '../../features/codeStyle/rules/registerRules';
import { WorkerRules } from '../../features/codeStyle/workers/workerRules';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { BslSourceProvider } from '../../features/codeStyle/sources/bsl/bslSource';
import { rule } from './helpers';
import type { RuleDefinition } from '../../features/codeStyle/contracts/rule';
suite('Code Style: реестры', () => {
	test('ID-039-01-0001: один плоский экспорт, Markdown и независимая рекомендация о платформе', () => {
		const registry = new RuleRegistry();
		const documentation = '  # Описание\n\n**Параметр**\n', changes = '\n* Первый выпуск\n';
		const first = rule('first', { documentation, changes, platformVersion: '8.3.20–8.5',
			requires: ['bsl.bodies', 'bsl.callSites', 'bsl.calls', 'sdbl.packages', 'metadata.resolveMembers'] });
		const second = rule('second', { execution: 'worker', platformVersion: '99.1+',
			options: { flag: { type: 'boolean', default: false } } });
		assert.deepStrictEqual(exportedRule(first), { rule: first, execution: 'worker' });
		assert.deepStrictEqual(exportedRule(second), { rule: second, execution: 'worker' });
		registry.addUserRules([first, second]);
		assert.strictEqual(registry.get(first.id)?.documentation, documentation);
		assert.strictEqual(registry.get(first.id)?.changes, changes);
		for (const value of [[first], () => first, Object.assign(Promise.resolve(), first),
			{ apiVersion: 3, rule: first }, { apiVersion: 3, rules: [first, second] }]) {
			assert.throws(() => exportedRule(value));
		}
		assert.throws(() => exportedRule({ apiVersion: 1, rule: first }), /apiVersion(?=.*1)(?=.*3)/);
	});
	test('ID-039-02-0001: отказ не запускает check и не меняет реестр или привязку', () => {
		const registry = new RuleRegistry();
		const existing = rule('existing');
		registry.addUserRules([existing]);
		const binding = registry.bindingOf(existing.id);
		let calls = 0;
		for (const [field, values] of Object.entries({
			apiVersion: [undefined, 1, 2, '3'], version: [undefined, 1, '1.0.0-rev1', '0.01.0', '1.2', '1.2.3.4', '0.0.9007199254740992'],
			minPlatformToolsVersion: [undefined, 1, '0.0.0-rev0', '9007199254740991.0.0'],
			requires: [undefined, {}, Array(1), ['read', 'read'], ['Read'], ['target'], [''], ['constructor'],
				['bsl'], ['sdbl'], ['metadata'], ['metadata.supportsRoleRightsObjectKinds'],
				['metadata.other'], ['metadata.list.call'], ['metadata.__proto__'],
				['analyzeBslLayout'], ['analyzeBslNames'], ['analyzeBslFlow'], ['analyzeBslCalls'], ['analyzeBslExports'],
				['moduleInfo'], ['readCommonModuleFlags'], ['analyzeQuerySyntax'], ['analyzeQuerySemantics'], ['unwrapQueryGroups'],
				['analyzeBsl'], ['createBranchTracker'], ['analyzeQueries'], ['readRoleRights'], ['readMetadataProperties'],
				['readMetadataRelations'], ['toString'], ['__proto__'], [Symbol('read')], ['missingA', 'missingB']],
			platformVersion: [null, 5, '  '], documentation: [undefined, 1, ' \n'], changes: [undefined, false, '\t'],
			execution: ['host', 'builtin', null],
		})) {
			for (const value of values) {
				const candidate = { ...existing, [field]: value, check() { calls++; return []; } };
				const expected = field === 'requires' && Array.isArray(value) && value[0] === 'missingA' ?
					/requires.*missingA.*missingB/ : field === 'requires' && Array.isArray(value) &&
					value.length === 1 && typeof value[0] === 'string' && value[0].length > 0 ?
					new RegExp('requires.*' + value[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : new RegExp(field);
				assert.throws(() => exportedRule(candidate), expected);
				assert.throws(() => registry.addUserRules([rule('valid'), { ...candidate, id: 'invalid' }]), expected);
				assert.throws(() => registry.updateUserRule(candidate), expected);
				assert.deepStrictEqual(registry.list(), [existing]);
				assert.strictEqual(registry.bindingOf(existing.id), binding);
				assert.strictEqual(registry.registryRevision, binding!.definitionRevision);
			}
		}
		assert.strictEqual(calls, 0);
	});
	test('ID-039-02-0002: числовой порядок выпусков и строгая грамматика', () => {
		const releases = ['0.0.0', '0.9.9', '0.9.10', '0.9.40', '0.9.40-rev2', '0.9.40-rev10',
			'0.9.41', '0.10.0', '1.0.0', '9007199254740991.0.0'];
		for (const [i, left] of releases.entries()) {
			for (const [j, right] of releases.entries()) {
				assert.strictEqual(Math.sign(comparePlatformToolsVersions(left, right)!), Math.sign(i - j));
			}
		}
		for (const invalid of ['1', '0.0', '1.2.3.4', ' 1.2.3', '1.2.3\n', '+1.2.3', '1.-2.3', '01.2.3', '1.2.03',
			'1.2.3-rev', '1.2.3-rev0', '1.2.3-rev01', '1.2.3-rev9007199254740992', '9007199254740992.2.3']) {
			assert.strictEqual(comparePlatformToolsVersions(invalid, PLATFORM_TOOLS_VERSION), undefined, invalid);
			assert.strictEqual(comparePlatformToolsVersions(PLATFORM_TOOLS_VERSION, invalid), undefined, invalid);
		}
		assert.strictEqual(exportedRule(rule('equal', { minPlatformToolsVersion: PLATFORM_TOOLS_VERSION })).rule.id, 'equal');
	});
	test('ID-039-07-0001: встроенные определения, включая проверки форм, доступны реестру и Worker', async () => {
		const registry = new RuleRegistry(), worker = new WorkerRules();
		registerRules(registry);
		assert.equal(builtinRules.length, 6);
		const directory = fixturePath('../../../user-rules');
		const releases: Record<string, string[]> = {};
		const scripts = readdirSync(directory).filter(file => file.endsWith('.js')).sort().map(file => {
			const { rule } = exportedRule(createRequire(__filename)(fixturePath('../../../user-rules', file)));
			assert.equal(rule.id + '.js', file);
			const newRule=rule.id==='form-element-state-management';
			assert.equal(rule.minPlatformToolsVersion, newRule?'0.9.40-rev26':'0.9.40-rev19', file);
			assert.ok(rule.changes.startsWith(rule.version + ' '), file);
			const migrated = rule.requires.some(method => method.startsWith('bsl.') || method.startsWith('sdbl.'));
			if (!newRule) { assert.equal(migrated, rule.version.endsWith('.1'), file); }
			(releases[rule.version] ??= []).push(rule.id);
			return rule;
		});
		assert.equal(scripts.length, 31);
		assert.deepStrictEqual(releases, {
			'1.0.0':['form-element-state-management'],
			'1.1.1': ['alignment', 'block-blank-lines', 'bsp-repeated-attribute-reads', 'bsp-single-read-in-loop',
				'common-branch-tail', 'complex-block-comments', 'form-server-call-in-loop', 'object-mutation-after-write',
				'prefer-platform-methods', 'procedure-name-action', 'query-intermediate-names', 'query-subquery-in-join-condition',
				'tail-if-early-return', 'variable-parameter-naming'],
			'1.2.1': ['bsp-predefined-values', 'method-description', 'query-composite-reference-field-coverage', 'temp-table-index'],
			'1.3.1': ['query-ambiguous-field', 'read-attributes-by-reference', 'virtual-table-filters'],
			'2.1.1': ['bsp-reuse'],
			'1.1.0': ['form-data-by-value-to-server', 'form-dynamic-list-ref', 'register-key-dimension-index'],
			'1.2.0': ['right-delete', 'right-interactive-delete', 'right-predefined-data-deletion', 'right-related-role-consistency'],
			'1.3.0': ['right-subordinate-register-update'],
		});
		const newRule=scripts.find(r=>r.id==='form-element-state-management');assert.ok(newRule);
		const previous=await loadRuleValidator(ruleContracts,{...versionModule,PLATFORM_TOOLS_VERSION:'0.9.40-rev25'});
		assert.throws(()=>previous.validateRule(newRule),/minPlatformToolsVersion.*rev26/u);
		registry.addUserRules(scripts);
		for (const definition of registry.list()) {
			assert.equal(definition.apiVersion, 3, definition.id);
		}
		assert.deepEqual(builtinRules.filter(definition => definition.sourceKinds.includes('form')).map(d => d.id).sort(),
			['form-command-handler-binding', 'form-context-assignment-conflict', 'form-data-path-missing-member']);
		for (const definition of builtinRules) {
			assert.equal(definition.minPlatformToolsVersion, PLATFORM_TOOLS_VERSION, definition.id);
			const binding = registry.bindingOf(definition.id);
			assert.ok(binding?.kind === 'builtin');
			assert.strictEqual(registry.get(definition.id), definition);
			assert.strictEqual(worker.load(binding), definition);
		}
	});
	test('0011: Регистрация и стабильный порядок', () => {
		const r = new RuleRegistry();
		const a = rule('test-a', { area: 'metadata', category: 'security', sourceKinds: ['bsl', 'metadata'] });
		assert.strictEqual(r.size, 0);
		r.addUserRules([rule('test-b')]);
		assert.strictEqual(r.size, 1);
		assert.ok(r.removeUserRule('test-b'));
		assert.strictEqual(r.size, 0);
		r.register(rule('test-b'));
		r.register(a);
		assert.strictEqual(r.get(a.id), a);
		assert.deepStrictEqual(r.list().map(x => x.id), ['test-a', 'test-b']);
	});
	test('0012: Невалидные определения и дубликаты', () => {
		const r = new RuleRegistry();
		const a = rule();
		r.register(a);
		assert.throws(() => r.register(rule()), /уже зарегистрировано.*test-a/);
		for (const patch of [{ category: 'invalid' }, { title: '' }, { check: null }, { sourceKinds: [] },
			{ prefetch: 'target' }, { prefetch: ['related'] }, { prefetch: ['target', 'target'] },
			{ id: undefined }, { id: null }, { id: false }, { id: {} }, { options: [] }, { options: new Date() },
			{ options: { value: { type: 'boolean', default: true, min: 0 } } },
			{ options: { value: { type: 'number', default: 0, max: Infinity } } },
			{ options: { value: { type: 'enum', default: 'a', choices: ['a', 'a'] } } }]) {
			const field = Object.keys(patch)[0];
			assert.throws(() => r.register({ ...rule('invalid'), ...patch } as unknown as RuleDefinition),
				new RegExp('Некорректное определение правила Code Style:.*\\. ' + field));
		}
		assert.strictEqual(r.get(a.id), a);
		assert.strictEqual(r.list().length, 1);
	});
	test('Определения параметров проверяют тип, границы, целые числа и подписи', () => {
		const registry = new RuleRegistry();
		const integer = { type: 'number', default: 1, min: 1, max: 4, integer: true };
		for (const schema of [
			{ ...integer, integer: 'true' }, { ...integer, integer: undefined }, { ...integer, min: 0.5 }, { ...integer, max: 3.5 },
			{ ...integer, min: undefined }, { ...integer, max: undefined },
			{ ...integer, default: 1.5 }, { ...integer, default: 0 }, { ...integer, default: Infinity },
			{ ...integer, min: 4, max: 1 }, { ...integer, title: '  ' }, { ...integer, description: 2 },
			{ type: 'boolean', default: 'true' }, { type: 'string', default: '', integer: false },
			{ type: 'string', default: 1 }, { type: 'enum', default: 'a', choices: [] },
			{ type: 'enum', default: 'a', choices: ['b'] }, { type: 'enum', default: 'a', choices: ['a', ' '] },
			{ type: 'number', default: 1, units: 'lines' },
		]) {
			assert.throws(() => registry.register({ ...rule(), options: { value: schema } } as unknown as RuleDefinition),
				/Некорректное определение правила Code Style:.*\. options\.value —/);
		}
		registry.register(rule('numeric-options', { options: {
			value: { type: 'number', default: 1.5, min: 0.5, max: 1.5 },
			unbounded: { type: 'number', default: -1.5 },
		} }));
	});
	test('Словарь и схема параметра допускают только перечисляемые строковые поля данных', () => {
		const registry = new RuleRegistry(), schema = { type: 'number', default: 1 };
		for (const [options, expected] of [
			[Object.defineProperty({}, 'limit', { value: schema }), /Некорректное определение правила Code Style:.*\. options —/],
			[{ limit: Object.defineProperty({ ...schema }, 'default', { enumerable: false }) }, /Некорректное определение правила Code Style:.*\. options\.limit —/],
			[{ limit: { ...schema, [Symbol('min')]: 0 } }, /Некорректное определение правила Code Style:.*\. options\.limit —/],
			[{ limit: Object.create({ min: 0 }, Object.getOwnPropertyDescriptors(schema)) }, /Некорректное определение правила Code Style:.*\. options\.limit —/],
		] as const) {
			assert.throws(() => registry.register({ ...rule(), options } as RuleDefinition), expected);
		}
	});
	test('Ссылки на стандарты проверяются при регистрации, пакетном добавлении и обновлении', () => {
		const registry = new RuleRegistry();
		const reference = { title: 'Стандарт', url: 'http://example.com/standard', points: ['1.2'] };
		const existing = rule('existing', { references: [reference] });
		registry.addUserRules([existing]);
		const revision = registry.registryRevision;
		const invalidReferences = [null, {}, [null], Array(1), [{ ...reference, title: ' ' }],
			...['/standard', 'https:example.com/standard', 'https:///example.com/standard',
				'//example.com/standard', 'https://', 'https://example.com/a b', ' https://example.com/standard',
				'https://example.com:bad/standard', 'ftp://example.com/standard', 'command:action', 'javascript:alert(0)']
				.map(url => [{ ...reference, url }]),
			...[null, '1.2', [' '], [2], Array(1)].map(points => [{ ...reference, points }])];
		for (const references of invalidReferences) {
			const invalid = { ...rule('invalid'), references } as unknown as RuleDefinition;
			assert.throws(() => registry.register(invalid), /Некорректное определение правила Code Style: invalid/);
			assert.throws(() => registry.addUserRules([rule('valid'), invalid]), /Некорректное определение правила Code Style: invalid/);
			assert.throws(() => registry.updateUserRule({ ...invalid, id: existing.id }), /Некорректное определение правила Code Style: existing/);
			assert.deepStrictEqual(registry.list(), [existing]);
			assert.strictEqual(registry.registryRevision, revision);
		}
	});
	test('0013: Совместное применение фильтров', () => {
		const r = new RuleRegistry();
		r.register(rule());
		r.register(rule('test-b', { defaultEnabled: false }));
		const settings = new SettingsProvider(r).read(process.cwd());
		assert.deepStrictEqual(r.select(settings, { ruleIds: ['test-a'], areas: ['bsl'], categories: ['style'], kinds: ['bsl'] }).map(x => x.id), ['test-a']);
		assert.deepStrictEqual(r.select(settings, { kinds: ['metadata'] }), []);
		assert.deepStrictEqual(r.select({ ...settings, enabled: false }), []);
	});
	test('0014: Регистрация поставщиков', () => {
		const r = new SourceRegistry();
		const bsl = new BslSourceProvider();
		r.register(bsl);
		r.register({ kind: 'metadata', enumerate: async () => ({ targets: [], complete: true, revision: '', errors: [] }), read: async () => { throw new Error('Тестовые данные'); } });
		assert.throws(() => r.register(bsl));
		assert.strictEqual(r.get('bsl'), bsl);
		for (const kind of ['form', 'query', 'rights'] as const) {
			assert.strictEqual(r.get(kind), undefined);
		}
	});
});
