import { isInventoryDescriptor, isMetadataFile as isMetadata, roleRightsOwner } from '../sources/project/metadataFilePaths';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { sameOrUnder } from '../../../shared/projectLayout';
import { canonicalFileUri } from './identity';
import { logger } from '../../../shared/logger';
import { onDidChangeMetadataFiles } from '../../metadata/metadataFileChanges';
import { EventProjects, type KnownProject, type SettingsChangedEvent, type EventProjectStore } from './eventProjects';
import { RuleRegistry } from './ruleCatalog/ruleRegistry';
import { SettingsProvider } from './settings';
import { IssueStore, type AffectedPair } from './issueStore';
import { ScanScheduler } from './scheduler';
import type { CheckModeProjects } from './checkModeProjects';
import { sameFile } from '../sources/project/projectSource';
import { fileFingerprint } from '../sources/bsl/bslSource';
import { SourceDataError } from './sourceError';
import type { CodeStyleError, ProjectRef, SourceKind, SourceRef } from '../contracts/targets';
import type { ProjectSettingsState } from './types';
export type { SettingsChangedEvent } from './eventProjects';

const log = logger.scope('code-style');
const isBsl = (file: string): boolean => /\.bsl$/i.test(file);

/** Routes file/project/settings signals into Store invalidation and coalesced schedules. */
export class CodeStyleEvents implements vscode.Disposable {
	private readonly subscriptions: vscode.Disposable[] = [];
	private readonly projects: EventProjects;
	private readonly versions = new Map<string, string>();
	private readonly existence = new Map<string, boolean | 'created'>();
	private readonly reads = new Map<string, { created: boolean; wasDeleted: boolean; inventoryBumped: boolean }>();
	private readonly fileWork = new Set<{ uri: string; path: string; projects: Set<string>; unresolved: boolean; layout: boolean }>();
	private readonly dirty = new Set<string>();
	private disposed = false;
	constructor(
		private readonly rules: RuleRegistry,
		settings: SettingsProvider,
		private readonly store: EventProjectStore & Pick<IssueStore, 'onDidChangeBeforeCommit' | 'tracksUri' | 'sourceScope' | 'invalidateUri' | 'invalidateFileCoverage' |
			'trackedProjects' | 'invalidateInventory' | 'knownSourceVersion' | 'bumpInventory' | 'invalidateSourceCoverage' |
			'invalidateMetadataFile' | 'checkScope' | 'removeUri' | 'removeDirectory'>,
		private readonly scheduler: ScanScheduler,
		onSettingsChanged: (event: SettingsChangedEvent) => void,
		private readonly modes?: CheckModeProjects
	) {
		this.projects = new EventProjects(rules, settings, store, scheduler,
			(uri, created) => { void this.changedFile(uri, created); }, uri => this.deleted(uri), onSettingsChanged, modes);
		this.subscriptions.push(
			store.onDidChangeBeforeCommit(affected => this.rescheduleAffected(affected)),
			vscode.workspace.onDidChangeTextDocument(({ document }) => {
				if (this.disposed || !this.rules.list().length || document.uri.scheme !== 'file') { return; }
				const id = canonicalFileUri(document.uri.toString());
				if (document.isDirty) {
					const known = this.projects.owner(document.uri.fsPath);
					if (this.store.tracksUri(id) || this.fileTarget(known, document.uri.fsPath)) {
						this.markDirty(id, known, document.uri.fsPath);
					}
				} else if (this.dirty.has(id)) {
					void this.changedFile(document.uri);
				}
			}),
			vscode.workspace.onDidCloseTextDocument((document) => {
				if (document.uri.scheme === 'file' && this.dirty.has(canonicalFileUri(document.uri.toString()))) {
					void this.changedFile(document.uri);
				}
			}),
			vscode.workspace.onDidSaveTextDocument((document) => { void this.changedFile(document.uri); }),
			vscode.workspace.onDidDeleteFiles(({ files }) => {
				for (const uri of files) { this.deleted(uri); }
			}),
			vscode.workspace.onDidRenameFiles(({ files }) => {
				for (const { oldUri, newUri } of files) {
					this.deleted(oldUri);
					void this.changedFile(newUri, true);
				}
			}),
			onDidChangeMetadataFiles((files) => {
				for (const file of files) { void this.changedFile(vscode.Uri.file(file)); }
			}),
		);
	}

	rulesChanged(ids: readonly string[], first = false): void {
		this.projects.rulesChanged(ids, first);
	}
	projectsForRuleUpdate(): Promise<readonly ProjectRef[]> {
		return this.projects.projectsForRuleUpdate();
	}
	applySourceSettings(key: string, state: ProjectSettingsState, project?: ProjectRef): void {
		this.projects.applySourceSettings(key, state, project);
	}
	applyRuleSettings(root: string, state: ProjectSettingsState): void {
		this.projects.applyRuleSettings(root, state);
	}
	knownProject(key: string): KnownProject | undefined { return this.projects.known.get(key); }
	projectError(key: string): CodeStyleError | undefined { return this.projects.errorFor(key); }
	isRefreshing(key: string): boolean { return this.projects.isRefreshing(key); }
	isReadingFile(key: string, layoutOnly = false): boolean {
		return [...this.fileWork].some(read => (!layoutOnly || read.layout) &&
			(read.projects.has(key) || (read.unresolved && sameOrUnder(read.path, key))));
	}
	private fileTarget(known: KnownProject | undefined, file: string): { source: SourceRef; kind: SourceKind; role?: string } | undefined {
		if (!known || (!isBsl(file) && !isMetadata(file))) { return undefined; }
		const source = known.paths.sourceForFile(file);
		if (!source || !this.store.sourceScope.snapshot(known.project.key).enabled(source.key)) { return undefined; }
		if (isMetadata(file)) {
			const role = roleRightsOwner(source, file);
			if (/\.rights$/i.test(file) && !role) { return undefined; }
			return { source, kind: 'metadata', role: role && canonicalFileUri(vscode.Uri.file(role).toString()) };
		}
		return known.paths.excludedDirectory(path.dirname(file)) ? undefined : { source, kind: 'bsl' };
	}
	private markDirty(id: string, known: KnownProject | undefined, file: string): void {
		if (this.dirty.has(id)) { return; }
		this.dirty.add(id);
		this.reads.delete(id);
		this.versions.delete(id);
		const target = this.fileTarget(known, file);
		if (known && target) { this.invalidateFileCoverage(known, target.source, target.kind, target.role ?? id, 'dirty'); }
		this.store.invalidateUri(id);
		this.scheduler.cancelForFile(id);
	}
	private invalidateFileCoverage(known: KnownProject, source: SourceRef, kind: SourceKind, uri: string,
		change: 'changed' | 'deleted' | 'dirty', error?: CodeStyleError): void {
		const rules = known.settings && this.rules.select(known.settings, { kinds: [kind] });
		if (rules?.length) {
			this.store.invalidateFileCoverage(known.project.key, source.key, kind, uri, change, error, rules.map(rule => rule.id));
		}
	}
	private rescheduleAffected(affected: readonly AffectedPair[], confirmedKey?: string): void {
		const groups = new Map<string, AffectedPair[]>();
		const unique = new Map(affected.map(pair => [IssueStore.pairId(pair.projectKey, pair.ruleId, pair.targetKey), pair]));
		for (const pair of unique.values()) {
			const known = this.projects.known.get(pair.projectKey);
			if (!known?.settings?.scanOnSave || !known.settings.rules[pair.ruleId]?.enabled ||
				!this.store.sourceScope.snapshot(pair.projectKey).enabled(pair.sourceKey)) { continue; }
			const group = groups.get(pair.sourceKey);
			if (group) { group.push(pair); }
			else { groups.set(pair.sourceKey, [pair]); }
		}
		for (const [source, pairs] of groups) {
			const exact = pairs.map(({ ruleId, targetKey }) => ({ ruleId, targetKey }));
			const key = pairs[0].projectKey;
			const schedule = () => {
				const known = this.projects.known.get(key);
				if (!known?.settings?.scanOnSave || !this.store.sourceScope.snapshot(key).enabled(source)) { return; }
				const enabled = exact.filter(pair => known.settings?.rules[pair.ruleId]?.enabled);
				if (enabled.length) { this.scheduler.schedulePairs(known.project.root, enabled, source); }
			};
			if (key === confirmedKey) { schedule(); }
			else { this.projects.afterStatus(key, JSON.stringify(['dependencies', source, exact]), schedule); }
		}
	}
	private async changedFile(uri: vscode.Uri, created = false): Promise<void> {
		if (this.disposed || !this.rules.list().length || uri.scheme !== 'file') { return; }
		const id = canonicalFileUri(uri.toString());
		const known = this.projects.owner(uri.fsPath);
		if (known && this.projects.bindingChanged(known, uri.fsPath)) { return; }
		const target = this.fileTarget(known, uri.fsPath);
		const projects = new Set(this.store.trackedProjects(id));
		const directory = created && !!known && !known.paths.excludedDirectory(uri.fsPath) &&
			((!isBsl(uri.fsPath) && !isMetadata(uri.fsPath)) || this.modes?.isChanges(known.project.key) === true);
		const layout = directory && !known.paths.sourceForFile(uri.fsPath);
		if (known && ((target && known.kinds.includes(target.kind)) || directory)) {
			projects.add(known.project.key);
		}
		const work = { uri: id, path: uri.fsPath, projects, layout, unresolved: !known && !!this.projects.ready && !this.projects.known.size };
		this.fileWork.add(work);
		try { await this.readChangedFile(uri, id, created); }
		finally { this.fileWork.delete(work); }
	}
	private async readChangedFile(uri: vscode.Uri, id: string, created: boolean): Promise<void> {
		if (!this.projects.known.size && this.projects.ready) { await this.projects.ready; }
		if (this.disposed) { return; }
		const known = this.projects.owner(uri.fsPath);
		if (known && !known.paths.excludedDirectory(path.dirname(uri.fsPath))) {
			this.modes?.signal(known.project.key, undefined, undefined, uri.fsPath);
		}
		const { kind, source: owner, role } = this.fileTarget(known, uri.fsPath) ?? {};
		// Git restricts targets, but a metadata lookup sees the whole source.
		const descriptor = owner && kind === 'metadata' && isInventoryDescriptor(owner, uri.fsPath);
		const inInventory = known && kind && !role &&
			(descriptor || this.modes?.inventoryIncludes(known.project.key, uri.fsPath) !== false);
		const previous = this.reads.get(id);
		const existence = this.existence.get(id);
		const wasDeleted = existence === false || previous?.wasDeleted === true;
		const firstCreate = created && (existence === undefined || wasDeleted);
		// Keep a new descriptor pending through dirty editor events until its first saved version.
		const addedDescriptor = descriptor && (firstCreate || existence === 'created' || wasDeleted);
		const generation = owner ? this.store.sourceScope.snapshot(owner.projectKey).generation(owner.key) : 0;
		const stillActive = (): boolean => !!owner && this.projects.owner(uri.fsPath) === known &&
			this.store.sourceScope.snapshot(owner.projectKey).current(owner.key, generation);
		const invalidate = (active: boolean): readonly AffectedPair[] => {
			const outdated = !active && !!(owner || this.fileTarget(this.projects.owner(uri.fsPath), uri.fsPath));
			const affected = this.store.invalidateUri(id, outdated);
			if (!outdated) { this.scheduler.cancelForFile(id); }
			if (active && owner && addedDescriptor && !sameFile(owner.entry, uri.fsPath)) {
				return [...affected, ...this.store.invalidateInventory(vscode.Uri.file(owner.entry).toString())];
			}
			return affected;
		};
		if (!kind && !this.store.tracksUri(id)) {
			if (created && known && ((!isBsl(uri.fsPath) && !isMetadata(uri.fsPath)) || this.modes?.isChanges(known.project.key))) {
				await this.changedDirectory(uri, known);
			}
			return;
		}
		let inventoryBumped = previous?.inventoryBumped === true;
		if (firstCreate) {
			this.existence.set(id, addedDescriptor ? 'created' : true);
			if (inInventory && !this.versions.has(id) && (wasDeleted || !this.store.knownSourceVersion(id))) {
				this.store.bumpInventory(known.project.key);
				inventoryBumped = true;
			}
		}
		if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.scheme === 'file' &&
			canonicalFileUri(document.uri.toString()) === id)) {
			this.markDirty(id, known, uri.fsPath);
			return;
		}
		const reverted = this.dirty.delete(id);
		const read = { created: firstCreate || previous?.created === true, wasDeleted, inventoryBumped };
		this.reads.set(id, read);
		try {
			const version = await fileFingerprint(uri.fsPath);
			if (this.disposed || this.reads.get(id) !== read) { return; }
			const active = stillActive();
			if (!active && !this.store.tracksUri(id)) { return; }
			const recorded = this.versions.get(id) ?? (wasDeleted ? undefined : this.store.knownSourceVersion(id));
			if (wasDeleted || addedDescriptor) { this.existence.set(id, true); }
			if (!reverted && !addedDescriptor && recorded === version) { return; }
			// Metadata edits can change the inventory of a source even when its entry file keeps its name.
			if (inInventory && active && !read.inventoryBumped && (read.created || wasDeleted || kind === 'metadata')) {
				this.store.bumpInventory(known.project.key);
			}
			this.versions.set(id, version);
			if (known && active && kind && owner) {
				this.invalidateFileCoverage(known, owner, kind, role ?? id, 'changed');
				if (!role && kind === 'metadata' && (this.modes?.isChanges(known.project.key) || sameFile(owner.entry, uri.fsPath))) {
					this.store.invalidateSourceCoverage(known.project.key, [owner.key], [kind]);
				}
			}
			let dependents = invalidate(active).filter(item => item.targetUri !== id);
			const gitMode = known && this.modes?.isChanges(known.project.key);
			if (known && kind === 'metadata' && active && gitMode) { this.store.invalidateMetadataFile(known.project, uri.fsPath); }
			const schedule = () => {
				if (!(known && kind && owner && stillActive() && this.projects.auto(known, kind))) {
					this.rescheduleAffected(dependents, known?.project.key); return;
				}
				if (role) {
					this.scheduler.schedule(known.project.root, role, undefined, [kind], [owner.key]);
					dependents = dependents.filter(item => item.targetUri !== role);
				} else if (kind === 'metadata' && (gitMode || sameFile(owner.entry, uri.fsPath))) {
					this.scheduler.scheduleSource(known.project.root, owner.key, kind);
					dependents = dependents.filter(item => item.sourceKind !== kind || item.sourceKey !== owner.key);
				} else {
					const scope = this.store.checkScope(known.project.key);
					if (scope.mode === 'all' || scope.changed?.allowsFile(owner, kind, uri.fsPath)) {
						this.scheduler.schedule(known.project.root, id, undefined, [kind], [owner.key]);
					}
				}
				this.rescheduleAffected(dependents, known?.project.key);
			};
			if (!known || !this.modes?.signal(known.project.key, id, schedule, uri.fsPath)) { schedule(); }
		} catch (error) {
			if (this.disposed || this.reads.get(id) !== read) { return; }
			if (read.created && known && this.modes?.isChanges(known.project.key) &&
				error instanceof SourceDataError && error.code === 'unsupportedSource') {
				await this.changedDirectory(uri, known);
				return;
			}
			const active = stillActive();
			if (!active && !this.store.tracksUri(id)) { return; }
			this.versions.delete(id);
			const message = error instanceof Error ? error.message : String(error);
			const failure = { code: 'sourceReadFailed', message, path: uri.fsPath };
			const affected = invalidate(active);
			if (known && active && kind && owner) {
				this.invalidateFileCoverage(known, owner, kind, role ?? id, 'changed', {
					...failure, projectKey: known.project.key, sourceKey: owner.key, sourceKind: kind,
				});
			}
			for (const pair of affected) {
				const { projectKey, sourceKey, sourceKind, targetKey, ruleId, targetUri } = pair;
				this.store.invalidateFileCoverage(projectKey, sourceKey, sourceKind, targetUri, 'changed',
					{ ...failure, projectKey, sourceKey, sourceKind, targetKey, ruleId }, [ruleId]);
			}
			log.warn('Изменённый файл недоступен: ' + uri.fsPath + ': ' + String(error));
		} finally {
			if (this.reads.get(id) === read) { this.reads.delete(id); }
		}
	}
	private deleted(uri: vscode.Uri): void {
		if (this.disposed || !this.rules.list().length || uri.scheme !== 'file') { return; }
		const id = canonicalFileUri(uri.toString());
		this.versions.delete(id);
		const known = this.projects.owner(uri.fsPath);
		if (known && this.projects.bindingChanged(known, uri.fsPath)) { return; }
		known?.directoryErrors.delete(id);
		const { kind, source, role } = this.fileTarget(known, uri.fsPath) ?? {};
		if (known && !known.paths.excludedDirectory(path.dirname(uri.fsPath))) {
			this.modes?.signal(known.project.key, undefined, undefined, uri.fsPath, !kind);
		}
		if (kind || this.store.tracksUri(id)) {
			if (this.existence.get(id) === false) { return; }
			this.existence.set(id, false);
			this.reads.delete(id);
			for (const work of this.fileWork) { if (work.uri === id) { this.fileWork.delete(work); } }
			this.dirty.delete(id);
			if (known && kind && source) {
				this.invalidateFileCoverage(known, source, kind, role ?? id, role ? 'changed' : 'deleted');
				if (kind === 'metadata' && !role) { this.store.invalidateSourceCoverage(known.project.key, [source.key], [kind]); }
			}
			const descriptor = source && kind === 'metadata' && isInventoryDescriptor(source, uri.fsPath);
			if (known && kind && !role && (descriptor || this.modes?.inventoryIncludes(known.project.key, uri.fsPath) !== false)) {
				this.store.bumpInventory(known.project.key);
			}
			this.scheduler.cancelForFile(id);
			const affected = [...this.store.removeUri(id)];
			if (descriptor && !sameFile(source.entry, uri.fsPath)) {
				affected.push(...this.store.invalidateInventory(vscode.Uri.file(source.entry).toString()));
			}
			if (known && kind === 'metadata' && this.modes?.isChanges(known.project.key)) {
				this.store.invalidateMetadataFile(known.project, uri.fsPath);
			}
			const schedule = () => {
				if (known && source && kind === 'metadata' && this.projects.auto(known, kind)) {
					if (role) {
						this.scheduler.schedule(known.project.root, role, undefined, [kind], [source.key]);
						this.rescheduleAffected(affected.filter(item => item.targetUri !== role), known.project.key);
						return;
					}
					this.scheduler.scheduleSource(known.project.root, source.key, kind);
					this.rescheduleAffected(affected.filter(item => item.sourceKind !== kind || item.sourceKey !== source.key), known.project.key);
					return;
				}
				this.rescheduleAffected(affected, known?.project.key);
			};
			if (!known || !this.modes?.signal(known.project.key, id, schedule, uri.fsPath)) { schedule(); }
		} else {
			const pairs = this.store.removeDirectory(id);
			if (!pairs && ![...this.projects.known.values()].some(({ paths }) =>
				paths.roots.some(source => sameOrUnder(source.root, uri.fsPath)))) { return; }
			this.rescheduleAffected(pairs ?? []);
			for (const entry of this.projects.known.values()) {
				if (sameOrUnder(entry.project.root, uri.fsPath)) { this.scheduler.cancelProject(entry.project.key); }
				const owner = entry.paths.sourceForFile(uri.fsPath);
				const selection = this.store.sourceScope.snapshot(entry.project.key);
				const affected = entry.paths.roots.filter(source => selection.enabled(source.key) &&
					(source.key === owner?.key || sameOrUnder(source.root, uri.fsPath)));
				if (!affected.length) { continue; }
				this.store.invalidateSourceCoverage(entry.project.key, affected.map(source => source.key));
				this.store.bumpInventory(entry.project.key);
				if (!this.modes?.signal(entry.project.key, undefined, undefined, uri.fsPath, true) && this.projects.auto(entry)) {
					this.scheduler.scheduleSources(entry.project.root, affected.map(source => source.key));
				}
			}
		}
	}
	private async changedDirectory(uri: vscode.Uri, known: KnownProject): Promise<void> {
		if (known.paths.excludedDirectory(uri.fsPath)) { return; }
		const id = canonicalFileUri(uri.toString());
		const owner = known.paths.sourceForFile(uri.fsPath);
		const sources = known.paths.roots.filter(source => source.key === owner?.key || sameOrUnder(source.root, uri.fsPath));
		const before = this.store.sourceScope.snapshot(known.project.key);
		const gitMode = this.modes?.isChanges(known.project.key);
		if (!gitMode && sources.length && !sources.some(source => before.enabled(source.key))) { return; }
		try {
			const stat = await vscode.workspace.fs.stat(uri);
			if (this.disposed || this.projects.owner(uri.fsPath) !== known) { return; }
			known.directoryErrors.delete(id);
			if (!(stat.type & vscode.FileType.Directory)) { return; }
			const version = JSON.stringify(['directory', stat.ctime, stat.mtime]);
			if (this.versions.get(id) === version) { return; }
			this.versions.set(id, version);
			if (this.modes?.topologyChanged(known.project.key)) { return; }
			if (!sources.length) { this.projects.refresh({ projects: true, files: [uri.fsPath] }); return; }
			const selection = this.store.sourceScope.snapshot(known.project.key);
			const active = sources.filter(source => before.enabled(source.key) && selection.current(source.key, before.generation(source.key)));
			if (!active.length) { return; }
			this.store.invalidateSourceCoverage(known.project.key, active.map(source => source.key));
			this.store.bumpInventory(known.project.key);
			if (this.projects.auto(known)) {
				for (const source of active) { this.scheduler.scheduleSource(known.project.root, source.key); }
			}
		} catch (error) {
			if (this.disposed || this.projects.owner(uri.fsPath) !== known) { return; }
			const code = (error as NodeJS.ErrnoException)?.code;
			if (code === 'FileNotFound' || code === 'ENOENT' || code === 'ENOTDIR') { return; }
			const message = error instanceof Error ? error.message : String(error);
			const failure = { code: 'sourceInventoryUnavailable', message, projectKey: known.project.key, path: uri.fsPath };
			if (!sources.length) { known.directoryErrors.set(id, failure); }
			const live = this.store.sourceScope.snapshot(known.project.key);
			const affected = sources.filter(source => before.enabled(source.key) && live.current(source.key, before.generation(source.key)));
			const rules = known.settings && this.rules.select(known.settings);
			for (const source of affected) {
				this.store.invalidateSourceCoverage(known.project.key, [source.key], undefined, { ...failure, sourceKey: source.key }, rules);
			}
			log.warn('Создание каталога: ' + message);
		}
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.projects.dispose();
		for (const disposable of this.subscriptions) { disposable.dispose(); }
		this.reads.clear(); this.fileWork.clear(); this.versions.clear(); this.dirty.clear(); this.existence.clear();
	}
}
