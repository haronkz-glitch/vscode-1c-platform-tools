export const CANCEL_GRACE_MS = 100;
const RUNNING = 0;
export const RESULT_POSTED = 1;
export const STOPPING = 2;

export function assignmentFlags(ruleCount: number, dispatched: boolean): Int32Array<SharedArrayBuffer> {
	const words = 1 + ruleCount + (dispatched ? 1 : 0);
	return new Int32Array(new SharedArrayBuffer(words * Int32Array.BYTES_PER_ELEMENT));
}

// Dispatch may filter rules, so only the original buffer determines the lifecycle index.
export function claimAssignment(flags: Int32Array, state: typeof RESULT_POSTED | typeof STOPPING): boolean {
	return Atomics.compareExchange(flags, flags.length - 1, RUNNING, state) === RUNNING;
}
