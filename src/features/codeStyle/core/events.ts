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
import { isExcludedBslFile, sameFile, sourceForFile, sourceRoots } from '../sources/projectSource';
import { fileFingerprint } from '../sources/bslSource';
import type { SourceKind } from './types';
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
		onSettingsChanged: (event: SettingsChangedEvent) => void
	) {
		this.projects = new EventProjects(rules, settings, store, scheduler,
			(uri, created) => { void this.changedFile(uri, created); }, uri => this.deleted(uri), onSettingsChanged);
		this.subscriptions.push(
			vscode.workspace.onDidChangeTextDocument(({ document }) => {
				if (this.disposed || !this.rules.list().length || document.uri.scheme !== 'file') { return; }
				const id = canonicalFileUri(document.uri.toString());
				if (document.isDirty) {
					if (this.store.tracksUri(id) || this.fileKind(this.projects.owner(document.uri.fsPath), document.uri.fsPath)) {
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
	private fileKind(known: KnownProject | undefined, file: string): SourceKind | undefined {
		if (!known || (!isBsl(file) && !isMetadata(file)) || !sourceForFile(known.project, file)) { return undefined; }
		if (isMetadata(file)) { return 'metadata'; }
		return isExcludedBslFile(known.project, file) ? undefined : 'bsl';
	}
	private markDirty(id: string): void {
		if (this.dirty.has(id)) { return; }
		this.dirty.add(id);
		this.reads.delete(id);
		this.versions.delete(id);
		this.store.invalidateUri(id);
		this.scheduler.cancelForFile(id);
	}
	private rescheduleAffected(affected: readonly AffectedPair[]): void {
		for (const key of new Set(affected.map(pair => pair.projectKey))) {
			const known = this.projects.known.get(key);
			if (!known || !this.projects.auto(known)) { continue; }
			this.scheduler.schedulePairs(known.project.root, affected.filter(pair =>
				pair.projectKey === key && known.settings?.rules[pair.ruleId]?.enabled)
				.map(({ ruleId, targetKey }) => ({ ruleId, targetKey })));
		}
	}
	private async changedFile(uri: vscode.Uri, created = false): Promise<void> {
		if (this.disposed || !this.rules.list().length || uri.scheme !== 'file') { return; }
		const id = canonicalFileUri(uri.toString());
		if (!this.projects.known.size && this.projects.ready) { await this.projects.ready; }
		if (this.disposed) { return; }
		const known = this.projects.owner(uri.fsPath);
		const kind = this.fileKind(known, uri.fsPath);
		if (!kind && !this.store.tracksUri(id)) {
			if (created && known && !isBsl(uri.fsPath) && !isMetadata(uri.fsPath)) { await this.changedDirectory(uri, known); }
			return;
		}
		if (created && this.existence.get(id) !== true) {
			if (known && kind) { this.store.bumpInventory(known.project.key); }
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
			const recorded = this.versions.get(id) ?? (read.created ? undefined : this.store.knownSourceVersion(id));
			if (!reverted && recorded === version) { return; }
			// Metadata edits can change the inventory of a source even when its entry file keeps its name.
			if (known && kind && !read.created && (kind === 'metadata' || this.existence.get(id) === false)) {
				this.store.bumpInventory(known.project.key);
			}
			if (this.existence.get(id) === false) { this.existence.set(id, true); }
			this.versions.set(id, version);
			let dependents = this.store.invalidateUri(id).filter(item => item.targetUri !== id);
			this.scheduler.cancelForFile(id);
			if (known && this.projects.known.get(known.project.key) === known && kind && this.projects.auto(known, kind)) {
				const source = sourceForFile(known.project, uri.fsPath)!;
				if (kind === 'metadata' && sameFile(source.entry, uri.fsPath)) {
					this.scheduler.scheduleSource(known.project.root, source.key, kind);
					dependents = dependents.filter(item => item.sourceKind !== kind || item.sourceKey !== source.key);
				} else {
					this.scheduler.schedule(known.project.root, id, undefined, [kind]);
				}
			}
			this.rescheduleAffected(dependents);
		} catch (error) {
			if (this.disposed || this.reads.get(id) !== read) { return; }
			this.versions.delete(id);
			this.store.invalidateUri(id);
			this.scheduler.cancelForFile(id);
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
		const kind = this.fileKind(known, uri.fsPath);
		if (kind || this.store.tracksUri(id)) {
			if (this.existence.get(id) === false) { return; }
			this.existence.set(id, false);
			this.reads.delete(id);
			this.dirty.delete(id);
			if (known && kind) { this.store.bumpInventory(known.project.key); }
			this.scheduler.cancelForFile(id);
			this.rescheduleAffected(this.store.removeUri(id));
			if (known && kind === 'metadata' && this.projects.auto(known, kind)) {
				this.scheduler.scheduleSource(known.project.root, sourceForFile(known.project, uri.fsPath)!.key, kind);
			}
		} else if (this.store.tracksDirectory(id) || [...this.projects.known.values()].some(({ project }) =>
			sourceRoots(project).some(source => sameOrUnder(source.root, uri.fsPath)))) {
			this.rescheduleAffected(this.store.removeDirectory(id));
			for (const entry of this.projects.known.values()) {
				if (sameOrUnder(entry.project.root, uri.fsPath)) { this.scheduler.cancelProject(entry.project.key); }
				else if (!sourceRoots(entry.project).some(source =>
					sameOrUnder(uri.fsPath, source.root) || sameOrUnder(source.root, uri.fsPath))) { continue; }
				this.store.bumpInventory(entry.project.key);
				if (this.projects.auto(entry)) { this.scheduler.schedule(entry.project.root); }
			}
		}
	}
	private async changedDirectory(uri: vscode.Uri, known: KnownProject): Promise<void> {
		try {
			const stat = await vscode.workspace.fs.stat(uri);
			if (this.disposed || this.projects.owner(uri.fsPath) !== known || !(stat.type & vscode.FileType.Directory)) { return; }
			const id = canonicalFileUri(uri.toString());
			const version = JSON.stringify(['directory', stat.ctime, stat.mtime]);
			if (this.versions.get(id) === version) { return; }
			this.versions.set(id, version);
			const owner = sourceForFile(known.project, uri.fsPath);
			const sources = sourceRoots(known.project).filter(source =>
				source.key === owner?.key || sameOrUnder(source.root, uri.fsPath));
			if (!sources.length) { this.projects.refresh(); return; }
			this.store.bumpInventory(known.project.key);
			if (this.projects.auto(known)) {
				for (const source of sources) { this.scheduler.scheduleSource(known.project.root, source.key); }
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
