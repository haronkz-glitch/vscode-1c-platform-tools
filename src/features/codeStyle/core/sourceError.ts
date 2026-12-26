import { inspect } from 'node:util';
import type { PairStatus } from './types';

/** Source read failures must not become ordinary rule failures. */
export class SourceDataError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = 'SourceDataError';
	}
}

// Устаревший снимок нельзя восстановить повторным чтением внутри той же цели.
export function isStaleSource(error: unknown): boolean {
	return error instanceof SourceDataError && error.code === 'staleSource';
}

export function checkCancellation(token: { readonly isCancellationRequested: boolean }): void {
	if (token.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
}

export function sourceError(error: unknown, code = 'sourceReadFailed'): SourceDataError {
	if (error instanceof SourceDataError) { return error; }
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error :
		inspect(error, { depth: 0, customInspect: false });
	return new SourceDataError(code, message);
}

export function errorStatus(code: string): PairStatus {
	switch (code) {
		case 'cancelled': return 'cancelled';
		case 'unsupportedSource': return 'unsupported';
		case 'dirtySource': case 'staleSource': return 'stale';
		default: return 'error';
	}
}
