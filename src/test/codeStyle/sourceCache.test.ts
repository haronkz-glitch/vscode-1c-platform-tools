import * as assert from 'node:assert/strict';
import { createCache, createSourceCache } from '../../features/codeStyle/cache/cache';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { deferred } from './helpers';

type Reading = Promise<void> | { result: Promise<void>; reads: Set<string> };
const unexpected = () => assert.fail('Повторный вызов фабрики');

suite('Code Style #56: повтор чтения источника', () => {
	test('Обычный кэш сохраняет отклонённый Promise, синхронный отказ Source не создаёт записи', async () => {
		const cache = createSourceCache<string, Promise<void>>();
		const error = new Error();
		assert.throws(() => cache.getOrCompute('key', () => { throw error; }), e => e === error);
		assert.equal(cache.peek('key'), undefined);
		const ordinary = createCache<string, Promise<void>>();
		const pending = ordinary.getOrCompute('key', async () => { throw error; });
		await assert.rejects(pending, e => e === error);
		assert.strictEqual(ordinary.getOrCompute('key', unexpected), pending);
	});

	for (const wrapped of [false, true]) {
		const form = wrapped ? 'Запись с result' : 'Promise';
		const entry = (result: Promise<void>): Reading => wrapped ? { result, reads: new Set() } : result;
		const resultOf = (value: Reading) => 'result' in value ? value.result : value;

		test(`${form}: одна запись до и после завершения, ключи и карты независимы`, async () => {
			const cache = createSourceCache<string, Reading>();
			const gate = deferred<void>();
			const original = entry(gate.promise);
			const first = cache.getOrCompute('a', () => original);
			assert.strictEqual(first, original);
			assert.strictEqual(cache.peek('a'), original);
			assert.strictEqual(cache.getOrCompute('a', unexpected), first);
			assert.notStrictEqual(cache.getOrCompute('b', () => entry(Promise.resolve())), first);
			assert.notStrictEqual(createSourceCache<string, Reading>().getOrCompute('a', () => entry(Promise.resolve())), first);
			if ('reads' in original) { original.reads.add('X'); }
			gate.resolve();
			await resultOf(first);
			const retained = cache.getOrCompute('a', unexpected);
			assert.strictEqual(retained, original);
			if ('reads' in retained) { assert.deepEqual(retained.reads, new Set(['X'])); }
		});

		for (const [code, stale] of [['sourceReadFailed', false], ['dirtySource', false], ['cancelled', false],
			['staleSource', false], ['staleSource', true]] as const) {
			const ordinary = code === 'staleSource' && !stale;
			test(`${form}: ${ordinary ? 'Error' : 'SourceDataError'} ${code}`, async () => {
				const error = ordinary ? Object.assign(new Error(), { code }) : new SourceDataError(code, code);
				const gate = deferred<void>();
				const cache = createSourceCache<string, Reading>();
				let calls = 0;
				const read = () => cache.getOrCompute('a', () => {
					calls++;
					return entry(calls === 1 ? gate.promise.then(() => { throw error; }) : Promise.resolve());
				});
				const first = read(), second = read();
				assert.strictEqual(first, second);
				gate.resolve();
				await Promise.all([first, second].map(value => assert.rejects(resultOf(value), e => e === error)));
				assert.equal(calls, 1);
				assert.equal(cache.peek('a') !== undefined, stale);
				const next = read();
				if (stale) {
					assert.strictEqual(next, first);
					await assert.rejects(resultOf(next), e => e === error);
				} else {
					assert.notStrictEqual(next, first);
					await resultOf(next);
				}
				assert.equal(calls, stale ? 1 : 2);
			});
		}

		test(`${form}: поздний отказ вложенного чтения не снимает замену`, async () => {
			const cache = createSourceCache<string, Reading>();
			const gate = deferred<void>();
			const error = new Error();
			const old = entry(gate.promise.then(() => { throw error; }));
			const next = cache.getOrCompute('a', () => {
				cache.getOrCompute('a', () => old);
				return entry(Promise.resolve());
			});
			gate.resolve();
			await assert.rejects(resultOf(old), e => e === error);
			assert.strictEqual(cache.getOrCompute('a', unexpected), next);
			await resultOf(next);
		});
	}

	test('Попадание не вычисляет ленивый result', () => {
		const value = { reads: new Set<string>(), get result(): Promise<void> { return assert.fail('Чтение проекции'); } };
		const cache = createSourceCache<string, Reading>();
		assert.equal(cache.peek('key'), undefined);
		cache.seedIfAbsent('key', () => value);
		cache.seedIfAbsent('key', unexpected);
		assert.strictEqual(cache.getOrCompute('key', unexpected), value);
	});
});

function checkTypes() {
	const promises = createSourceCache<string, Promise<'hit'>>();
	const result: Promise<'hit'> = promises.getOrCompute('key', () => Promise.resolve('hit' as const));
	const entries = createSourceCache<string, { result: Promise<'hit'>; reads: Set<string>; facts: readonly ['selects'] }>();
	const value = entries.getOrCompute('key', () => ({ result, reads: new Set<string>(), facts: ['selects'] }));
	const exact: Promise<'hit'> = value.result;
	const fact: 'selects' = value.facts[0];
	value.reads.add(fact);
	// @ts-expect-error Ключ карты должен быть строкой.
	promises.getOrCompute(1, () => exact);
	// @ts-expect-error Фабрика не может расширить тип результата.
	promises.getOrCompute('key', () => Promise.resolve('miss'));
	// @ts-expect-error Фабрика должна сохранить поля записи.
	entries.getOrCompute('key', () => ({ result }));
	// @ts-expect-error result должен быть Promise.
	createSourceCache<string, { result: number }>();
}
void checkTypes;
