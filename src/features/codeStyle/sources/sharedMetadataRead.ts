import type * as vscode from 'vscode';
import { SourceDataError } from '../core/sourceError';

type Token = vscode.CancellationToken;
export type Entry<T> = { stamp: string; value: Promise<T> };

export function checkCancellation(token: Token): void {
	if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
}

/** Share in-flight reads without propagating the first caller's cancellation to other targets. */
export async function shared<T>(cache: Map<string, Entry<T>>, key: string, stamp: string, token: Token,
	read: () => Promise<T>, reusable: (value: T) => boolean): Promise<T> {
	checkCancellation(token);
	const previous = cache.get(key);
	const entry = previous?.stamp === stamp ? previous : {
		stamp, value: read().catch(error => { checkCancellation(token); throw error; }),
	};
	cache.set(key, entry);
	try {
		const value = await entry.value;
		if (!reusable(value) && cache.get(key) === entry) { cache.delete(key); }
		checkCancellation(token);
		return value;
	} catch (error) {
		if (cache.get(key) === entry) { cache.delete(key); }
		checkCancellation(token);
		if (entry === previous && error instanceof SourceDataError && error.code === 'cancelled') {
			return shared(cache, key, stamp, token, read, reusable);
		}
		throw error;
	}
}
