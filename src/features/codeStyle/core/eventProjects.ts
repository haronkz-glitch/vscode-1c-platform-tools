import { layoutOwnership } from './store/layoutOwnership';
import { sourcePlatform } from './sourcePlatform';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { watchGitTopology } from '../git/gitMarkerWatch';
import { sameOrUnder } from '../../../shared/projectLayout';
import { logger } from '../../../shared/logger';
import { onDidChangeProjectLayout, onDidInvalidateProjectLayout } from '../../../shared/projectLayoutWatch';
import { onDidChangeProjects, projectsSnapshot } from '../../../shared/workspaceProjects';
import { changedBindings, edtBindings } from '../sources/project/edtBindings';
import { codeStyleProjectRoots, prepareProjectSources, projectsForWorkspace, workspaceProjectResolutions,
	type PreparedProjectSources } from '../sources/project/projectSource';
import { projectKeyOf } from './identity';
import type { RuleRegistry } from './ruleCatalog/ruleRegistry';
import type { SettingsProvider } from './settings';
import type { IssueStore } from './issueStore';
import { SETTINGS_GIT_SLOT, type ScanScheduler } from './scheduler';
import { settingsRuleEvidence } from './settingsScanWork';
import { uncertainWatchRoots } from './settingsObservation';
import type { CheckModeProjects } from './checkModeProjects';
import type { CodeStyleError, ProjectRef, SourceKind, SourceRef } from '../contracts/targets';
import type { ProjectSettings, ProjectSettingsState } from './types';

const log = logger.scope('code-style');
export interface KnownProject {
	project: ProjectRef;
	paths: PreparedProjectSources;
	bindings: ReturnType<typeof edtBindings>;
	signature: string;
	layoutOptions: string;
	unconfirmed: readonly SourceRef[];
	directoryErrors: Map<string, CodeStyleError>;
	settings?: ProjectSettings;
	kinds: readonly SourceKind[];
	watchers?: vscode.Disposable;
	gitMarkers?: vscode.Disposable;
	watchRequest?: number;
	uncertainRoots?: readonly string[];
	decodeSettings?: Map<string, string>;
}

export interface SettingsChangedEvent { readonly projectKey: string }

function decoderSettings(root: string): string {
	const cfg = vscode.workspace.getConfiguration('files', vscode.Uri.file(root));
	const guess = cfg.get<boolean>('autoGuessEncoding', false);
	return JSON.stringify([cfg.get<string>('encoding', 'utf8'), guess, guess && cfg.get('candidateGuessEncodings', [])]);
}

/** Layout discovery can omit a source when its marker is temporarily unreadable. */
async function markerMayExist(source: SourceRef): Promise<boolean> {
	try { return (await fs.stat(source.entry)).isFile(); }
	catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code !== 'ENOENT' && code !== 'ENOTDIR';
	}
}

function layoutSignature({ project, paths, bindings, layoutOptions }: Pick<KnownProject, 'project' | 'paths' | 'bindings' | 'layoutOptions'>) {
	return JSON.stringify([paths.roots.map(root => [root.key, root.entry]).sort(), project.excludedRoots.map(projectKeyOf).sort(),
		project.candidate, layoutOptions, [...bindings.owners]]);
}

function entriesBySource(roots: readonly SourceRef[]) {
	return new Map(roots.map(root => [root.key, projectKeyOf(root.entry)]));
}

function affectedLayoutSources(old: KnownProject, next: KnownProject,
	previous: ReadonlyMap<string, string>, current: ReadonlyMap<string, string>): readonly string[] | undefined {
	if (old.layoutOptions !== next.layoutOptions || old.project.candidate !== next.project.candidate) { return undefined; }
	const sources = [...old.paths.roots, ...next.paths.roots];
	const changed = (root: SourceRef) => previous.get(root.key) !== current.get(root.key);
	const changedPaths = sources.filter(changed).map(root => root.root);
	const boundsBefore = new Set(old.project.excludedRoots.map(projectKeyOf));
	const boundsAfter = new Set(next.project.excludedRoots.map(projectKeyOf));
	for (const root of boundsBefore) { if (!boundsAfter.has(root)) { changedPaths.push(root); } }
	for (const root of boundsAfter) { if (!boundsBefore.has(root)) { changedPaths.push(root); } }
	return [...new Set(sources.filter(source =>
		changedPaths.some(path => sameOrUnder(path, source.root) || sameOrUnder(source.root, path))).map(source => source.key))];
}

/** Keeps resolved workspace boundaries and owns the watchers for their source roots. */
export type EventProjectStore = Pick<IssueStore, 'sourceScope' | 'applySourceScope' | 'invalidateInventory' | 'invalidateLayout' | 'setRuleRevisions' |
			'removeProject' | 'invalidateReuseInputs'> & { shouldKeepWatch(key: string): boolean | Promise<boolean> };

function affectsProjectLayout(files: Iterable<string> | undefined, root: string): boolean {
	if (!files) { return true; }
	for (const file of files) {
		if (sameOrUnder(file, root) || sameOrUnder(root, file)) { return true; }
	}
	return false;
}

export class EventProjects implements vscode.Disposable {
	readonly known = new Map<string, KnownProject>();
	private readonly explicit = new Map<string, ProjectRef>();
	private readonly subscriptions: vscode.Disposable[];
	ready?: Promise<void>;
	private pendingLayout?: { files?: Set<string> };
	private refreshing?: { files?: readonly string[]; remaining?: Set<string> };
	private discoveryError?: { files?: readonly string[]; message: string };
	private readonly projectErrors = new Map<string, string>();
	private readonly configurationErrors = new Map<string, string>();
	private serial = 0;
	private waitingForDiscovery = false;
	private disposed = false;

	constructor(
		private readonly rules: RuleRegistry,
		private readonly settings: SettingsProvider,
		private readonly store: EventProjectStore,
		private readonly scheduler: ScanScheduler,
		private readonly onFileChanged: (uri: vscode.Uri, created?: boolean) => void,
		private readonly onFileDeleted: (uri: vscode.Uri) => void,
		private readonly onSettingsChanged: (event: SettingsChangedEvent) => void,
		private readonly modes?: CheckModeProjects,
		private readonly watchDirty?: (known: KnownProject) => void,
		private readonly sourceWatchChanged?: (projectKey: string, watching: boolean) => void,
	) {
		this.subscriptions = [
			onDidInvalidateProjectLayout(files => {
				this.pendingLayout ??= { files: new Set() };
				if (!files) { this.pendingLayout.files = undefined; }
				else if (this.pendingLayout.files) {
					for (const file of files) { this.pendingLayout.files.add(file); }
				}
			}),
			onDidChangeProjectLayout(change => {
				const files = this.pendingLayout?.files;
				this.pendingLayout = undefined;
				this.refresh(files && [...files], change.projects);
			}),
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
				vscode.window.onDidChangeWindowState(({ focused }) => { if (focused) { modes.recheck(); } }),
				vscode.workspace.onDidChangeWorkspaceFolders(() => modes.recheck(undefined, true)));
		}
		this.refresh();
	}
	isRefreshing(key: string): boolean {
		if (this.pendingLayout && affectsProjectLayout(this.pendingLayout.files, key)) { return true; }
		const work = this.refreshing;
		return !!work && (work.remaining?.has(key) ?? affectsProjectLayout(work.files, key));
	}
	errorFor(key: string): CodeStyleError | undefined {
		const message = this.configurationErrors.get(key);
		if (message) { return { code: 'applySettingsFailed', message, projectKey: key }; }
		const project = this.projectErrors.get(key);
		if (project) { return { code: 'projectResolveFailed', message: project, projectKey: key }; }
		const failure = this.discoveryError;
		if (failure && affectsProjectLayout(failure.files, key)) {
			return { code: 'projectResolveFailed', message: failure.message, projectKey: key };
		}
		return undefined;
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
	applySourceSettings(key: string, state: ProjectSettingsState, project?: ProjectRef, paths?: PreparedProjectSources): boolean {
		const known = this.known.get(key);
		if (project) { this.explicit.set(key, project); }
		const resolved = this.explicit.get(key) ?? known?.project;
		if (resolved) {
			paths ??= resolved === known?.project ? known.paths : prepareProjectSources(resolved);
			this.modes?.configure(resolved, state, false, false, paths);
		}
		const sources = paths?.roots;
		const wasInvalid = !this.store.sourceScope.snapshot(key).valid;
		const change = this.store.applySourceScope(key, state.sourceError ? undefined : new Set(state.disabledSources),
			sources?.map(source => source.key));
		if (!change.changed) { return false; }
		if (known && change.enabled.length) { this.watchDirty?.(known); }
		if (known && (state.sourceError || wasInvalid)) {
			known.settings = state.settings;
			this.watch(known);
		}
		if (state.sourceError) {
			this.scheduler.cancelProject(key);
		} else {
			if (change.disabled.length) {
				this.scheduler.cancelSources(key, change.disabled);
				const selection = this.store.sourceScope.snapshot(key);
				if (sources && !sources.some(source => selection.enabled(source.key))) { this.scheduler.cancelProject(key); }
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
	private watch(known: KnownProject, wasWatching = !!(known.watchers || known.gitMarkers)): void {
		const request = known.watchRequest = (known.watchRequest ?? 0) + 1;
		known.uncertainRoots ??= uncertainWatchRoots(known.project.root, known.paths);
		known.decodeSettings ??= new Map(known.paths.roots.map(({ root }) => [root, decoderSettings(root)]));
		known.kinds = known.settings ? [...new Set(this.rules.select(known.settings).flatMap(rule => rule.sourceKinds))] : [];
		this.watchDirty?.(known);
		const changes = this.modes?.isChanges(known.project.key);
		if (changes && this.modes && !known.gitMarkers) {
			const included = (file: string) => !known.paths.isExcludedRoot(projectKeyOf(file)) &&
				!known.paths.excludedDirectory(path.dirname(file));
			const topology = watchGitTopology(known.project.root, included,
				() => this.modes!.topologyChanged(known.project.key),
				file => { this.modes!.signal(known.project.key, undefined, undefined, file); });
			const files = vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(vscode.Uri.file(known.project.root), '**/*'));
			const allowed = (uri: vscode.Uri) => included(uri.fsPath) && path.basename(projectKeyOf(uri.fsPath)) !== '.git';
			known.gitMarkers = vscode.Disposable.from(topology, files, files.onDidChange(uri => { if (allowed(uri)) { this.onFileChanged(uri); } }),
				files.onDidCreate(uri => {
					if (!allowed(uri)) { return; }
					this.onFileChanged(uri, true);
				}), files.onDidDelete(uri => {
					if (!allowed(uri)) { return; }
					this.modes!.directoryRemoved(known.project.key, uri.fsPath);
					this.onFileDeleted(uri);
				}));
		} else if (!changes) { known.gitMarkers?.dispose(); known.gitMarkers = undefined; }
		if (!known.kinds.length || changes) {
			const drop = () => {
				known.watchers?.dispose(); known.watchers = undefined;
				const watching = !!known.gitMarkers;
				if (watching !== wasWatching) {
					if (!watching) { this.store.invalidateReuseInputs(known.project.key, 'watch'); }
					this.sourceWatchChanged?.(known.project.key, watching);
				}
			};
			if (!changes && known.watchers && !known.kinds.length) {
				const keep = this.store.shouldKeepWatch(known.project.key);
				if (typeof keep === 'boolean') { if (!keep) { drop(); } }
				else { void keep.then(needed => {
					if (!needed && !this.disposed && this.known.get(known.project.key) === known && known.watchRequest === request) { drop(); }
				}, () => { /* Keep the existing watcher while the Store recovers. */ }); }
			} else { drop(); }
			return;
		}
		if (known.watchers) { return; }
		const watchers: vscode.Disposable[] = [];
		for (const { directory, pattern } of known.bindings.files.values()) {
			const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(directory), pattern));
			watchers.push(watcher, watcher.onDidChange(this.onFileChanged), watcher.onDidCreate(this.onFileChanged),
				watcher.onDidDelete(this.onFileDeleted));
		}
		const roots = [...known.paths.roots, ...known.unconfirmed].map(source => source.root);
		for (const root of new Set(roots)) {
			// readRelated accepts any file in a source. Filter non-targets against Store's reverse index.
			const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**/*'));
			watchers.push(watcher, watcher.onDidChange(this.onFileChanged),
				watcher.onDidCreate(uri => this.onFileChanged(uri, true)),
				watcher.onDidDelete(this.onFileDeleted));
		}
		known.watchers = vscode.Disposable.from(...watchers);
		if (!wasWatching) { this.sourceWatchChanged?.(known.project.key, true); }
	}
	bindingChanged(known: KnownProject, file: string): boolean {
		if (!known.bindings.files.size || !known.bindings.files.has(projectKeyOf(file))) { return false; }
		const { project, paths } = known;
		const bindings = edtBindings(project, paths);
		const affected = changedBindings(paths, known.bindings, bindings);
		if (!affected.size) { return true; }
		known.bindings = bindings;
		known.signature = layoutSignature(known);
		const recheck = new Set(affected);
		for (const root of paths.roots) {
			if (!affected.has(root.key)) { continue; }
			for (const pair of this.store.invalidateInventory(vscode.Uri.file(root.entry).toString())) {
				if (pair.projectKey === project.key) { recheck.add(pair.sourceKey); }
			}
		}
		const layout = { rebound: new Set([...affected].filter(key => bindings.owners.has(key))) };
		this.store.invalidateLayout(project.key, layoutOwnership(layout), true, [...affected], layout);
		this.scheduler.cancelProject(project.key);
		if (this.modes?.isChanges(project.key)) {
			this.modes.configure(project, this.settings.safeRead(project.root), false, true, paths);
		} else if (this.auto(known)) {
			const scope = this.store.sourceScope.snapshot(project.key);
			this.scheduler.scheduleSources(project.root, [...recheck].filter(key => scope.enabled(key)));
		}
		return true;
	}
	refresh(files?: readonly string[], discoverProjects = false): void {
		if (!this.disposed && (this.rules.list().length || this.known.size || this.explicit.size)) {
			this.ready = this.refreshProjects(true, files, discoverProjects);
		}
	}
	async projectsForRuleUpdate(): Promise<readonly ProjectRef[]> {
		await this.ready;
		return projectsForWorkspace();
	}
	rulesChanged(ids: readonly string[], first: boolean): void {
		const registered = ids.filter(id => this.rules.get(id));
		for (const known of this.known.values()) {
			const state = this.settings.safeRead(known.project.root);
			this.applySourceSettings(known.project.key, state);
			const settings = state.settings;
			known.settings = settings;
			this.store.setRuleRevisions(known.project.key, Object.fromEntries(registered.map(id => [id, settings?.rules[id]?.revision])), false, settingsRuleEvidence(this.rules, settings));
			this.watch(known);
		}
		if (first) { this.ready = this.refreshProjects(false); }
	}
	private async refreshProjects(schedule = true, requested?: readonly string[], discoverProjects = false): Promise<void> {
		const serial = ++this.serial;
		const previous = this.refreshing;
		const files = requested && (!previous || previous.files) ? [...(previous?.files ?? []), ...requested] : undefined;
		this.refreshing = { files };
		this.waitingForDiscovery ||= discoverProjects || !schedule && !projectsSnapshot().complete;
		try {
			const resolutions = await workspaceProjectResolutions(this.waitingForDiscovery);
			if (this.disposed || serial !== this.serial) { return; }
			this.discoveryError = undefined;
			this.waitingForDiscovery = false;
			const complete = projectsSnapshot().complete;
			const present = new Set(resolutions.map(project => project.key));
			const selected = resolutions.filter(({ key }) => affectsProjectLayout(files, key) || !this.known.has(key));
			const remaining = new Set(selected.map(project => project.key));
			this.refreshing = { files, remaining };
			if (complete) {
				for (const key of new Set([...this.explicit.keys(), ...this.known.keys(), ...this.projectErrors.keys()])) {
					if (present.has(key)) { continue; }
					const old = this.known.get(key);
					old?.watchers?.dispose();
					old?.gitMarkers?.dispose();
					if (old?.watchers || old?.gitMarkers) { this.sourceWatchChanged?.(key, false); }
					this.known.delete(key);
					this.explicit.delete(key);
					this.configurationErrors.delete(key);
					this.projectErrors.delete(key);
					this.modes?.remove(key);
					this.scheduler.cancelProject(key);
					this.store.removeProject(key);
				}
				this.modes?.removeAbsent(present);
			}
			const current = () => !this.disposed && serial === this.serial;
			await Promise.all(selected.map(async ({ key, resolve }) => {
				try {
					const project = await resolve();
					if (!current()) { return; }
					await this.refreshProject(project, complete, schedule, current);
					if (current()) { this.projectErrors.delete(key); }
				} catch (error) {
					if (current()) { this.projectErrors.set(key, error instanceof Error ? error.message : String(error)); }
					log.error('Событие проекта: ' + (error instanceof Error ? error.stack ?? error.message : error));
				} finally {
					remaining.delete(key);
				}
			}));
		} catch (error) {
			if (!this.disposed && serial === this.serial) {
				this.discoveryError = { files, message: error instanceof Error ? error.message : String(error) };
				this.waitingForDiscovery = false;
			}
			log.error('Событие проектов: ' + (error instanceof Error ? error.stack ?? error.message : error));
		} finally { if (serial === this.serial) { this.refreshing = undefined; } }
	}
	private async refreshProject(project: ProjectRef, complete: boolean, schedule: boolean, current: () => boolean): Promise<void> {
		const cfg = vscode.workspace.getConfiguration('1c-platform-tools', vscode.Uri.file(project.root));
		const paths = prepareProjectSources(project), sources = paths.roots;
		const bindings = edtBindings(project, paths);
		const layoutOptions = JSON.stringify([cfg.get('artifacts.exclude', []), cfg.get('path.out', 'build'), cfg.get('test.directoryName', 'tests')]);
		const signature = layoutSignature({ project, paths, bindings, layoutOptions });
		const old = this.known.get(project.key);
		const previous = old ? [...old.paths.roots, ...old.unconfirmed] : [];
		const sameLayout = old?.signature === signature;
		if (old && (!complete || (sameLayout && !old.unconfirmed.length && !this.projectErrors.has(project.key)))) { return; }
		const currentByKey = entriesBySource(sources);
		const currentEntries = new Set(currentByKey.values());
		const missing = previous.filter(source => !currentByKey.has(source.key) && !currentEntries.has(projectKeyOf(source.entry)) &&
			!paths.isExcludedRoot(projectKeyOf(source.root)));
		const uncertain = await Promise.all(missing.map(markerMayExist));
		if (!current()) { return; }
		const unconfirmed = missing.filter((_, index) => uncertain[index]);
		if (old && sameLayout && unconfirmed.length === old.unconfirmed.length &&
			unconfirmed.every((source, index) => source.key === old.unconfirmed[index].key) && !this.projectErrors.has(project.key)) { return; }
		old?.watchers?.dispose();
		old?.gitMarkers?.dispose();
		const state = this.settings.safeRead(project.root);
		const known: KnownProject = { project, paths, bindings, signature, layoutOptions, unconfirmed,
			directoryErrors: new Map([...old?.directoryErrors ?? []].filter(([, error]) =>
				error.path && !paths.isExcludedRoot(projectKeyOf(error.path)) && !paths.excludedDirectory(error.path) &&
				!sources.some(source => sameOrUnder(source.root, error.path!)))),
			kinds: [], settings: state.settings };
		const previousByKey = entriesBySource(old?.paths.roots ?? []);
		const affectedSources = old && affectedLayoutSources(old, known, previousByKey, currentByKey);
		this.known.set(project.key, known);
		this.explicit.delete(project.key);
		this.modes?.configure(project, state, false, !!old, paths);
		this.applySourceSettings(project.key, state);
		this.watch(known, !!(old?.watchers || old?.gitMarkers));
		if (old) {
			const rebound = changedBindings(paths, old.bindings, bindings);
			// Новый источник ещё не мог попасть в зависимости прежнего снимка.
			const commonOrder = [...currentByKey.keys()].filter(key => previousByKey.has(key));
			const addedFormats = new Set(sources.filter(source => (source.kind === 'extension' || source.kind === 'configuration') &&
				!previousByKey.has(source.key)).map(source => source.format));
			let index = 0;
			for (const root of old.paths.roots) {
				const moved = currentByKey.has(root.key) && commonOrder[index++] !== root.key;
				if (rebound.has(root.key) || moved ||
					(root.kind === 'configuration' || root.kind === 'extension') && addedFormats.has(root.format)) {
					this.store.invalidateInventory(vscode.Uri.file(root.entry).toString());
				}
			}
			const layout = { previous, current: [...sources, ...unconfirmed], project, directories: sourcePlatform.directories(project),
				rebound: new Set([...rebound].filter(key => bindings.owners.has(key))) };
			this.store.invalidateLayout(project.key, layoutOwnership(layout), true, affectedSources && [...affectedSources, ...rebound], layout);
			this.scheduler.cancelProject(project.key);
		}
		if (schedule && state.checkMode !== 'changes' && this.auto(known)) { this.scheduler.schedule(project.root); }
	}
	applyRuleSettings(root: string, state: ProjectSettingsState): void {
		const key = projectKeyOf(root);
		try {
			const known = this.known.get(key);
			if (this.rules.list().length) {
				const settings = state.settings;
				const revisions = Object.fromEntries(this.rules.list().map(rule => [rule.id, settings?.rules[rule.id]?.revision]));
				const changed = new Set(this.store.setRuleRevisions(key, revisions, true, settingsRuleEvidence(this.rules, settings)));
				const wasAutomatic = known && this.auto(known);
				const wasEnabled = known?.settings?.enabled && known.settings.scanOnSave;
				if (known) {
					for (const [id, revision] of Object.entries(revisions)) {
						if (known.settings?.rules[id]?.revision !== revision) { changed.add(id); }
					}
					known.settings = settings;
					this.watch(known);
				}
				if (!settings?.enabled) { this.scheduler.cancelProject(key); }
				else {
					if (changed.size) { this.scheduler.cancelRules(key, [...changed]); }
					if (!settings.scanOnSave) {
						if (wasAutomatic) { this.scheduler.cancelProject(key, true); }
					} else if (known && (changed.size || !wasEnabled)) {
						const enabled = new Set(this.rules.select(settings).map(rule => rule.id));
						const added = wasEnabled ? [...changed].filter(id => enabled.has(id)) : [...enabled];
						this.scheduler.replaceSettings(known.project.root, added, enabled,
							enqueue => this.afterStatus(key, SETTINGS_GIT_SLOT, enqueue));
					}
				}
			}
			if (!this.applySourceSettings(key, state)) { this.onSettingsChanged({ projectKey: key }); }
			this.configurationErrors.delete(key);
		} catch (error) { this.recordConfigurationError(key, error); }
	}
	private recordConfigurationError(key: string, error: unknown): void {
		this.configurationErrors.set(key, error instanceof Error ? error.message : String(error));
		log.error('Изменение Code Style settings: ' + String(error));
	}
	private configurationChanged(event: vscode.ConfigurationChangeEvent): void {
		const section = '1c-platform-tools.codeStyle';
		if (this.disposed) { return; }
		// Resource-specific decode and watcher facts are relevant even when Code Style settings did not change.
		const encoding = ['files.encoding', 'files.autoGuessEncoding', 'files.candidateGuessEncodings'];
		const decodeChanged = encoding.some(name => event.affectsConfiguration(name));
		const excludesChanged = event.affectsConfiguration('files.watcherExclude');
		if (decodeChanged || excludesChanged) {
			for (const known of this.known.values()) {
				if (decodeChanged) {
					const affected = known.paths.roots.filter(source => {
						const resource = vscode.Uri.file(source.root);
						if (!encoding.some(name => event.affectsConfiguration(name, resource))) { return false; }
						const value = decoderSettings(source.root);
						const old = known.decodeSettings?.get(source.root);
						(known.decodeSettings ??= new Map()).set(source.root, value);
						return old !== value;
					}).map(source => source.root);
					if (affected.length) { this.store.invalidateReuseInputs(known.project.key, 'encoding', affected); }
				}
				if (excludesChanged) {
					const next = uncertainWatchRoots(known.project.root, known.paths), before = known.uncertainRoots ?? [];
					const diff = [...new Set([...before.filter(r => !next.includes(r)), ...next.filter(r => !before.includes(r))])];
					if (diff.length) { this.store.invalidateReuseInputs(known.project.key, 'watch', diff); }
					known.uncertainRoots = next;
				}
			}
		}
		if (event.affectsConfiguration('git.path')) { this.modes?.recheck(); }
		if (!event.affectsConfiguration(section)) { return; }
		const roots = codeStyleProjectRoots(projectsSnapshot()).map(project => projectKeyOf(project.root));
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
					if (project) { this.modes?.configure(project, state, true, false, known?.paths); if (known) { this.watch(known); } }
					if (!rulesChanged && !sourcesChanged) { this.configurationErrors.delete(root); continue; }
				}
				if (sourcesChanged && !rulesChanged) {
					this.applySourceSettings(root, state);
					this.configurationErrors.delete(root);
					continue;
				}
				this.applyRuleSettings(root, state);
			} catch (error) { this.recordConfigurationError(root, error); }
		}
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		for (const known of this.known.values()) { known.watchers?.dispose(); known.gitMarkers?.dispose(); }
		for (const disposable of this.subscriptions) { disposable.dispose(); }
		this.known.clear();
		this.explicit.clear();
		this.configurationErrors.clear();
		this.projectErrors.clear();
		this.refreshing = undefined;
	}
}
