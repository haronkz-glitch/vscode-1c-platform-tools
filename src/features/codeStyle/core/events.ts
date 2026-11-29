import * as path from 'node:path';
import * as vscode from 'vscode';
import { sameOrUnder } from '../../../shared/projectLayout';
import { canonicalFileUri } from './identity';
import { logger } from '../../../shared/logger';
import { onDidChangeMetadataFiles } from '../../metadata/metadataFileChanges';
import { EventProjects, type KnownProject, type SettingsChangedEvent } from './eventProjects';
import { RuleRegistry } from './ruleRegistry';
import { SettingsProvider } from './settings';
import { IssueStore, type AffectedPair } from './issueStore';
import { ScanScheduler } from './scheduler';
import type { CheckModeProjects } from './checkModeProjects';
import { sameFile } from '../sources/projectSource';
import { fileFingerprint } from '../sources/bslSource';
import type { ProjectRef, ProjectSettingsState, SourceKind, SourceRef } from './types';
export type { SettingsChangedEvent } from './eventProjects';

const log = logger.scope('code-style');
const isBsl = (file: string): boolean => /\.bsl$/i.test(file);
const isMetadata = (file: string): boolean => /\.(?:xml|mdo)$/i.test(file);

/** Routes file/project/settings signals into Store invalidation and coalesced schedules. */
export class CodeStyleEvents implements vscode.Disposable {
	private readonly subscriptions: vscode.Disposable[] = [];
	private readonly projects: EventProjects;
	private readonly versions = new Map<string, string>();
	private readonly existence = new Map<string, boolean>();
	private readonly reads = new Map<string, { created: boolean }>();
	private readonly dirty = new Set<string>();
	private disposed = false;
	constructor(
		private readonly rules: RuleRegistry,
		settings: SettingsProvider,
		private readonly store: IssueStore,
		private readonly scheduler: ScanScheduler,
		onSettingsChanged: (event: SettingsChangedEvent) => void,
		private readonly modes?: CheckModeProjects
	) {
		this.projects = new EventProjects(rules, settings, store, scheduler,
			(uri, created) => { void this.changedFile(uri, created); }, uri => this.deleted(uri), onSettingsChanged, modes);
		this.subscriptions.push(
			vscode.workspace.onDidChangeTextDocument(({ document }) => {
				if (this.disposed || !this.rules.list().length || document.uri.scheme !== 'file') { return; }
				const id = canonicalFileUri(document.uri.toString());
				if (document.isDirty) {
					if (this.store.tracksUri(id) || this.fileTarget(this.projects.owner(document.uri.fsPath), document.uri.fsPath)) {
						this.markDirty(id);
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
	private fileTarget(known: KnownProject | undefined, file: string): { source: SourceRef; kind: SourceKind } | undefined {
		if (!known || (!isBsl(file) && !isMetadata(file))) { return undefined; }
		const source = known.paths.sourceForFile(file);
		if (!source || !this.store.sourceScope.snapshot(known.project.key).enabled(source.key)) { return undefined; }
		if (isMetadata(file)) { return { source, kind: 'metadata' }; }
		return known.paths.excludedDirectory(path.dirname(file)) ? undefined : { source, kind: 'bsl' };
	}
	private markDirty(id: string): void {
		if (this.dirty.has(id)) { return; }
		this.dirty.add(id);
		this.reads.delete(id);
		this.versions.delete(id);
		this.store.invalidateUri(id);
		this.scheduler.cancelForFile(id);
	}
	private rescheduleAffected(affected: readonly AffectedPair[], confirmedKey?: string): void {
		const groups = new Map<string, AffectedPair[]>();
		for (const pair of affected) {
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
		if (!this.projects.known.size && this.projects.ready) { await this.projects.ready; }
		if (this.disposed) { return; }
		const known = this.projects.owner(uri.fsPath);
		if (known && !known.paths.excludedDirectory(path.dirname(uri.fsPath))) {
			this.modes?.signal(known.project.key, undefined, undefined, uri.fsPath);
		}
		const { kind, source: owner } = this.fileTarget(known, uri.fsPath) ?? {};
		const generation = owner ? this.store.sourceScope.snapshot(owner.projectKey).generation(owner.key) : 0;
		const stillActive = (): boolean => !!owner && this.projects.owner(uri.fsPath) === known &&
			this.store.sourceScope.snapshot(owner.projectKey).current(owner.key, generation);
		const invalidate = (active: boolean): readonly AffectedPair[] => {
			const outdated = !active && !!(owner || this.fileTarget(this.projects.owner(uri.fsPath), uri.fsPath));
			const affected = this.store.invalidateUri(id, outdated);
			if (!outdated) { this.scheduler.cancelForFile(id); }
			return affected;
		};
		if (!kind && !this.store.tracksUri(id)) {
			if (created && known && !isBsl(uri.fsPath) && !isMetadata(uri.fsPath)) { await this.changedDirectory(uri, known); }
			return;
		}
		if (created && this.existence.get(id) !== true) {
			if (known && kind && this.modes?.inventoryIncludes(known.project.key, uri.fsPath) !== false) { this.store.bumpInventory(known.project.key); }
			this.existence.set(id, true);
		}
		if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.scheme === 'file' &&
			canonicalFileUri(document.uri.toString()) === id)) {
			this.markDirty(id);
			return;
		}
		const reverted = this.dirty.delete(id);
		const read = { created: created || Boolean(this.reads.get(id)?.created) };
		this.reads.set(id, read);
		try {
			const version = await fileFingerprint(uri.fsPath);
			if (this.disposed || this.reads.get(id) !== read) { return; }
			const active = stillActive();
			if (!active && !this.store.tracksUri(id)) { return; }
			const recorded = this.versions.get(id) ?? (read.created ? undefined : this.store.knownSourceVersion(id));
			if (!reverted && recorded === version) { return; }
			// Metadata edits can change the inventory of a source even when its entry file keeps its name.
			if (known && active && !read.created && (kind === 'metadata' || this.existence.get(id) === false) &&
				this.modes?.inventoryIncludes(known.project.key, uri.fsPath) !== false) {
				this.store.bumpInventory(known.project.key);
			}
			if (this.existence.get(id) === false) { this.existence.set(id, true); }
			this.versions.set(id, version);
			let dependents = invalidate(active).filter(item => item.targetUri !== id);
			const gitMode = known && this.modes?.isChanges(known.project.key);
			if (known && kind === 'metadata' && active && gitMode) { this.store.invalidateMetadataFile(known.project, uri.fsPath); }
			const schedule = () => {
				if (!(known && kind && owner && stillActive() && this.projects.auto(known, kind))) {
					this.rescheduleAffected(dependents, known?.project.key); return;
				}
				if (kind === 'metadata' && (gitMode || sameFile(owner.entry, uri.fsPath))) {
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
			const active = stillActive();
			if (!active && !this.store.tracksUri(id)) { return; }
			this.versions.delete(id);
			invalidate(active);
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
		const { kind, source } = this.fileTarget(known, uri.fsPath) ?? {};
		if (known && !known.paths.excludedDirectory(path.dirname(uri.fsPath))) {
			this.modes?.signal(known.project.key, undefined, undefined, uri.fsPath, !kind);
		}
		if (kind || this.store.tracksUri(id)) {
			if (this.existence.get(id) === false) { return; }
			this.existence.set(id, false);
			this.reads.delete(id);
			this.dirty.delete(id);
			if (known && kind && this.modes?.inventoryIncludes(known.project.key, uri.fsPath) !== false) { this.store.bumpInventory(known.project.key); }
			this.scheduler.cancelForFile(id);
			const affected = this.store.removeUri(id);
			if (known && kind === 'metadata' && this.modes?.isChanges(known.project.key)) {
				this.store.invalidateMetadataFile(known.project, uri.fsPath);
			}
			const schedule = () => {
				this.rescheduleAffected(affected, known?.project.key);
				if (known && source && kind === 'metadata' && this.projects.auto(known, kind)) {
					this.scheduler.scheduleSource(known.project.root, source.key, kind);
				}
			};
			if (!known || !this.modes?.signal(known.project.key, id, schedule, uri.fsPath)) { schedule(); }
		} else if (this.store.tracksDirectory(id) || [...this.projects.known.values()].some(({ paths }) =>
			paths.roots.some(source => sameOrUnder(source.root, uri.fsPath)))) {
			this.rescheduleAffected(this.store.removeDirectory(id));
			for (const entry of this.projects.known.values()) {
				if (sameOrUnder(entry.project.root, uri.fsPath)) { this.scheduler.cancelProject(entry.project.key); }
				const owner = entry.paths.sourceForFile(uri.fsPath);
				const selection = this.store.sourceScope.snapshot(entry.project.key);
				const affected = entry.paths.roots.filter(source => selection.enabled(source.key) &&
					(source.key === owner?.key || sameOrUnder(source.root, uri.fsPath)));
				if (!affected.length) { continue; }
				this.store.bumpInventory(entry.project.key);
				if (!this.modes?.signal(entry.project.key, undefined, undefined, uri.fsPath, true) && this.projects.auto(entry)) {
					this.scheduler.scheduleSources(entry.project.root, affected.map(source => source.key));
				}
			}
		}
	}
	private async changedDirectory(uri: vscode.Uri, known: KnownProject): Promise<void> {
		try {
			if (known.paths.excludedDirectory(uri.fsPath)) { return; }
			const owner = known.paths.sourceForFile(uri.fsPath);
			const sources = known.paths.roots.filter(source =>
				source.key === owner?.key || sameOrUnder(source.root, uri.fsPath));
			const before = this.store.sourceScope.snapshot(known.project.key);
			if (sources.length && !sources.some(source => before.enabled(source.key))) { return; }
			const stat = await vscode.workspace.fs.stat(uri);
			if (this.disposed || this.projects.owner(uri.fsPath) !== known || !(stat.type & vscode.FileType.Directory)) { return; }
			if (this.modes?.signal(known.project.key, undefined, undefined, uri.fsPath, true)) { return; }
			const id = canonicalFileUri(uri.toString());
			const version = JSON.stringify(['directory', stat.ctime, stat.mtime]);
			if (this.versions.get(id) === version) { return; }
			this.versions.set(id, version);
			if (!sources.length) { this.projects.refresh(); return; }
			const selection = this.store.sourceScope.snapshot(known.project.key);
			const active = sources.filter(source => before.enabled(source.key) && selection.current(source.key, before.generation(source.key)));
			if (!active.length) { return; }
			this.store.bumpInventory(known.project.key);
			if (this.projects.auto(known)) {
				for (const source of active) { this.scheduler.scheduleSource(known.project.root, source.key); }
			}
		} catch (error) { log.warn('Создание каталога: ' + String(error)); }
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.projects.dispose();
		for (const disposable of this.subscriptions) { disposable.dispose(); }
		this.reads.clear(); this.versions.clear(); this.dirty.clear(); this.existence.clear();
	}
}
