import { FlagToken } from './flagToken';
import { Signal } from './store/signal';
import type * as vscode from 'vscode';

/** Snapshots are replaced atomically; an in-flight scan keeps its original generations. */
function selection(revision: number, disabled: ReadonlySet<string> | undefined, generations: ReadonlyMap<string, number>,
	validityGeneration: number) {
	const enabled = (key: string) => disabled !== undefined && !disabled.has(key);
	const generation = (key: string) => generations.get(key) ?? validityGeneration;
	const snapshot = Object.freeze({
		revision, valid: disabled !== undefined, hasDisabled: !!disabled?.size, enabled, generation,
		current: (key: string, value: number) => enabled(key) && generation(key) === value,
	});
	return { snapshot, disabled, generations, validityGeneration };
}

export type SourceSnapshot = ReturnType<typeof selection>['snapshot'];
const initial = selection(0, new Set(), new Map(), 0).snapshot;

export class SourceScope implements vscode.Disposable {
	private readonly projects = new Map<string, ReturnType<typeof selection>>();
	private readonly changed = new Signal<string | undefined>();
	snapshot(projectKey: string): SourceSnapshot { return this.projects.get(projectKey)?.snapshot ?? initial; }

	exportFacts() {
		return [...this.projects].map(([key, { snapshot, disabled, generations, validityGeneration }]) =>
			({ key, revision: snapshot.revision, disabled, generations, validityGeneration }));
	}

	importFacts(facts: ReturnType<SourceScope['exportFacts']>) {
		for (const { key, revision, disabled, generations, validityGeneration } of facts) {
			this.projects.set(key, selection(revision, disabled, generations, validityGeneration));
		}
	}

	apply(projectKey: string, disabled: ReadonlySet<string> | undefined, knownKeys: readonly string[] = []) {
		const previous = this.projects.get(projectKey);
		if (!previous) {
			this.projects.set(projectKey, selection(0, disabled && new Set(disabled), new Map(), 0));
			return { changed: false, enabled: [], disabled: [] };
		}
		const validityChanged = (disabled === undefined) !== (previous.disabled === undefined);
		const candidates = new Set([...(previous.disabled ?? []), ...(disabled ?? []), ...(validityChanged ? knownKeys : [])]);
		const enabledKeys: string[] = [], disabledKeys: string[] = [];
		for (const key of candidates) {
			const enabled = disabled !== undefined && !disabled.has(key);
			if (enabled !== previous.snapshot.enabled(key)) { (enabled ? enabledKeys : disabledKeys).push(key); }
		}
		if (!validityChanged && !enabledKeys.length && !disabledKeys.length) {
			return { changed: false, enabled: enabledKeys, disabled: disabledKeys };
		}
		const revision = previous.snapshot.revision + 1;
		const generations = validityChanged ? new Map<string, number>() : new Map(previous.generations);
		for (const key of [...enabledKeys, ...disabledKeys]) { generations.set(key, revision); }
		this.projects.set(projectKey, selection(revision, disabled && new Set(disabled), generations,
			validityChanged ? revision : previous.validityGeneration));
		return { changed: true, enabled: enabledKeys, disabled: disabledKeys };
	}

	invalidate(projectKey: string, keys?: readonly string[]): void {
		const previous = this.projects.get(projectKey) ?? selection(0, new Set(), new Map(), 0);
		const revision = previous.snapshot.revision + 1;
		const generations = keys ? new Map(previous.generations) : new Map<string, number>();
		for (const key of keys ?? []) { generations.set(key, revision); }
		this.projects.set(projectKey, selection(revision, previous.disabled, generations,
			keys ? previous.validityGeneration : revision));
	}

	notify(key: string): void { this.changed.fire(key); }

	/** Inventory may cover several roots; targets listen only to their own source and run. */
	watch(projectKey: string, keys: readonly string[], snapshot: SourceSnapshot, run: vscode.CancellationToken) {
		const token = new FlagToken(new Int32Array(1));
		const refresh = () => {
			const live = this.snapshot(projectKey);
			if (run.isCancellationRequested || keys.some(key => !live.current(key, snapshot.generation(key)))) {
				token.cancel();
			}
		};
		const selection = this.changed.event(key => {
			if (key === undefined || (key === projectKey && !this.projects.has(key))) { token.cancel(); }
			else if (key === projectKey) { refresh(); }
		});
		const parent = run.onCancellationRequested(() => token.cancel());
		refresh();
		return { token, dispose() { selection.dispose(); parent.dispose(); token.clear(); } };
	}

	removeProject(key: string): void { this.projects.delete(key); }
	dispose(): void { this.projects.clear(); this.changed.fire(undefined); this.changed.dispose(); }
}
