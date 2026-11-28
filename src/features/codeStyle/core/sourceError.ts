import { inspect } from 'node:util';

/** Source read failures must not become ordinary rule failures. */
export class SourceDataError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = 'SourceDataError';
	}
}
export function sourceError(error: unknown, code = 'sourceReadFailed'): SourceDataError {
	if (error instanceof SourceDataError) { return error; }
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error :
		inspect(error, { depth: 0, customInspect: false });
	return new SourceDataError(code, message);
}
