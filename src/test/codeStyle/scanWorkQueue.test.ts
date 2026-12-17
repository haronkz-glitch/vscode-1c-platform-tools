import * as assert from 'node:assert/strict';
import * as asyncHooks from 'node:async_hooks';
import * as vscode from 'vscode';
import type * as targets from '../../features/codeStyle/contracts/targets';
import * as kindQueues from '../../features/codeStyle/core/kindQueues';
import { ScanWorkQueue, workCancelled } from '../../features/codeStyle/core/scanWorkQueue';
import { deferred, token } from './helpers';
import { loadSubject } from './loadSubject';

const turn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

suite('Code Style: общий диспетчер', () => {
	for (const early of ['bsl', 'metadata'] as const) {
		test('ID-013-08-0020/0022: восемь подготовок, четыре исполнения, поздняя очередь после ' + early, async () => {
			const changed = new vscode.EventEmitter<void>();
			let available = 4, admitted = 0;
			const pool = { start: async () => {}, restoreAndCountAvailable() { return available; }, onDidChangeCapacity: changed.event };
			const queue = new ScanWorkQueue(pool);
			const late = early === 'bsl' ? 'metadata' : 'bsl';
			const tasks = Array.from({ length: 9 }, () => ({
				prepare: deferred<void>(), started: deferred<void>(), compute: deferred<void>(), commit: deferred<void>(),
			}));
			const order: number[] = [], allSlots = deferred<void>(), ninth = deferred<void>();
			const submit = (id: number, kind: targets.SourceKind) => queue.run('project-' + id % 2, kind, 8, token, async () => {
				admitted++;
				if (admitted === 8) { allSlots.resolve(); }
				if (id === 8) { ninth.resolve(); }
				const task = tasks[id];
				await task.prepare.promise;
				await queue.ready(kind, token, async () => {
					assert.ok(available > 0);
					available--;
					order.push(id);
					task.started.resolve();
					await task.compute.promise;
					available++;
					changed.fire();
				});
				await task.commit.promise;
			});
			const runs = tasks.slice(0, 8).map((_, id) => submit(id, id === 7 ? late : early));
			try {
				await allSlots.promise;
				runs.push(submit(8, early));
				tasks.slice(0, 7).forEach(task => task.prepare.resolve());
				await tasks[3].started.promise;
				assert.deepEqual(order, [0, 1, 2, 3]);
				tasks[7].prepare.resolve();
				tasks[0].compute.resolve();
				await tasks[7].started.promise;
				tasks[1].compute.resolve();
				await tasks[4].started.promise;
				assert.deepEqual(order, [0, 1, 2, 3, 7, 4]);
				assert.equal(admitted, 8);
				tasks[8].prepare.resolve();
				tasks[0].commit.resolve();
				await ninth.promise;
				assert.equal(admitted, 9);
			} finally {
				for (const task of tasks) { task.prepare.resolve(); task.compute.resolve(); task.commit.resolve(); }
				await Promise.allSettled(runs);
				queue.dispose();
				changed.dispose();
			}
		});
	}

	test('ID-038-03-0003: пул восстанавливается только для ожидающей готовой цели', async () => {
		const changed = new vscode.EventEmitter<void>(), cancel = new vscode.CancellationTokenSource();
		const waiting = deferred<void>();
		let checks = 0, available = 0;
		const queue = new ScanWorkQueue({
			async start() {}, onDidChangeCapacity: changed.event,
			restoreAndCountAvailable() { checks++; waiting.resolve(); return available; },
		});
		try {
			changed.fire();
			await turn();
			assert.equal(checks, 0);
			const pending = queue.run('a', 'bsl', 1, cancel.token, () => queue.ready('bsl', cancel.token, () => assert.fail()));
			const cancelled = assert.rejects(pending, error => error === workCancelled);
			await waiting.promise;
			cancel.cancel();
			await cancelled;
			const total = checks;
			changed.fire();
			await turn();
			assert.equal(checks, total);
			const ready = deferred<void>();
			const next = queue.run('b', 'bsl', 1, token, () => {
				ready.resolve();
				return queue.ready('bsl', token, async () => 42);
			});
			await ready.promise;
			await turn();
			assert.ok(checks > total);
			available = 1;
			changed.fire();
			assert.equal(await next, 42);
		} finally { cancel.dispose(); queue.dispose(); changed.dispose(); }
	});

	test('ID-013-08-0020: отмена во время старта пула завершает только своё ожидание', async () => {
		const changed = new vscode.EventEmitter<void>(), initialized = deferred<void>(), starting = deferred<void>();
		let available = 0, starts = 0;
		const queue = new ScanWorkQueue({
			async start() { starts++; starting.resolve(); await initialized.promise; available++; changed.fire(); },
			restoreAndCountAvailable() { return available; }, onDidChangeCapacity: changed.event,
		});
		const cancel = new vscode.CancellationTokenSource();
		const first = queue.run('a', 'bsl', 2, cancel.token, () => queue.ready('bsl', cancel.token, () => assert.fail()));
		const cancelled = assert.rejects(first, error => error === workCancelled);
		const second = queue.run('b', 'metadata', 2, token, () => queue.ready('metadata', token, async () => 42));
		try {
			await starting.promise;
			cancel.cancel();
			await cancelled;
			initialized.resolve();
			assert.equal(await second, 42);
			assert.equal(starts, 1);
		} finally {
			initialized.resolve(); cancel.dispose(); queue.dispose(); changed.dispose();
			await Promise.allSettled([cancelled, second]);
		}
	});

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
		const add = (id: string, kind: targets.SourceKind, limit: number, gate?: Promise<void>) =>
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

	test('ID-013-03-0016: отмена ожидающего малого лимита сразу открывает свободный слот', async () => {
		const queue = new ScanWorkQueue(), cancel = new vscode.CancellationTokenSource();
		const first = deferred<void>(), second = deferred<void>(), release = deferred<void>();
		const active = [first, second].map(gate => queue.run('large', 'bsl', 8, token, async () => {
			gate.resolve(); await release.promise;
		}));
		try {
			await Promise.all([first.promise, second.promise]);
			const small = assert.rejects(queue.run('small', 'metadata', 1, cancel.token, () => assert.fail()),
				error => error === workCancelled);
			const next = queue.run('large', 'bsl', 8, token, async () => 'started');
			await turn();
			cancel.cancel();
			await small;
			assert.equal(await next, 'started');
		} finally {
			cancel.dispose(); release.resolve(); await Promise.allSettled(active); queue.dispose();
		}
	});

	test('ID-012-06-0018: порции общего pump уступают event loop, один pump запланирован', async () => {
		const scheduled = new Set<NodeJS.Immediate>();
		const subject = await loadSubject<typeof import('../../features/codeStyle/core/scanWorkQueue')>('core/scanWorkQueue.ts', {
			'node:async_hooks': asyncHooks, './kindQueues': kindQueues,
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
