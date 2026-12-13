import * as assert from 'node:assert/strict';
import { createWeakCache, createCache } from '../../features/codeStyle/cache/cache';

suite('Code Style: кэши', () => {
	const a = { id: 1 };
	const b = { id: 1 };
	const unexpected = () => assert.fail('Повторный вызов фабрики');
	for (const Collection of [createCache, createWeakCache]) {
		test(`${Collection.name}: создание, попадание, независимость ключей и карт`, () => {
			const cache = Collection<typeof a, object>();
			const second = Collection<typeof a, object>();
			const existing = {};
			cache.getOrCompute(b, () => existing);
			assert.equal(cache.getOrCompute(b, unexpected), existing);
			let calls = 0;
			const create = (key: typeof a) => {
				assert.equal(key, a);
				calls++;
				return {};
			};
			const first = cache.getOrCompute(a, create);
			assert.equal(cache.getOrCompute(a, unexpected), first);
			assert.equal(calls, 1);
			assert.notEqual(first, existing);
			const other = second.getOrCompute(a, create);
			assert.notEqual(other, first);
			cache.delete(a);
			const next = cache.getOrCompute(a, create);
			assert.notEqual(next, first);
			assert.equal(cache.getOrCompute(b, unexpected), existing);
			cache.clear();
			assert.notEqual(cache.getOrCompute(a, create), next);
			assert.equal(second.getOrCompute(a, unexpected), other);
		});

		test(`${Collection.name}: ложные значения и повтор после ошибки`, () => {
			for (const value of [false, 0, '', null, undefined]) {
				const cache = Collection<typeof a, typeof value>();
				const error = new Error();
				assert.throws(() => cache.getOrCompute(a, () => { throw error; }), e => e === error);
				assert.equal(cache.getOrCompute(a, () => value), value);
				assert.equal(cache.getOrCompute(a, unexpected), value);
			}
		});
	}

	test('createCache: просмотр и обход сохранённых значений', () => {
		const cache = createCache((key: typeof a) => key);
		assert.equal(cache.peek(a), undefined);
		assert.equal(cache.getOrCompute(a), a);
		assert.equal(cache.peek(a), a);
		assert.deepEqual([...cache.entries()], [[a, a]]);
		assert.deepEqual([...cache.values()], [a]);
	});

	test('createWeakCache: ленивое создание, удаление и очистка одного экземпляра', () => {
		const keys: typeof a[] = [];
		const cache = createWeakCache((key: typeof a) => { keys.push(key); return {}; });
		const second = createWeakCache(() => ({}));
		const otherA = second.getOrCompute(a);
		const otherB = second.getOrCompute(b);
		assert.equal(keys.length, 0);
		const first = cache.getOrCompute(a);
		const neighbor = cache.getOrCompute(b);
		assert.equal(cache.getOrCompute(a), first);
		assert.equal(keys[0], a);
		assert.equal(keys[1], b);
		cache.delete(a);
		const next = cache.getOrCompute(a);
		assert.notEqual(next, first);
		assert.equal(cache.getOrCompute(b), neighbor);
		cache.clear();
		assert.notEqual(cache.getOrCompute(a), next);
		assert.notEqual(cache.getOrCompute(b), neighbor);
		assert.equal(keys.length, 5);
		assert.equal(second.getOrCompute(a), otherA);
		assert.equal(second.getOrCompute(b), otherB);
	});

	test('createWeakCache: повтор после ошибки и сохранённый undefined', () => {
		let calls = 0;
		const error = new Error();
		const cache = createWeakCache(() => {
			if (++calls === 1) { throw error; }
			return undefined;
		});
		assert.throws(() => cache.getOrCompute(a), e => e === error);
		assert.equal(cache.getOrCompute(a), undefined);
		assert.equal(cache.getOrCompute(a), undefined);
		assert.equal(calls, 2);
	});
});

function checkTypes() {
	const map = createCache<string, 'hit'>();
	const weak = createWeakCache<{ id: number }, 'hit'>();
	const fromMap: 'hit' = map.getOrCompute('key', () => 'hit');
	const fromWeak: 'hit' = weak.getOrCompute({ id: 1 }, () => 'hit');
	// @ts-expect-error Map требует строковый ключ.
	map.getOrCompute(1, () => fromMap);
	// @ts-expect-error Значение Map ограничено литералом.
	map.getOrCompute('key', () => 'miss');
	// @ts-expect-error Ключ WeakMap требует id.
	weak.getOrCompute({}, () => fromWeak);
	// @ts-expect-error Значение WeakMap ограничено литералом.
	weak.getOrCompute({ id: 1 }, () => 'miss');
	const bound = createCache((key: string) => key);
	// @ts-expect-error При привязанной фабрике нельзя передать другую.
	bound.getOrCompute('key', () => 'miss');
	// @ts-expect-error Без привязки требуется фабрика.
	weak.getOrCompute({ id: 1 });
	// @ts-expect-error Слабый ключ не может быть строкой.
	createWeakCache((key: string) => key);
}
void checkTypes;
