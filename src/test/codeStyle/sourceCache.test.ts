import * as assert from 'node:assert/strict';
import { getOrCreate } from '../../features/codeStyle/core/cache';
import { getOrCreateSource } from '../../features/codeStyle/core/requests/sourceCache';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { deferred } from './helpers';

type Reading = Promise<void> | { result: Promise<void>; reads: Set<string> };
const unexpected = () => assert.fail('Повторный вызов фабрики');

suite('Code Style #56: повтор чтения источника', () => {
	test('getOrCreate сохраняет отклонённый Promise, синхронный отказ getOrCreateSource не создаёт записи', async () => {
		const cache = new Map<string, Promise<void>>();
		const error = new Error();
		assert.throws(() => getOrCreateSource(cache, 'key', () => { throw error; }), e => e === error);
		assert.equal(cache.size, 0);
		const pending = getOrCreate(cache, 'key', async () => { throw error; });
		await assert.rejects(pending, e => e === error);
		assert.strictEqual(getOrCreate(cache, 'key', unexpected), pending);
	});

	for (const wrapped of [false, true]) {
		const form = wrapped ? 'Запись с result' : 'Promise';
		const entry = (result: Promise<void>): Reading => wrapped ? { result, reads: new Set() } : result;
		const resultOf = (value: Reading) => 'result' in value ? value.result : value;

		test(`${form}: одна запись до и после завершения, ключи и карты независимы`, async () => {
			const cache = new Map<string, Reading>();
			const gate = deferred<void>();
			const original = entry(gate.promise);
			const first = getOrCreateSource(cache, 'a', () => original);
			assert.strictEqual(first, original);
			assert.strictEqual(cache.get('a'), original);
			assert.strictEqual(getOrCreateSource(cache, 'a', unexpected), first);
			assert.notStrictEqual(getOrCreateSource(cache, 'b', () => entry(Promise.resolve())), first);
			assert.notStrictEqual(getOrCreateSource(new Map<string, Reading>(), 'a', () => entry(Promise.resolve())), first);
			if ('reads' in original) { original.reads.add('X'); }
			gate.resolve();
			await resultOf(first);
			const retained = getOrCreateSource(cache, 'a', unexpected);
			assert.strictEqual(retained, original);
			if ('reads' in retained) { assert.deepEqual(retained.reads, new Set(['X'])); }
		});

		for (const [code, stale] of [['sourceReadFailed', false], ['dirtySource', false], ['cancelled', false],
			['staleSource', false], ['staleSource', true]] as const) {
			const ordinary = code === 'staleSource' && !stale;
			test(`${form}: ${ordinary ? 'Error' : 'SourceDataError'} ${code}`, async () => {
				const error = ordinary ? Object.assign(new Error(), { code }) : new SourceDataError(code, code);
				const gate = deferred<void>();
				const cache = new Map<string, Reading>();
				let calls = 0;
				const read = () => getOrCreateSource(cache, 'a', () => {
					calls++;
					return entry(calls === 1 ? gate.promise.then(() => { throw error; }) : Promise.resolve());
				});
				const first = read(), second = read();
				assert.strictEqual(first, second);
				gate.resolve();
				await Promise.all([first, second].map(value => assert.rejects(resultOf(value), e => e === error)));
				assert.equal(calls, 1);
				assert.equal(cache.has('a'), stale);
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

		test(`${form}: поздний отказ после delete или clear не снимает новую запись`, async () => {
			for (const clear of [false, true]) {
				const cache = new Map<string, Reading>();
				const gate = deferred<void>();
				const error = new Error();
				const old = getOrCreateSource(cache, 'a', () => entry(gate.promise.then(() => { throw error; })));
				if (clear) { cache.clear(); } else { cache.delete('a'); }
				const next = getOrCreateSource(cache, 'a', () => entry(Promise.resolve()));
				gate.resolve();
				await assert.rejects(resultOf(old), e => e === error);
				assert.strictEqual(getOrCreateSource(cache, 'a', unexpected), next);
				await resultOf(next);
			}
		});
	}

	test('Попадание не вычисляет ленивый result', () => {
		const value = { get result(): Promise<void> { return assert.fail('Чтение проекции'); } };
		assert.strictEqual(getOrCreateSource(new Map([['key', value]]), 'key', unexpected), value);
	});
});

function checkTypes() {
	const promises = new Map<string, Promise<'hit'>>();
	const result: Promise<'hit'> = getOrCreateSource(promises, 'key', () => Promise.resolve('hit' as const));
	const entries = new Map<string, { result: Promise<'hit'>; reads: Set<string>; facts: readonly ['selects'] }>();
	const value = getOrCreateSource(entries, 'key', () => ({ result, reads: new Set<string>(), facts: ['selects'] }));
	const exact: Promise<'hit'> = value.result;
	const fact: 'selects' = value.facts[0];
	value.reads.add(fact);
	// @ts-expect-error Ключ карты должен быть строкой.
	getOrCreateSource(promises, 1, () => exact);
	// @ts-expect-error Фабрика не может расширить тип результата.
	getOrCreateSource(promises, 'key', () => Promise.resolve('miss'));
	// @ts-expect-error Фабрика должна сохранить поля записи.
	getOrCreateSource(entries, 'key', () => ({ result }));
	// @ts-expect-error result должен быть Promise.
	getOrCreateSource(new Map<string, { result: number }>(), 'key', () => ({ result: 1 }));
}
void checkTypes;
