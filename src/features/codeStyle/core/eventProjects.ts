import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { sameOrUnder } from '../../../shared/projectLayout';
import { logger } from '../../../shared/logger';
import { onDidChangeProjectLayout } from '../../../shared/projectLayoutWatch';
import { onDidChangeProjects, projectsSnapshot } from '../../../shared/workspaceProjects';
import { isExcludedBslFile, projectsForWorkspace, sourceRoots } from '../sources/projectSource';
import { projectKeyOf } from './identity';
import type { RuleRegistry } from './ruleRegistry';
import type { SettingsProvider } from './settings';
import type { IssueStore } from './issueStore';
import type { ScanScheduler } from './scheduler';
import type { ProjectRef, ProjectSettings, SourceKind, SourceRef } from './types';

const log = logger.scope('code-style');
export interface KnownProject {
	project: ProjectRef;
	signature: string;
	unconfirmed: readonly SourceRef[];
	settings?: ProjectSettings;
	kinds: readonly SourceKind[];
	watchers?: vscode.Disposable;
}

export interface SettingsChangedEvent { readonly projectKey: string }

/** Layout discovery can omit a source when its marker is temporarily unreadable. */
async function markerMayExist(source: SourceRef): Promise<boolean> {
	try { return (await fs.stat(source.entry)).isFile(); }
	catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code !== 'ENOENT' && code !== 'ENOTDIR';
	}
}

function ownerOf(sources: readonly SourceRef[]): (file: string) => string | undefined {
	const sorted = [...sources].sort((a, b) => b.root.length - a.root.length);
	return file => sorted.find(source => sameOrUnder(file, source.root))?.key;
}

/** Keeps resolved workspace boundaries and owns the watchers for their source roots. */
export class EventProjects implements vscode.Disposable {
	readonly known = new Map<string, KnownProject>();
	private readonly subscriptions: vscode.Disposable[];
	ready?: Promise<void>;
	private serial = 0;
	private waitingForDiscovery = false;
	private disposed = false;

	constructor(
		private readonly rules: RuleRegistry,
		private readonly settings: SettingsProvider,
		private readonly store: IssueStore,
		private readonly scheduler: ScanScheduler,
		private readonly onFileChanged: (uri: vscode.Uri, created?: boolean) => void,
		private readonly onFileDeleted: (uri: vscode.Uri) => void,
		private readonly onSettingsChanged: (event: SettingsChangedEvent) => void,
	) {
		this.subscriptions = [
			onDidChangeProjectLayout(() => this.refresh()),
			onDidChangeProjects(() => {
				// Completing listProjects can emit this event before its discovery promise resolves.
				if (this.waitingForDiscovery && projectsSnapshot().complete) {
					this.waitingForDiscovery = false;
					return;
				}
				this.refresh();
			}),
			vscode.workspace.onDidChangeConfiguration(event => this.configurationChanged(event)),
		];
		this.refresh();
	}
	owner(file: string): KnownProject | undefined {
		let found: KnownProject | undefined;
		for (const entry of this.known.values()) {
			if ((!found || entry.project.root.length > found.project.root.length) && sameOrUnder(file, entry.project.root)) {
				found = entry;
			}
		}
		return found;
	}
	auto(known: KnownProject, kind?: SourceKind): boolean {
		return !!known.settings?.scanOnSave && (kind ? known.kinds.includes(kind) : known.kinds.length > 0);
	}
	private watch(known: KnownProject): void {
		known.kinds = known.settings ? [...new Set(this.rules.select(known.settings).flatMap(rule => rule.sourceKinds))] : [];
		if (!known.kinds.length) {
			known.watchers?.dispose();
			known.watchers = undefined;
			return;
		}
		if (known.watchers) { return; }
		const watchers: vscode.Disposable[] = [];
		const roots = [...sourceRoots(known.project), ...known.unconfirmed].map(source => source.root);
		for (const root of new Set(roots)) {
			// readRelated accepts any file in a source. Filter non-targets against Store's reverse index.
			const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**/*'));
			watchers.push(watcher, watcher.onDidChange(this.onFileChanged),
				watcher.onDidCreate(uri => this.onFileChanged(uri, true)),
				watcher.onDidDelete(this.onFileDeleted));
		}
		known.watchers = vscode.Disposable.from(...watchers);
	}
	refresh(): void {
		if (!this.disposed && this.rules.list().length) { this.ready = this.refreshProjects(); }
	}
	rulesChanged(ids: readonly string[], first: boolean): void {
		const registered = ids.filter(id => this.rules.get(id));
		for (const known of this.known.values()) {
			const settings = this.settings.safeRead(known.project.root).settings;
			known.settings = settings;
			this.store.setRuleRevisions(known.project.key, Object.fromEntries(registered.map(id => [id, settings?.rules[id]?.revision])), false);
			this.watch(known);
		}
		if (first) { this.ready = this.refreshProjects(false); }
	}
	private async refreshProjects(schedule = true): Promise<void> {
		const serial = ++this.serial;
		this.waitingForDiscovery = !schedule && !projectsSnapshot().complete;
		try {
			const projects = await projectsForWorkspace();
			if (this.disposed || serial !== this.serial) { return; }
			this.waitingForDiscovery = false;
			const complete = projectsSnapshot().complete;
			const present = new Set(projects.map(project => project.key));
			for (const project of projects) {
				const cfg = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(project.root));
				const sources = sourceRoots(project);
				const signature = JSON.stringify([
					sources.map(root => [root.key, root.entry]).sort(), project.excludedRoots.map(projectKeyOf).sort(),
					cfg.get('artifacts.exclude', []), cfg.get('path.out', 'build'), cfg.get('test.directoryName', 'tests'),
				]);
				const old = this.known.get(project.key);
				if (old && (!complete || (old.signature === signature && !old.unconfirmed.length))) { continue; }
				const previous = old ? [...sourceRoots(old.project), ...old.unconfirmed] : [];
				const currentKeys = new Set(sources.map(source => source.key));
				const missing = previous.filter(source => !currentKeys.has(source.key));
				const uncertain = await Promise.all(missing.map(markerMayExist));
				if (this.disposed || serial !== this.serial) { return; }
				const unconfirmed = missing.filter((_, index) => uncertain[index]);
				if (old?.signature === signature && unconfirmed.length === old.unconfirmed.length) { continue; }
				old?.watchers?.dispose();
				const known: KnownProject = { project, signature, unconfirmed, kinds: [], settings: this.settings.safeRead(project.root).settings };
				this.known.set(project.key, known);
				this.watch(known);
				if (old) {
					const previousOwner = ownerOf(previous);
					const currentOwner = ownerOf([...sources, ...unconfirmed]);
					const owns = (file: string, key: string | undefined): boolean => key !== undefined &&
						!project.excludedRoots.some(root => sameOrUnder(file, root)) && currentOwner(file) === key;
					this.store.invalidateLayout(project.key, (target, dependencies) => {
						const file = vscode.Uri.parse(target.uri).fsPath;
						return owns(file, target.sourceKey) &&
							(target.sourceKind !== 'bsl' || !isExcludedBslFile(project, file)) &&
							dependencies.every(uri => {
								const dependency = vscode.Uri.parse(uri).fsPath;
								return owns(dependency, previousOwner(dependency));
							});
					});
					this.scheduler.cancelProject(project.key);
				}
				if (schedule && this.auto(known)) { this.scheduler.schedule(project.root); }
			}
			if (complete) {
				for (const [key, old] of this.known) {
					if (present.has(key)) { continue; }
					old.watchers?.dispose();
					this.known.delete(key);
					this.scheduler.cancelProject(key);
					this.store.removeProject(key);
				}
			}
		} catch (error) {
			if (serial === this.serial) { this.waitingForDiscovery = false; }
			log.error('Событие проектов: ' + (error instanceof Error ? error.stack ?? error.message : error));
		}
	}
	private configurationChanged(event: vscode.ConfigurationChangeEvent): void {
		const section = '1c-platform-tools.codeStyle';
		if (this.disposed || !event.affectsConfiguration(section)) { return; }
		const snapshot = projectsSnapshot();
		const roots = new Set([...this.known.keys(), ...[...snapshot.projects, ...snapshot.candidates].map(p => projectKeyOf(p.root))]);
		for (const folder of vscode.workspace.workspaceFolders ?? []) {
			if (folder.uri.scheme === 'file' && ![...roots].some(root => sameOrUnder(root, folder.uri.fsPath))) {
				roots.add(projectKeyOf(folder.uri.fsPath));
			}
		}
		for (const root of roots) {
			if (!event.affectsConfiguration(section, vscode.Uri.file(root))) { continue; }
			try {
				if (this.rules.list().length) {
					const known = this.known.get(root);
					const settings = this.settings.safeRead(known?.project.root ?? root).settings;
					const revisions = Object.fromEntries(this.rules.list().map(rule => [rule.id, settings?.rules[rule.id]?.revision]));
					const changed = new Set(this.store.setRuleRevisions(root, revisions));
					const wasAutomatic = known && this.auto(known);
					if (known) {
						for (const [id, revision] of Object.entries(revisions)) {
							if (known.settings?.rules[id]?.revision !== revision) { changed.add(id); }
						}
						known.settings = settings;
						this.watch(known);
					}
					if (!settings?.enabled) { this.scheduler.cancelProject(root); }
					else {
						if (changed.size) { this.scheduler.cancelRules(root, [...changed]); }
						if (!settings.scanOnSave) {
							if (wasAutomatic) { this.scheduler.cancelProject(root, true); }
						} else if (known && this.auto(known)) {
							if (!wasAutomatic) { this.scheduler.schedule(known.project.root); }
							else {
								const enabled = [...changed].filter(id => settings.rules[id]?.enabled);
								if (enabled.length) { this.scheduler.schedule(known.project.root, undefined, enabled); }
							}
						}
					}
				}
				this.onSettingsChanged({ projectKey: root });
			} catch (error) { log.error('Изменение Code Style settings: ' + String(error)); }
		}
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		for (const known of this.known.values()) { known.watchers?.dispose(); }
		for (const disposable of this.subscriptions) { disposable.dispose(); }
		this.known.clear();
	}
}
