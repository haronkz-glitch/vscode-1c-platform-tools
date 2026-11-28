import * as assert from 'node:assert/strict';
import * as asyncHooks from 'node:async_hooks';
import * as vscode from 'vscode';
import * as types from '../../features/codeStyle/core/types';
import { ScanWorkQueue, workCancelled } from '../../features/codeStyle/core/scanWorkQueue';
import { deferred, token } from './helpers';
import { loadSubject } from './loadSubject';

const turn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

suite('Code Style: общий диспетчер', () => {
	for (const limit of [1, 2, 8]) {
		test('Поздние метаданные получают ближайший слот, общий лимит ' + limit, async () => {
			const queue = new ScanWorkQueue();
			const gates = Array.from({ length: limit * 2 }, () => deferred<void>());
			const order: string[] = [];
			let active = 0, peak = 0;
			const enter = (label: string): void => {
				order.push(label);
				peak = Math.max(peak, ++active);
			};
			const pending = gates.map((gate, i) => queue.run('bsl-' + (i % 2), 'bsl', limit, token, async () => {
				enter('bsl-' + i);
				await gate.promise;
				active--;
			}));
			try {
				await turn();
				assert.equal(active, limit);
				const metadata = queue.run('metadata', 'metadata', limit, token, async () => {
					enter('metadata');
					active--;
				});
				pending.push(metadata);
				gates[0].resolve();
				await metadata;
				assert.equal(order[limit], 'metadata');
				assert.equal(peak, limit);
			} finally {
				gates.forEach(gate => gate.resolve());
				await Promise.allSettled(pending);
				queue.dispose();
			}
		});
	}

	test('Лимит 1 чередует готовые очереди и сохраняет FIFO внутри вида', async () => {
		const queue = new ScanWorkQueue();
		const order: string[] = [];
		try {
			await Promise.all([
				...Array.from({ length: 4 }, (_, i) => queue.run('bsl', 'bsl', 1, token, async () => order.push('bsl-' + i))),
				...Array.from({ length: 4 }, (_, i) => queue.run('metadata', 'metadata', 1, token, async () => order.push('metadata-' + i))),
			]);
			assert.deepEqual(order, ['bsl-0', 'metadata-0', 'bsl-1', 'metadata-1', 'bsl-2', 'metadata-2', 'bsl-3', 'metadata-3']);
		} finally { queue.dispose(); }
	});

	test('Ожидающий меньший лимит блокирует новые допуски до освобождения слотов', async () => {
		const queue = new ScanWorkQueue();
		const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
		const active: string[] = [];
		const add = (id: string, kind: types.SourceKind, limit: number, gate?: Promise<void>) =>
			queue.run(id, kind, limit, token, async () => {
				active.push(id);
				await gate;
				active.splice(active.indexOf(id), 1);
			});
		const pending = [add('first', 'bsl', 2, gates[0].promise), add('second', 'bsl', 2, gates[1].promise)];
		try {
			await turn();
			assert.deepEqual(active, ['first', 'second']);
			pending.push(add('small', 'metadata', 1, gates[2].promise), add('large', 'bsl', 8));
			gates[0].resolve();
			await turn();
			await turn();
			assert.deepEqual(active, ['second']);
			gates[1].resolve();
			await turn();
			await turn();
			assert.deepEqual(active, ['small']);
		} finally {
			gates.forEach(gate => gate.resolve());
			await Promise.allSettled(pending);
			queue.dispose();
		}
	});

	test('ID-012-06-0018: порции общего pump уступают event loop, один pump запланирован', async () => {
		const scheduled = new Set<NodeJS.Immediate>();
		const subject = await loadSubject<typeof import('../../features/codeStyle/core/scanWorkQueue')>('core/scanWorkQueue.ts', {
			'node:async_hooks': asyncHooks, './types': types,
		}, {
			setImmediate: (callback: () => void) => {
				assert.equal(scheduled.size, 0);
				const id = setImmediate(() => { scheduled.delete(id); callback(); });
				scheduled.add(id);
				return id;
			},
			clearImmediate: (id: NodeJS.Immediate) => { scheduled.delete(id); clearImmediate(id); },
		});
		const queue = new subject.ScanWorkQueue();
		const order: string[] = [];
		try {
			const pending = Array.from({ length: 8 }, (_, i) =>
				queue.run('run-' + i, i % 2 ? 'metadata' : 'bsl', 2, token, async () => order.push(String(i))));
			assert.equal(order.length, 0);
			assert.equal(scheduled.size, 1);
			setImmediate(() => order.push('event-loop'));
			await Promise.all(pending);
			assert.deepEqual(order, ['0', '1', 'event-loop', '2', '3', '4', '5', '6', '7']);
			const waiting = queue.run('dispose', 'bsl', 2, token, async () => assert.fail('Работа после dispose'));
			const outcome = assert.rejects(waiting, error => error === subject.workCancelled);
			queue.dispose();
			assert.equal(scheduled.size, 0);
			await outcome;
			await assert.rejects(queue.run('disposed', 'metadata', 2, token, async () => []), error => error === subject.workCancelled);
		} finally { queue.dispose(); }
	});

	test('Ошибка освобождает слот, отмена удаляет ожидающие операции обоих видов', async () => {
		const queue = new ScanWorkQueue();
		const source = new vscode.CancellationTokenSource();
		const gate = deferred<void>();
		const context = new asyncHooks.AsyncLocalStorage<string>();
		const first = context.run('first', () => queue.run('first', 'bsl', 1, token, async () => {
			assert.equal(context.getStore(), 'first');
			await gate.promise;
			throw new Error('first failed');
		}));
		const failed = assert.rejects(first, /first failed/);
		const cancelled = (['bsl', 'metadata'] as const).map(kind => assert.rejects(
			queue.run('cancelled', kind, 1, source.token, async () => assert.fail('Отменённый callback')),
			error => error === workCancelled));
		const last = context.run('last', () => queue.run('last', 'metadata', 1, token, async () => context.getStore()));
		try {
			source.cancel();
			await Promise.all(cancelled);
			gate.resolve();
			await failed;
			assert.equal(await last, 'last');
		} finally {
			source.cancel();
			gate.resolve();
			await Promise.allSettled([failed, ...cancelled, last]);
			source.dispose();
			queue.dispose();
		}
	});
});
