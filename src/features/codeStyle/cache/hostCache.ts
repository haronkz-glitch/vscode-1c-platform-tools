import type * as vscode from 'vscode';
import { checkCancellation, SourceDataError } from '../core/sourceError';
import { deleteIfCurrent, getOrCreate } from './internal';

import { FlagToken } from '../core/flagToken';

export class LocalCancellation {
	private readonly flags = new Int32Array(1);
	readonly token = new FlagToken(this.flags);
	cancel() { this.flags[0] = 1; this.token.refresh(); }
	dispose() { this.token.clear(); }
}

type Token = vscode.CancellationToken;
type Args<K, T> = [key: K, stamp: string, token: Token, read: (active: Token) => Promise<NoInfer<T>>];
type PendingArgs<K, T> = [key: K, stamp: string, token: Token, read: (active: Token, isCurrent: () => boolean) => Promise<NoInfer<T>>];
type Entry<T> = {
	stamp: string;
	value: Promise<T>;
	pending?: { source: LocalCancellation; consumers: number };
};

async function shared<K extends string, T>(cache: Map<K, Entry<T>>, key: K, stamp: string, token: Token,
	read: (active: Token, isCurrent: () => boolean) => Promise<NoInfer<T>>, reusable?: (value: T) => boolean): Promise<T> {
	checkCancellation(token);
	const entry = getOrCreate(cache, key, () => {
		const source = new LocalCancellation();
		const current: Entry<T> = {
			stamp, pending: { source, consumers: 0 },
			value: Promise.resolve().then(() => read(source.token, () => cache.get(key) === current)).then(value => {
				if (!reusable?.(value)) { deleteIfCurrent(cache, key, current); }
				return value;
			}).catch(error => {
				deleteIfCurrent(cache, key, current);
				throw error;
			}).finally(() => {
				current.pending = undefined;
				source.dispose();
			}),
		};
		return current;
	}, cached => cached.stamp === stamp);
	const pending = entry.pending;
	if (!pending) { return entry.value; }
	pending.consumers++;
	let listener: vscode.Disposable | undefined;
	const cancelled = new Promise<never>((_, reject) => {
		listener = token.onCancellationRequested(() => reject(new SourceDataError('cancelled', 'Операция отменена.')));
	});
	try {
		const value = await Promise.race([entry.value, cancelled]);
		checkCancellation(token);
		return value;
	} finally {
		listener?.dispose();
		if (!--pending.consumers && entry.pending) {
			deleteIfCurrent(cache, key, entry);
			pending.source.cancel();
		}
	}
}

class HostCache<K extends string, T> {
	readonly #entries = new Map<K, Entry<T>>();

	readonly getOrCompute: (...args: [...Args<K, T>, reusable: (value: T) => boolean]) => Promise<T> =
		(key, stamp, token, read, reusable) => shared(this.#entries, key, stamp, token, read, reusable);

	peekReady(key: K): Promise<T> | undefined {
		const entry = this.#entries.get(key);
		return entry?.pending ? undefined : entry?.value;
	}

	copyReadyFrom(prior: HostCache<K, T>, token: Token, include: (key: K) => boolean): void {
		for (const [key, entry] of prior.#entries) {
			checkCancellation(token);
			if (!entry.pending && include(key)) { this.#entries.set(key, entry); }
		}
	}
}

export function createHostCache<K extends string, T>() {
	return new HostCache<K, T>();
}

export function createPendingHostCache<K extends string, T>(): {
	readonly getOrCompute: (...args: PendingArgs<K, T>) => Promise<T>;
} {
	const cache = new Map<K, Entry<T>>();
	return { getOrCompute: (key, stamp, token, read) => shared(cache, key, stamp, token, read) };
}
