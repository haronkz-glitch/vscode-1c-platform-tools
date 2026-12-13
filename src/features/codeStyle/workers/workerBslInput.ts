import { readFileSync } from 'node:fs';
import type { CancellationToken } from 'vscode';
import { freezeSnapshot } from '../core/freezeSnapshot';
import { SourceDataError, sourceError } from '../core/sourceError';
import type { DecodedBslTarget, ExecuteTarget, RequestSource, WorkerBslReadReceipt } from '../core/requests/targetData';
import type { TargetSnapshot } from '../contracts/targets';
import { isUtf8BomCandidate, tryDecodeUtf8Bom } from '../sources/bsl/bslDecoding';
import type { WorkerBslTiming } from './workerProtocol';

const cancelled = () => new SourceDataError('cancelled', 'Операция отменена.');

export function createWorkerBslInput(task: ExecuteTarget, input: NonNullable<ExecuteTarget['bslInput']>,
	token: CancellationToken, source: RequestSource, timing?: WorkerBslTiming) {
	const { target: { uri }, sourceVersion: version } = task;
	let active: { token: CancellationToken; source: RequestSource } | undefined = { token, source };
	let snapshot: Promise<TargetSnapshot> | undefined;
	let receipt: WorkerBslReadReceipt | undefined;
	let textReadyAt: number | undefined;

	async function read(ruleId: string, { token, source }: NonNullable<typeof active>): Promise<TargetSnapshot> {
		const assertActive = () => { if (token.isCancellationRequested) { throw cancelled(); } };
		try {
			assertActive();
			const readStart = timing ? performance.now() : 0;
			let bytes: Uint8Array;
			try { bytes = readFileSync(input.fsPath); }
			finally {
				if (timing) { timing.localReadMs = performance.now() - readStart; }
			}
			assertActive();
			const decodeStart = timing ? performance.now() : 0;
			let text = tryDecodeUtf8Bom(bytes);
			if (timing) {
				timing.bslBytes = bytes.byteLength;
				timing.nativeDecodeMs = performance.now() - decodeStart;
				timing.bslRoute = text === undefined ? 'fallback' : 'fast';
				timing.strictDecodeFailures = Number(text === undefined && isUtf8BomCandidate(bytes));
				timing.bslDecoded = false;
			}
			if (text === undefined) {
				const fallbackStart = timing ? performance.now() : 0;
				try {
					const decoded = await source(ruleId, { kind: 'decodeBslTarget', bytes: new Uint8Array(bytes) }) as DecodedBslTarget;
					assertActive();
					text = decoded.text;
				} finally {
					if (timing) { timing.fallbackWaitMs = performance.now() - fallbackStart; }
				}
			}
			assertActive();
			if (timing) {
				timing.bslDecoded = true;
				textReadyAt = performance.now();
			}
			receipt = { state: 'read', uri, version };
			return freezeSnapshot({ kind: 'bsl', uri, version, text });
		} catch (error) {
			const reason = token.isCancellationRequested ? cancelled() : sourceError(error);
			receipt = { state: 'failed', uri, version, code: reason.code };
			throw reason;
		}
	}

	return {
		readTarget: (ruleId: string) => active ? snapshot ??= read(ruleId, active) : Promise.reject(cancelled()),
		async finish(): Promise<WorkerBslReadReceipt> {
			active = undefined;
			const pending = snapshot;
			snapshot = undefined;
			if (pending) { await pending.catch(() => {}); }
			if (timing && textReadyAt !== undefined) { timing.computeAfterTextMs = performance.now() - textReadyAt; }
			const result = receipt ?? { state: 'unused' };
			receipt = undefined;
			return result;
		},
	};
}
