import type { CancellationToken, Disposable } from 'vscode';

export class FlagToken implements CancellationToken {
	private cancelled = false;
	private readonly listeners = new Set<() => void>();
	constructor(private readonly flags: Int32Array, private readonly index = 0) {}

	get isCancellationRequested(): boolean {
		return this.cancelled || !!(Atomics.load(this.flags, 0) || (this.index && Atomics.load(this.flags, this.index)));
	}
	readonly onCancellationRequested: CancellationToken['onCancellationRequested'] = (fn, thisArg, disposables) => {
		const notify = () => fn.call(thisArg, undefined);
		const sub: Disposable = { dispose: () => { this.listeners.delete(notify); } };
		this.listeners.add(notify);
		disposables?.push(sub);
		if (this.isCancellationRequested) { queueMicrotask(() => this.refresh()); }
		return sub;
	};
	refresh(): void {
		if (this.isCancellationRequested) {
			for (const fn of [...this.listeners]) { if (this.listeners.delete(fn)) { fn(); } }
		}
	}
	cancel(): void { this.cancelled = true; this.refresh(); }
	clear(): void { this.listeners.clear(); }
}
