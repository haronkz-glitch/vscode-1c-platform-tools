import type * as vscode from 'vscode';

export class Signal<T> {
	private readonly listeners = new Set<(value: T) => unknown>();

	readonly event: vscode.Event<T> = (listener, context, subscriptions) => {
		const receive = (value: T) => listener.call(context, value);
		this.listeners.add(receive);
		const subscription = { dispose: () => this.listeners.delete(receive) };
		subscriptions?.push(subscription);
		return subscription;
	};

	fire(value: T): void {
		for (const listener of [...this.listeners]) {
			try { listener(value); } catch { /* Observers are independent of the transaction. */ }
		}
	}

	dispose(): void { this.listeners.clear(); }
}
