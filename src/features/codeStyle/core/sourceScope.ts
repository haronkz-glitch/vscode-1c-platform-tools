import * as vscode from 'vscode';

/** Snapshots are replaced atomically; an in-flight scan keeps its original generations. */
export class SourceSnapshot {
	constructor(readonly revision: number, readonly disabled: ReadonlySet<string> | undefined,
		readonly generations: ReadonlyMap<string, number>, readonly validityGeneration: number) {}

	enabled(key: string): boolean { return this.disabled !== undefined && !this.disabled.has(key); }
	generation(key: string): number { return this.generations.get(key) ?? this.validityGeneration; }
	current(key: string, generation: number): boolean {
		return this.enabled(key) && this.generation(key) === generation;
	}
}

const initial = new SourceSnapshot(0, new Set(), new Map(), 0);

export class SourceScope implements vscode.Disposable {
	private readonly projects = new Map<string, SourceSnapshot>();
	private readonly changed = new vscode.EventEmitter<string>();
	snapshot(projectKey: string): SourceSnapshot { return this.projects.get(projectKey) ?? initial; }

	apply(projectKey: string, disabled: ReadonlySet<string> | undefined, knownKeys: readonly string[] = []) {
		const previous = this.projects.get(projectKey);
		if (!previous) {
			this.projects.set(projectKey, new SourceSnapshot(0, disabled && new Set(disabled), new Map(), 0));
			return { changed: false, enabled: [], disabled: [] };
		}
		const validityChanged = (disabled === undefined) !== (previous.disabled === undefined);
		const candidates = new Set([...(previous.disabled ?? []), ...(disabled ?? []), ...(validityChanged ? knownKeys : [])]);
		const enabledKeys: string[] = [], disabledKeys: string[] = [];
		for (const key of candidates) {
			const enabled = disabled !== undefined && !disabled.has(key);
			if (enabled !== previous.enabled(key)) { (enabled ? enabledKeys : disabledKeys).push(key); }
		}
		if (!validityChanged && !enabledKeys.length && !disabledKeys.length) {
			return { changed: false, enabled: enabledKeys, disabled: disabledKeys };
		}
		const revision = previous.revision + 1;
		const generations = validityChanged ? new Map<string, number>() : new Map(previous.generations);
		for (const key of [...enabledKeys, ...disabledKeys]) { generations.set(key, revision); }
		this.projects.set(projectKey, new SourceSnapshot(revision, disabled && new Set(disabled), generations,
			validityChanged ? revision : previous.validityGeneration));
		this.changed.fire(projectKey);
		return { changed: true, enabled: enabledKeys, disabled: disabledKeys };
	}

	/** Inventory may cover several roots; targets listen only to their own source and run. */
	watch(projectKey: string, keys: readonly string[], snapshot: SourceSnapshot, run: vscode.CancellationToken) {
		const source = new vscode.CancellationTokenSource();
		const refresh = () => {
			const live = this.snapshot(projectKey);
			if (run.isCancellationRequested || keys.some(key => !live.current(key, snapshot.generation(key)))) {
				source.cancel();
			}
		};
		const selection = this.changed.event(key => { if (key === projectKey) { refresh(); } });
		const parent = run.onCancellationRequested(() => source.cancel());
		refresh();
		return { token: source.token, dispose() { selection.dispose(); parent.dispose(); source.dispose(); } };
	}

	removeProject(key: string): void { this.projects.delete(key); }
	dispose(): void { this.changed.dispose(); this.projects.clear(); }
}
