import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { sameOrUnder } from '../../../shared/projectLayout';
import { logger } from '../../../shared/logger';
import { onDidChangeProjectLayout } from '../../../shared/projectLayoutWatch';
import { onDidChangeProjects, projectsSnapshot } from '../../../shared/workspaceProjects';
import { isExcludedBslFile, prepareProjectSources, projectsForWorkspace, sourceRoots, type PreparedProjectSources } from '../sources/projectSource';
import { projectKeyOf } from './identity';
import type { RuleRegistry } from './ruleRegistry';
import type { SettingsProvider } from './settings';
import type { IssueStore } from './issueStore';
import type { ScanScheduler } from './scheduler';
import type { CheckModeProjects } from './checkModeProjects';
import type { ProjectRef, ProjectSettings, ProjectSettingsState, SourceKind, SourceRef } from './types';

const log = logger.scope('code-style');
export interface KnownProject {
	project: ProjectRef;
	paths: PreparedProjectSources;
	signature: string;
	unconfirmed: readonly SourceRef[];
	settings?: ProjectSettings;
	kinds: readonly SourceKind[];
	watchers?: vscode.Disposable;
	gitMarkers?: vscode.Disposable;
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
	private readonly explicit = new Map<string, ProjectRef>();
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
		private readonly modes?: CheckModeProjects,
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
		if (modes) {
			this.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => modes.recheck()),
				vscode.window.onDidChangeWindowState(({ focused }) => { if (focused) { modes.recheck(); } }));
		}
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
		if (!known.settings?.scanOnSave) { return false; }
		if (kind) { return known.kinds.includes(kind); }
		const selection = this.store.sourceScope.snapshot(known.project.key);
		return known.kinds.length > 0 && known.paths.roots.some(source => selection.enabled(source.key));
	}
	afterStatus(key: string, id: string, schedule: () => void): void {
		if (!this.modes?.signal(key, id, schedule)) { schedule(); }
	}
	applySourceSettings(key: string, state: ProjectSettingsState, project?: ProjectRef): boolean {
		const known = this.known.get(key);
		if (project) { this.explicit.set(key, project); }
		const resolved = this.explicit.get(key) ?? known?.project;
		if (resolved) { this.modes?.configure(resolved, state); }
		const sources = resolved && (resolved === known?.project ? known.paths.roots : sourceRoots(resolved));
		const wasInvalid = this.store.sourceScope.snapshot(key).disabled === undefined;
		const change = this.store.sourceScope.apply(key, state.sourceError ? undefined : new Set(state.disabledSources),
			sources?.map(source => source.key));
		if (!change.changed) { return false; }
		if (known && (state.sourceError || wasInvalid)) {
			known.settings = state.settings;
			this.watch(known);
		}
		if (state.sourceError) {
			this.scheduler.cancelProject(key);
			this.store.removeSources(key);
		} else {
			if (change.disabled.length) {
				this.scheduler.cancelSources(key, change.disabled);
				this.store.removeSources(key, change.disabled);
			}
			if (change.enabled.length && state.settings?.enabled && this.rules.select(state.settings).length) {
				const current = sources && new Set(sources.map(source => source.key));
				const enabled = current ? change.enabled.filter(key => current.has(key)) : change.enabled;
				if (enabled.length) {
					this.afterStatus(key, JSON.stringify(['sources', enabled]), () => {
						const scope = this.store.sourceScope.snapshot(key);
						this.scheduler.scheduleSources(resolved?.root ?? key, enabled.filter(source => scope.enabled(source)));
					});
				}
			}
		}
		this.onSettingsChanged({ projectKey: key });
		return true;
	}
	private watch(known: KnownProject): void {
		known.kinds = known.settings ? [...new Set(this.rules.select(known.settings).flatMap(rule => rule.sourceKinds))] : [];
		const changes = this.modes?.isChanges(known.project.key);
		if (changes && this.modes && !known.gitMarkers) {
			const watchers: vscode.Disposable[] = [];
			const signal = (uri: vscode.Uri) => {
				if (uri.path.endsWith('/.git')) { this.modes!.recheck(known.project.key); }
				else if (this.modes!.ownsGitFile(known.project.key, uri.fsPath)) { this.modes!.signal(known.project.key); }
			};
			for (let dir = known.project.root; ; dir = path.dirname(dir)) {
				const pattern = dir === known.project.root ? '{.git,**/.gitignore}' : '{.git,.gitignore}';
				const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), pattern));
				watchers.push(watcher, watcher.onDidCreate(signal), watcher.onDidChange(signal), watcher.onDidDelete(signal));
				if (dir === path.dirname(dir)) { break; }
			}
			known.gitMarkers = vscode.Disposable.from(...watchers);
		} else if (!changes) { known.gitMarkers?.dispose(); known.gitMarkers = undefined; }
		if (!known.kinds.length && !changes) {
			known.watchers?.dispose();
			known.watchers = undefined;
			return;
		}
		if (known.watchers) { return; }
		const watchers: vscode.Disposable[] = [];
		const roots = [...known.paths.roots, ...known.unconfirmed].map(source => source.root);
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
			const state = this.settings.safeRead(known.project.root);
			this.applySourceSettings(known.project.key, state);
			const settings = state.settings;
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
				const paths = prepareProjectSources(project), sources = paths.roots;
				const signature = JSON.stringify([
					sources.map(root => [root.key, root.entry]).sort(), project.excludedRoots.map(projectKeyOf).sort(),
					cfg.get('artifacts.exclude', []), cfg.get('path.out', 'build'), cfg.get('test.directoryName', 'tests'),
				]);
				const old = this.known.get(project.key);
				if (old && (!complete || (old.signature === signature && !old.unconfirmed.length))) { continue; }
				const previous = old ? [...old.paths.roots, ...old.unconfirmed] : [];
				const currentKeys = new Set(sources.map(source => source.key));
				const missing = previous.filter(source => !currentKeys.has(source.key));
				const uncertain = await Promise.all(missing.map(markerMayExist));
				if (this.disposed || serial !== this.serial) { return; }
				const unconfirmed = missing.filter((_, index) => uncertain[index]);
				if (old?.signature === signature && unconfirmed.length === old.unconfirmed.length) { continue; }
				old?.watchers?.dispose();
				old?.gitMarkers?.dispose();
				const state = this.settings.safeRead(project.root);
				const known: KnownProject = { project, paths, signature, unconfirmed, kinds: [], settings: state.settings };
				this.known.set(project.key, known);
				this.explicit.delete(project.key);
				this.modes?.configure(project, state, false, !!old);
				this.applySourceSettings(project.key, state);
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
				if (schedule && state.checkMode !== 'changes' && this.auto(known)) { this.scheduler.schedule(project.root); }
			}
			if (complete) {
				for (const key of this.explicit.keys()) {
					if (!present.has(key)) { this.explicit.delete(key); this.modes?.remove(key); }
				}
				for (const [key, old] of this.known) {
					if (present.has(key)) { continue; }
					old.watchers?.dispose();
					old.gitMarkers?.dispose();
					this.modes?.remove(key);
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
		if (this.disposed) { return; }
		if (event.affectsConfiguration('git.path')) { this.modes?.recheck(); }
		if (!event.affectsConfiguration(section)) { return; }
		const snapshot = projectsSnapshot();
		const roots = new Set([...this.known.keys(), ...this.explicit.keys(), ...[...snapshot.projects, ...snapshot.candidates].map(p => projectKeyOf(p.root))]);
		for (const folder of vscode.workspace.workspaceFolders ?? []) {
			if (folder.uri.scheme === 'file' && ![...roots].some(root => sameOrUnder(root, folder.uri.fsPath))) {
				roots.add(projectKeyOf(folder.uri.fsPath));
			}
		}
		for (const root of roots) {
			if (!event.affectsConfiguration(section, vscode.Uri.file(root))) { continue; }
			try {
				const known = this.known.get(root);
				const state = this.settings.safeRead(known?.project.root ?? root);
				const scope = vscode.Uri.file(root);
				const rulesChanged = ['enabled', 'scanOnSave', 'maxConcurrency', 'categories', 'rules', 'projectRules']
					.some(name => event.affectsConfiguration(section + '.' + name, scope));
				const sourcesChanged = event.affectsConfiguration(section + '.projectDisabledSources', scope);
				if (event.affectsConfiguration(section + '.projectCheckModes', scope)) {
					const project = known?.project ?? this.explicit.get(root);
					if (project) { this.modes?.configure(project, state, true); if (known) { this.watch(known); } }
					if (!rulesChanged && !sourcesChanged) { continue; }
				}
				if (sourcesChanged && !rulesChanged) {
					this.applySourceSettings(root, state);
					continue;
				}
				if (this.rules.list().length) {
					const settings = state.settings;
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
							const enabled = wasAutomatic ? [...changed].filter(id => settings.rules[id]?.enabled) : undefined;
							if (!enabled || enabled.length) {
								this.afterStatus(root, JSON.stringify(['rules', enabled]), () => {
									if (this.auto(known)) {
										if (enabled) { this.scheduler.schedule(known.project.root, undefined, enabled); }
										else { this.scheduler.schedule(known.project.root); }
									}
								});
							}
						}
					}
				}
				if (!this.applySourceSettings(root, state)) { this.onSettingsChanged({ projectKey: root }); }
			} catch (error) { log.error('Изменение Code Style settings: ' + String(error)); }
		}
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		for (const known of this.known.values()) { known.watchers?.dispose(); known.gitMarkers?.dispose(); }
		for (const disposable of this.subscriptions) { disposable.dispose(); }
		this.known.clear();
		this.explicit.clear();
	}
}
