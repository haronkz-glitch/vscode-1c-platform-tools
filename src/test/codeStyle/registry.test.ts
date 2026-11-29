import * as assert from 'node:assert';
import { RuleRegistry } from '../../features/codeStyle/core/ruleRegistry';
import { SourceRegistry } from '../../features/codeStyle/sources/sourceRegistry';
import { SettingsProvider } from '../../features/codeStyle/core/settings';
import { BslSourceProvider } from '../../features/codeStyle/sources/bslSource';
import { rule } from './helpers';
import type { RuleDefinition } from '../../features/codeStyle/core/types';
suite('Code Style: реестры', () => {
	test('0011: Регистрация и стабильный порядок', () => {
		const r = new RuleRegistry();
		const a = rule('test-a', { area: 'metadata', category: 'security', sourceKinds: ['bsl', 'metadata'] });
		r.register(rule('test-b'));
		r.register(a);
		assert.strictEqual(r.get(a.id), a);
		assert.deepStrictEqual(r.list().map(x => x.id), ['test-a', 'test-b']);
	});
	test('0012: Невалидные определения и дубликаты', () => {
		const r = new RuleRegistry();
		const a = rule();
		r.register(a);
		assert.throws(() => r.register(rule()));
		for (const patch of [{ category: 'invalid' }, { title: '' }, { check: null }, { sourceKinds: [] },
			{ prefetch: 'target' }, { prefetch: ['related'] }, { prefetch: ['target', 'target'] },
			{ id: undefined }, { id: null }, { id: false }, { id: {} }, { options: [] }, { options: new Date() },
			{ options: { value: { type: 'boolean', default: true, min: 0 } } },
			{ options: { value: { type: 'number', default: 0, max: Infinity } } },
			{ options: { value: { type: 'enum', default: 'a', choices: ['a', 'a'] } } }]) {
			assert.throws(() => r.register({ ...rule('invalid'), ...patch } as unknown as RuleDefinition));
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
			assert.throws(() => registry.register({ ...rule(), options: { value: schema } } as unknown as RuleDefinition));
		}
		registry.register(rule('numeric-options', { options: {
			value: { type: 'number', default: 1.5, min: 0.5, max: 1.5 },
			unbounded: { type: 'number', default: -1.5 },
		} }));
	});
	test('Словарь и схема параметра допускают только перечисляемые строковые поля данных', () => {
		const registry = new RuleRegistry(), schema = { type: 'number', default: 1 };
		for (const options of [
			Object.defineProperty({}, 'limit', { value: schema }),
			{ limit: Object.defineProperty({ ...schema }, 'default', { enumerable: false }) },
			{ limit: { ...schema, [Symbol('min')]: 0 } },
			{ limit: Object.create({ min: 0 }, Object.getOwnPropertyDescriptors(schema)) },
		]) {
			assert.throws(() => registry.register({ ...rule(), options } as RuleDefinition));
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
