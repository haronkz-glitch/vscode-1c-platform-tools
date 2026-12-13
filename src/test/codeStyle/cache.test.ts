import * as assert from 'node:assert/strict';
import { createWeakCache, getOrCreate } from '../../features/codeStyle/core/cache';

suite('Code Style: кэши', () => {
	const a = { id: 1 };
	const b = { id: 1 };
	const unexpected = () => assert.fail('Повторный вызов фабрики');
	for (const Collection of [Map, WeakMap]) {
		test(`${Collection.name}: создание, попадание, независимость ключей и карт`, () => {
			const cache = new Collection<typeof a, object>();
			const second = new Collection<typeof a, object>();
			const existing = {};
			cache.set(b, existing);
			let writes = 0;
			const set = cache.set.bind(cache);
			cache.set = (key, value) => { writes++; return set(key, value); };
			assert.equal(getOrCreate(cache, b, unexpected), existing);
			let calls = 0;
			const create = (key: typeof a) => {
				assert.equal(key, a);
				calls++;
				return {};
			};
			const first = getOrCreate(cache, a, create);
			assert.equal(cache.get(a), first);
			assert.equal(getOrCreate(cache, a, unexpected), first);
			assert.equal(calls, 1);
			assert.equal(writes, 1);
			assert.notEqual(first, existing);
			const other = getOrCreate(second, a, create);
			assert.notEqual(other, first);
			assert.ok(cache.delete(a));
			const next = getOrCreate(cache, a, create);
			assert.notEqual(next, first);
			assert.equal(getOrCreate(cache, b, unexpected), existing);
			if (cache instanceof Map) {
				cache.clear();
				assert.notEqual(getOrCreate(cache, a, create), next);
			}
			assert.equal(getOrCreate(second, a, unexpected), other);
		});

		test(`${Collection.name}: ложные значения и повтор после ошибки`, () => {
			for (const value of [false, 0, '', null, undefined]) {
				const cache = new Collection<typeof a, typeof value>();
				const error = new Error();
				assert.throws(() => getOrCreate(cache, a, () => { throw error; }), e => e === error);
				assert.ok(!cache.has(a));
				assert.equal(getOrCreate(cache, a, () => value), value);
				assert.ok(cache.has(a));
				assert.equal(getOrCreate(cache, a, unexpected), value);
			}
		});
	}

	test('createWeakCache: ленивое создание, удаление и очистка одного экземпляра', () => {
		const keys: typeof a[] = [];
		const cache = createWeakCache((key: typeof a) => { keys.push(key); return {}; });
		const second = createWeakCache(() => ({}));
		const otherA = second.getOrCreate(a);
		const otherB = second.getOrCreate(b);
		assert.equal(keys.length, 0);
		const first = cache.getOrCreate(a);
		const neighbor = cache.getOrCreate(b);
		assert.equal(cache.getOrCreate(a), first);
		assert.equal(keys[0], a);
		assert.equal(keys[1], b);
		assert.equal(cache.delete(a), true);
		assert.equal(cache.delete(a), false);
		const next = cache.getOrCreate(a);
		assert.notEqual(next, first);
		assert.equal(cache.getOrCreate(b), neighbor);
		cache.clear();
		assert.notEqual(cache.getOrCreate(a), next);
		assert.notEqual(cache.getOrCreate(b), neighbor);
		assert.equal(keys.length, 5);
		assert.equal(second.getOrCreate(a), otherA);
		assert.equal(second.getOrCreate(b), otherB);
	});

	test('createWeakCache: повтор после ошибки и сохранённый undefined', () => {
		let calls = 0;
		const error = new Error();
		const cache = createWeakCache(() => {
			if (++calls === 1) { throw error; }
			return undefined;
		});
		assert.throws(() => cache.getOrCreate(a), e => e === error);
		assert.equal(cache.getOrCreate(a), undefined);
		assert.equal(cache.getOrCreate(a), undefined);
		assert.equal(calls, 2);
	});
});

function checkTypes() {
	const map = new Map<string, 'hit'>();
	const weak = new WeakMap<{ id: number }, 'hit'>();
	const fromMap: 'hit' = getOrCreate(map, 'key', () => 'hit');
	const fromWeak: 'hit' = getOrCreate(weak, { id: 1 }, () => 'hit');
	// @ts-expect-error Map требует строковый ключ.
	getOrCreate(map, 1, () => fromMap);
	// @ts-expect-error Значение Map ограничено литералом.
	getOrCreate(map, 'key', () => 'miss');
	// @ts-expect-error Ключ WeakMap требует id.
	getOrCreate(weak, {}, () => fromWeak);
	// @ts-expect-error Значение WeakMap ограничено литералом.
	getOrCreate(weak, { id: 1 }, () => 'miss');
	// @ts-expect-error Слабый ключ не может быть строкой.
	createWeakCache((key: string) => key);
}
void checkTypes;
