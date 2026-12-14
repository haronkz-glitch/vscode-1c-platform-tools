import * as assert from 'node:assert/strict';
import { mock } from 'node:test';
import * as vscode from 'vscode';
import { createHostCache, createPendingHostCache } from '../../features/codeStyle/cache/hostCache';
import { SourceDataError } from '../../features/codeStyle/core/sourceError';
import { deferred, within, token } from './helpers';

suite('Code Style: кэши Host', () => {
	test('Отмена одного подписчика не сбрасывает общее чтение и кэш', async () => {
		for (const first of [true, false]) {
			const cache = createHostCache<string, number>();
			const cancel = new vscode.CancellationTokenSource();
			const gate = deferred<number>();
			let reads = 0, listeners = 0;
			const observe = (source: vscode.CancellationToken): vscode.CancellationToken => ({
				get isCancellationRequested() { return source.isCancellationRequested; },
				onCancellationRequested(listener) {
					const subscription = source.onCancellationRequested(listener);
					listeners++;
					return { dispose() { listeners--; subscription.dispose(); } };
				},
			});
			const start = (consumer: vscode.CancellationToken) => cache.getOrCompute('role', 'v1', consumer, async active => {
				reads++;
				const value = await gate.promise;
				assert.equal(active.isCancellationRequested, false);
				return value;
			}, () => true);
			try {
				const a = start(observe(first ? cancel.token : token));
				const b = start(observe(first ? token : cancel.token));
				const cancelled = assert.rejects(first ? a : b, { code: 'cancelled' });
				assert.equal(listeners, 2);
				cancel.cancel();
				await within(cancelled);
				assert.equal(listeners, 1);
				gate.resolve(7);
				assert.equal(await (first ? b : a), 7);
				assert.equal(await start(token), 7);
				assert.equal(reads, 1);
				assert.equal(listeners, 0);
			} finally { gate.resolve(7); cancel.dispose(); }
		}
	});

	test('#57: только последний потребитель отменяет чтение, позднее завершение не снимает новую запись', async () => {
		for (const outcome of ['success', 'failure', 'incomplete']) {
			const disposed = deferred<void>();
			const original = vscode.CancellationTokenSource.prototype.dispose;
			let active: vscode.CancellationToken | undefined, disposals = 0;
			const dispose = mock.method(vscode.CancellationTokenSource.prototype, 'dispose',
				function (this: vscode.CancellationTokenSource) {
					if (this.token === active) { disposals++; disposed.resolve(); }
					original.call(this);
				});
			const cache = createHostCache<string, number>();
			const cancel = new vscode.CancellationTokenSource();
			const started = deferred<vscode.CancellationToken>(), release = deferred<void>();
			let reads = 0;
			const start = (consumer: vscode.CancellationToken) => cache.getOrCompute('role', 'v1', consumer, async active => {
				if (++reads === 1) {
					started.resolve(active);
					await release.promise;
					if (outcome === 'failure') { throw new Error('old'); }
					return 1;
				}
				return 2;
			}, value => value === 2 || outcome !== 'incomplete');
			try {
				const cancelled = assert.rejects(start(cancel.token), { code: 'cancelled' });
				active = await within(started.promise);
				cancel.cancel();
				await within(cancelled);
				assert.ok(active.isCancellationRequested);
				await assert.rejects(start(cancel.token), { code: 'cancelled' });
				assert.equal(reads, 1);
				assert.equal(await within(start(token)), 2);
				release.resolve();
				await within(disposed.promise);
				assert.equal(disposals, 1);
				assert.equal(await start(token), 2);
				assert.equal(reads, 2);
			} finally { dispose.mock.restore(); release.resolve(); cancel.dispose(); }
		}
	});

	test('#57: A → B → A в одном слоте, staleSource и непригодный результат допускают повтор', async () => {
		const cache = createHostCache<string, number>();
		const release = deferred<void>();
		let reads = 0;
		const start = (stamp: string) => cache.getOrCompute('role', stamp, token, async () => {
			const id = ++reads;
			if (id === 1) { await release.promise; }
			if (id === 1 || id === 4) { throw new SourceDataError('staleSource', 'old'); }
			return id;
		}, value => value !== 5);
		const old = assert.rejects(start('A'), { code: 'staleSource' });
		try {
			assert.equal(await start('B'), 2);
			assert.equal(await start('A'), 3);
			release.resolve();
			await old;
			assert.equal(await start('A'), 3);
			await assert.rejects(start('B'), { code: 'staleSource' });
			assert.deepEqual(await Promise.all([start('B'), start('B')]), [5, 5]);
			assert.equal(await start('B'), 6);
		} finally { release.resolve(); await old; }
	});

	test('Переносит только готовые подходящие записи с той же меткой и Promise', async () => {
		const prior = createHostCache<string, number>(), current = createHostCache<string, number>();
		const gate = deferred<number>(), cancel = new vscode.CancellationTokenSource();
		const unexpected = () => assert.fail('Повторное чтение или проверка');
		for (const key of ['a', 'b']) {
			await prior.getOrCompute(key, 'v1', token, async () => 1, () => true);
		}
		const pending = prior.getOrCompute('c', 'v1', token, () => gate.promise, () => true);
		try {
			assert.equal(prior.peekReady('c'), undefined);
			current.copyReadyFrom(prior, token, key => key !== 'b');
			assert.ok(current.peekReady('a'));
			assert.equal(current.peekReady('a'), prior.peekReady('a'));
			assert.equal(await current.getOrCompute('a', 'v1', token, unexpected, unexpected), 1);
			assert.equal(await current.getOrCompute('a', 'v2', token, async () => 2, () => true), 2);
			let filters = 0;
			assert.throws(() => current.copyReadyFrom(prior, cancel.token, () => {
				filters++;
				cancel.cancel();
				return false;
			}), { code: 'cancelled' });
			assert.equal(filters, 1);
		} finally { gate.resolve(3); await pending; cancel.dispose(); }
		assert.equal(current.peekReady('b'), undefined);
		assert.equal(current.peekReady('c'), undefined);
	});

	for (const pending of [false, true]) {
		test('Читатели используют фабрику создателя, pending = ' + pending, async () => {
			const gate = deferred<number>();
			const unexpected = () => assert.fail('Вызов функции другого читателя');
			const cache = pending ? createPendingHostCache<string, number>() : createHostCache<string, number>();
			const read = (compute: () => Promise<number>, reusable: () => boolean) => {
				if ('peekReady' in cache) {
					const { getOrCompute } = cache;
					return getOrCompute('key', 'v1', token, compute, reusable);
				}
				const { getOrCompute } = cache;
				return getOrCompute('key', 'v1', token, compute);
			};
			await assert.rejects(read(async () => { throw new Error('bad'); }, unexpected), /bad/u);
			const first = read(() => gate.promise, () => true);
			const second = read(unexpected, unexpected);
			gate.resolve(1);
			assert.deepEqual(await Promise.all([first, second]), [1, 1]);
			assert.equal(await read(async () => 2, unexpected), pending ? 2 : 1);
		});
	}
});

function checkTypes() {
	const exact = createHostCache<string, 'hit'>();
	const pending = createPendingHostCache<string, 'hit'>();
	exact.getOrCompute('key', 'v1', token, async () => 'hit' as const, () => true);
	pending.getOrCompute('key', 'v1', token, async () => 'hit' as const);
	// @ts-expect-error Удерживающий кэш принимает только hit.
	exact.getOrCompute('key', 'v1', token, async () => 'miss' as const, () => true);
	// @ts-expect-error Выполняющееся чтение принимает только hit.
	pending.getOrCompute('key', 'v1', token, async () => 'miss' as const);
	// @ts-expect-error Нельзя расширять тип результата записываемого кэша.
	const wide: ReturnType<typeof createHostCache<string, string>> = exact;
	// @ts-expect-error То же ограничение для выполняющихся чтений.
	const widePending: ReturnType<typeof createPendingHostCache<string, string>> = pending;
	void [wide, widePending];
}
void checkTypes;
