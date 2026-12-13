import * as vscode from 'vscode';
import { SourceDataError } from '../../core/sourceError';

type Token = vscode.CancellationToken;
export type Entry<T> = {
	stamp: string;
	value: Promise<T>;
	pending?: { source: vscode.CancellationTokenSource; consumers: number };
};

// In a live shared map only successful, reusable entries remain after pending is cleared.
export function readyEntry<T>(entry: Entry<T> | undefined): Entry<T> | undefined {
	return entry?.pending ? undefined : entry;
}

export function checkCancellation(token: Token): void {
	if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
}

/** Share in-flight reads without propagating the first caller's cancellation to other targets. */
export async function shared<T>(cache: Map<string, Entry<T>>, key: string, stamp: string, token: Token,
	read: (token: Token) => Promise<T>, reusable: (value: T) => boolean): Promise<T> {
	checkCancellation(token);
	let entry = cache.get(key);
	if (entry?.stamp !== stamp) {
		const source = new vscode.CancellationTokenSource();
		const current: Entry<T> = {
			stamp, pending: { source, consumers: 0 },
			value: Promise.resolve().then(() => read(source.token)).then(value => {
				if (!reusable(value) && cache.get(key) === current) { cache.delete(key); }
				return value;
			}).catch(error => {
				if (cache.get(key) === current) { cache.delete(key); }
				throw error;
			}).finally(() => {
				current.pending = undefined;
				source.dispose();
			}),
		};
		cache.set(key, current);
		entry = current;
	}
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
			if (cache.get(key) === entry) { cache.delete(key); }
			pending.source.cancel();
		}
	}
}
