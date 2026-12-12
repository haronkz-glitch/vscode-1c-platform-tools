import { SourceDataError } from '../../features/codeStyle/core/sourceError';

export function ruleCancellation<T extends { readonly isCancellationRequested: boolean }>(cancellation: T) {
	return {
		cancellation,
		checkCancellation: () => {
			if (cancellation.isCancellationRequested) { throw new SourceDataError('cancelled', 'Операция отменена.'); }
		},
	};
}
