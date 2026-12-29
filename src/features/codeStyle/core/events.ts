import { omitRecreated, type Selection } from './store/fileSelection';
import type { SliceLookup } from '../workers/dataProtocol';
import { lstat } from 'node:fs/promises';
import { formAt, contentName } from '../sources/forms/formPaths';
import type { InventoryChange, InventorySlice } from '../contracts/inputs';
import { inventoryChange, visibleInput, isInventoryDirectory, isInventoryDescriptor, isMetadataFile as isMetadata, roleRightsOwner, storageIndexOwner } from '../sources/project/metadataFilePaths';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { sameOrUnder } from '../../../shared/projectLayout';
import { canonicalFileUri, retryPair, targetKeyOf } from './identity';
import { logger } from '../../../shared/logger';
import { onDidChangeMetadataFiles } from '../../metadata/metadataFileChanges';
import { EventProjects, type KnownProject, type SettingsChangedEvent, type EventProjectStore } from './eventProjects';
import { RuleRegistry } from './ruleCatalog/ruleRegistry';
import { SettingsProvider } from './settings';
import { IssueStore, type AffectedPair } from './issueStore';
import { ScanScheduler } from './scheduler';
import type { CheckModeProjects } from './checkModeProjects';
import { sameFile, type PreparedProjectSources } from '../sources/project/projectSource';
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
	private readonly versions = new Map<string, { version: string | null; sequence: number }>();
	private sequence = 0;

	versionsAfterStart() {
		const start = this.sequence;
		return (uri: string) => {
			const fact = this.versions.get(uri);
			return fact && fact.sequence > start ? fact.version : undefined;
		};
	}
	private readonly deleting = new Map<string, Set<string>>();
	private readonly existence = new Map<string, boolean | 'created'>();
	private readonly reads = new Map<string, { created: boolean; wasDeleted: boolean; inventoryBumped: boolean; written: boolean }>();
	private readonly fileWork = new Set<{ uri: string; path: string; projects: Set<string>; unresolved: boolean; layout: boolean }>();
	private readonly dirty = new Map<string, InventoryChange | undefined>();
	private disposed = false;
	constructor(
		private readonly rules: RuleRegistry,
		settings: SettingsProvider,
		private readonly store: import('../workers/storeClient').StoreClient | EventProjectStore & Pick<IssueStore, 'onDidChangeBeforeCommit' | 'tracksUri' | 'sourceScope' | 'invalidateUri' | 'invalidateFileCoverage' |
			'applyFileChange' | 'inventoryRevision' | 'invalidateDescriptor' | 'beginSourceRead' | 'setDirtyKind' | 'setDirtyFile' | 'isDirtyFile' | 'rootConfirmation' | 'needsInventory' |
			'trackedProjects' | 'invalidateInventory' | 'knownSourceVersion' | 'bumpInventory' | 'invalidateSourceCoverage' |
			'prepareSelection' | 'checkScope' | 'removeUri' | 'removeDirectory'>,
		private readonly scheduler: ScanScheduler,
		onSettingsChanged: (event: SettingsChangedEvent) => void,
		private readonly modes?: CheckModeProjects,
		private readonly refine?: (project: ProjectRef, source: SourceRef, revision: number, version: string | undefined, kinds: readonly string[], lookup?: SliceLookup) => Promise<InventorySlice>,
		private readonly readInputChanged?: (file: string, structural: boolean) => void,
		sourceWatchChanged?: (projectKey: string, watching: boolean) => void,
		private readonly editorChanged?: (uri: string, dirty: boolean) => void,
	) {
		this.projects = new EventProjects(rules, settings, store, scheduler,
			(uri, created) => { void this.changedFile(uri, created, !created); }, uri => this.deleted(uri), onSettingsChanged, modes, known => {
				for (const { uri, isDirty } of vscode.workspace.textDocuments) {
					if (isDirty && uri.scheme === 'file') {
						const roles = this.fileRoles(known, uri.fsPath);
						if (roles.data || roles.target?.kind === 'form') { this.markDirty(canonicalFileUri(uri.toString()), uri.fsPath, roles); }
					}
				}
			}, sourceWatchChanged);
		this.subscriptions.push(
			store.onDidChangeBeforeCommit(affected => this.rescheduleAffected(affected)),
			vscode.workspace.onDidChangeTextDocument(({ document }) => {
				if (this.disposed || document.uri.scheme !== 'file') { return; }
				const id = canonicalFileUri(document.uri.toString());
				if (document.isDirty) {
					const known = this.projects.owner(document.uri.fsPath);
					const roles = this.fileRoles(known, document.uri.fsPath);
					if (this.store.tracksUri(id) || roles.target || roles.data) {
						this.markDirty(id, document.uri.fsPath, roles);
					}
				} else { this.documentClean(document.uri, id); }
			}),
			vscode.workspace.onDidCloseTextDocument((document) => {
				if (!this.disposed && document.uri.scheme === 'file') {
					this.documentClean(document.uri, canonicalFileUri(document.uri.toString()));
				}
			}),
			vscode.workspace.onDidSaveTextDocument((document) => { void this.changedFile(document.uri, false, true); }),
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
	applySourceSettings(key: string, state: ProjectSettingsState, project?: ProjectRef, paths?: PreparedProjectSources): void {
		this.projects.applySourceSettings(key, state, project, paths);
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
	private fileRoles(known: KnownProject | undefined, file: string) {
		const source = known?.paths.sourceForFile(file);
		return { known, source, data: this.dataSource(known, file, source), target: this.fileTarget(known, file, source) };
	}
	private dataSource(known: KnownProject | undefined, file: string, source: SourceRef | undefined): SourceRef | undefined {
		if (!known || !isMetadata(file)) { return; }
		if (!source || !isInventoryDescriptor(source, file)) { return; }
		const selection = this.store.sourceScope.snapshot(known.project.key);
		if (this.store.tracksUri(canonicalFileUri(vscode.Uri.file(source.entry).toString())) ||
			known.kinds.length && visibleInput(known.project, known.paths, source, selection.enabled)) { return source; }
	}
	private fileTarget(known: KnownProject | undefined, file: string, source: SourceRef | undefined): { source: SourceRef; kind: SourceKind; role?: string } | undefined {
		if (!known || (!isBsl(file) && !isMetadata(file) && !contentName(file))) { return undefined; }
		if (!source || !this.store.sourceScope.snapshot(known.project.key).enabled(source.key)) { return undefined; }
		if (contentName(file)) {
			const form = formAt(source, file);
			if (form?.role === 'content') {
				return known.paths.excludedDirectory(path.dirname(file)) ? undefined : { source, kind: 'form' };
			}
			if (!isMetadata(file)) { return undefined; }
		}
		if (isMetadata(file)) {
			const role = roleRightsOwner(source, file) ?? storageIndexOwner(source, file);
			if (/\.(?:rights|aindex)$/i.test(file) && !role) { return undefined; }
			return { source, kind: 'metadata', role: role && canonicalFileUri(vscode.Uri.file(role).toString()) };
		}
		return known.paths.excludedDirectory(path.dirname(file)) ? undefined : { source, kind: 'bsl' };
	}
	/** Resolve only this module's sibling; no project walk or second watcher on the Host. */
	private async formForModule(known: KnownProject | undefined, source: SourceRef | undefined, file: string) {
		if (!known || !source || !this.projects.auto(known, 'form') || !/Module\.bsl$/i.test(file)) { return; }
		const location = formAt(source, file);
		if (location?.role !== 'module') { return; }
		const content = known.paths.resolve(location.content);
		if (content.source?.key !== source.key || content.excluded) { return; }
		try { if ((await lstat(content.file)).isFile()) { return content; } }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { log.warn(String(error)); } }
	}

	private scheduleLinkedForm(known: KnownProject | undefined, owner: SourceRef | undefined,
		form: Awaited<ReturnType<CodeStyleEvents['formForModule']>>, affected: readonly AffectedPair[]) {
		if (!known || !owner || !form || !this.projects.auto(known, 'form')) { return affected; }
		const scope = this.store.checkScope(known.project.key);
		if (scope.mode !== 'all' && !scope.changed?.allowsFile(owner, 'form', form.file)) { return affected; }
		this.scheduler.schedule(known.project.root, form.uri, undefined, ['form'], [owner.key]);
		return affected.filter(pair => !(pair.sourceKey === owner.key && pair.sourceKind === 'form' && pair.targetUri === form.uri));
	}
	private markDirty(id: string, file: string, roles: ReturnType<CodeStyleEvents['fileRoles']>): void {
		const { known, data } = roles;
		const change = data && inventoryChange(data, file);
		if (this.dirty.has(id) && this.dirty.get(id)?.root === change?.root &&
			this.store.isDirtyFile(id) && !this.reads.has(id)) { return; }
		const release = 'hold' in this.store && this.store.hold(new Set(known ? [known.project.key] : this.store.trackedProjects(id)), file);
		try { this.invalidateDirty(id, file, roles, change); }
		finally { if (release) { release(); } }
	}
	private invalidateDirty(id: string, file: string, roles: ReturnType<CodeStyleEvents['fileRoles']>, change: InventoryChange | undefined): void {
		const { known, target } = roles;
		if (this.dirty.has(id)) {
			if (this.dirty.get(id)?.root === change?.root) { return; }
			this.clearDirty(id);
		}
		this.dirty.set(id, change);
		this.editorChanged?.(id, true);
		this.store.setDirtyFile(id, true);
		this.reads.delete(id);
		this.versions.delete(id);
		this.store.applyFileChange(() => {
			if (known && target) { this.invalidateFileCoverage(known, target.source, target.kind, target.role ?? id, 'dirty'); }
			if (change) {
				this.store.setDirtyKind(id, change, true);
				this.store.bumpInventory(change.projectKey);
				this.store.invalidateDescriptor(id, { ...change, contentOnly: true });
			} else { this.store.invalidateUri(id); }
		});
		if (target?.kind === 'bsl') { this.scheduler.revokeBsl?.(targetKeyOf(target.source, 'bsl', file), 'dirtySource'); }
		this.scheduler.cancelForFile(id);
	}
	private documentClean(uri: vscode.Uri, id: string) {
		if (this.store.isDirtyFile(id)) { void this.changedFile(uri); }
		else { this.editorChanged?.(id, false); }
	}
	private clearDirty(id: string): readonly AffectedPair[] {
		const change = this.dirty.get(id);
		this.dirty.delete(id);
		this.editorChanged?.(id, false);
		const waiting = this.store.setDirtyFile(id, false);
		return change ? [...waiting, ...this.store.setDirtyKind(id, change, false)] : waiting;
	}
	private invalidateFileCoverage(known: KnownProject, source: SourceRef, kind: SourceKind, uri: string,
		change: 'changed' | 'deleted' | 'dirty', error?: CodeStyleError): void {
		const rules = known.settings && this.rules.select(known.settings, { kinds: [kind] });
		// The Store also knows formerly enabled rules with hidden inventory, including empty routes.
		this.store.invalidateFileCoverage(known.project.key, source.key, kind, uri, change, error, rules?.map(rule => rule.id) ?? []);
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
			const exact = pairs;
			const key = pairs[0].projectKey;
			const schedule = () => {
				const known = this.projects.known.get(key);
				if (!known?.settings?.scanOnSave || !this.store.sourceScope.snapshot(key).enabled(source)) { return; }
				const scope = this.store.checkScope(key);
				const enabled = exact.filter(pair => {
					if (!known.settings?.rules[pair.ruleId]?.enabled) { return false; }
					const file = vscode.Uri.parse(pair.targetUri).fsPath;
					const owner = known.paths.sourceForFile(file);
					return owner?.key === source && (scope.mode === 'all' || scope.changed?.allowsFile(owner, pair.sourceKind, file));
				}).map(retryPair);
				if (enabled.length) { this.scheduler.schedulePairs(known.project.root, enabled, source); }
			};
			if (key === confirmedKey) { schedule(); }
			else { this.projects.afterStatus(key, JSON.stringify(['dependencies', source, exact]), schedule); }
		}
	}
	private async changedFile(uri: vscode.Uri, created = false, written = false): Promise<void> {
		if (this.disposed || uri.scheme !== 'file') { return; }
		const changed = canonicalFileUri(uri.toString());
		this.deleting.delete(changed);
		// A create below a previously removed directory reopens that directory even if no separate directory create arrived.
		if (created && this.existence.size) {
			for (let dir = path.dirname(uri.fsPath), parent = ''; dir !== parent; parent = dir, dir = path.dirname(dir)) {
				const ancestor = canonicalFileUri(vscode.Uri.file(dir).toString());
				if (this.existence.get(ancestor) === false) { this.existence.set(ancestor, true); }
			}
		}
		for (const [root, survivors] of this.deleting) {
			if (sameOrUnder(uri.fsPath, vscode.Uri.parse(root).fsPath)) { survivors.add(uri.fsPath); }
		}
		this.readInputChanged?.(uri.fsPath, created);
		const id = canonicalFileUri(uri.toString());
		if (!this.rules.size) { this.clearDirty(id); return; }
		const known = this.projects.owner(uri.fsPath);
		if (known && this.projects.bindingChanged(known, uri.fsPath)) { return; }
		const roles = this.fileRoles(known, uri.fsPath);
		const { data, target, source } = roles;
		const projects = new Set(this.store.trackedProjects(id));
		const directory = created && !!known && !known.paths.excludedDirectory(uri.fsPath) &&
			((!isBsl(uri.fsPath) && !isMetadata(uri.fsPath)) || this.modes?.isChanges(known.project.key) === true);
		const layout = directory && !source;
		if (known && (data || target || directory)) {
			projects.add(known.project.key);
		}
		const work = { uri: id, path: uri.fsPath, projects, layout, unresolved: !known && !!this.projects.ready && !this.projects.known.size };
		this.fileWork.add(work);
		const release = 'hold' in this.store && this.store.hold(projects, uri.fsPath, directory);
		try { await this.readChangedFile(uri, id, created, written, roles); }
		catch (error) { log.error('Не удалось обработать изменение Code Style: ' + String(error)); }
		finally { this.fileWork.delete(work); if (release) { release(); } }
	}
	private async readChangedFile(uri: vscode.Uri, id: string, created: boolean, written: boolean,
		roles: ReturnType<CodeStyleEvents['fileRoles']>): Promise<void> {
		if (!this.projects.known.size && this.projects.ready) {
			await this.projects.ready;
			if (this.disposed) { return; }
			roles = this.fileRoles(this.projects.owner(uri.fsPath), uri.fsPath);
		}
		const { known, data, target } = roles;
		if (known && !known.paths.excludedDirectory(path.dirname(uri.fsPath))) {
			this.modes?.signal(known.project.key, undefined, undefined, uri.fsPath);
		}
		const { kind, source: owner, role } = target ?? (data ? { kind: 'metadata' as const, source: data, role: undefined } : {});
		let change = data && inventoryChange(data, uri.fsPath);
		const root = data && canonicalFileUri(vscode.Uri.file(data.entry).toString());
		let confirm: ReturnType<IssueStore['rootConfirmation']>;
		let slice: InventorySlice | undefined;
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
		let owners: Selection | undefined;
		const invalidate = (active: boolean): readonly AffectedPair[] => {
			const outdated = !active && !!(owner || this.fileRoles(this.projects.owner(uri.fsPath), uri.fsPath).target);
			if (!outdated) { this.scheduler.cancelForFile(id); }
			if (change) { return this.store.invalidateDescriptor(id, change, outdated ? 'dependencies' : 'file', active ? owners : undefined); }
			if (confirm && slice) { return confirm(slice, owners); }
			return this.store.invalidateUri(id, outdated, active ? owners : undefined);
		};
		if (!kind && !this.store.tracksUri(id)) {
			this.clearDirty(id);
			if (created && known && ((!isBsl(uri.fsPath) && !isMetadata(uri.fsPath)) || this.modes?.isChanges(known.project.key))) {
				await this.changedDirectory(uri, known);
			}
			return;
		}
		let inventoryBumped = previous?.inventoryBumped === true;
		if (firstCreate) {
			this.existence.set(id, addedDescriptor ? 'created' : true);
			if (inInventory && !this.versions.get(id)?.version && (wasDeleted || !this.store.knownSourceVersion(id))) {
				this.store.bumpInventory(known.project.key);
				inventoryBumped = true;
			}
		}
		if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.scheme === 'file' &&
			canonicalFileUri(document.uri.toString()) === id)) {
			this.markDirty(id, uri.fsPath, roles);
			return;
		}
		const reverted = this.store.isDirtyFile(id);
		const finish = root && this.store.beginSourceRead(root);
		const read = { created: firstCreate || previous?.created === true, wasDeleted, inventoryBumped,
			written: written || previous?.written === true };
		this.reads.set(id, read);
		const selection = known && kind === 'metadata' && !descriptor && this.modes?.isChanges(known.project.key)
			? this.store.prepareSelection({ kind: 'metadata', project: known.project, file: uri.fsPath }) : undefined;
		let readingSource = true;
		try {
			const [version, linkedForm] = await Promise.all([fileFingerprint(uri.fsPath), this.formForModule(known, owner, uri.fsPath)]);
			readingSource = false;
			if (this.disposed || this.reads.get(id) !== read) { return; }
			let active = stillActive();
			if (!active && !data && !this.store.tracksUri(id)) { return; }
			const recorded = this.versions.get(id)?.version ?? (wasDeleted ? undefined : this.store.knownSourceVersion(id));
			if (wasDeleted || addedDescriptor) { this.existence.set(id, true); }
			if (!reverted && !addedDescriptor && recorded === version) {
				if (read.written && known && kind === 'bsl' && owner && active && !created && !read.created && !wasDeleted &&
					this.projects.auto(known, kind) && !this.modes?.isChanges(known.project.key) && this.store.checkScope(known.project.key).mode === 'all') {
					this.scheduler.confirmBslSave(known.project.root, id, owner.key, generation, version);
				}
				return;
			}
			// Metadata edits can change the inventory of a source even when its entry file keeps its name.
			if (inInventory && (active || data) && !read.inventoryBumped && (read.created || wasDeleted || kind === 'metadata')) {
				this.store.bumpInventory(known.project.key);
			}
			if (change && (!known?.kinds.length || !this.refine && (addedDescriptor || !recorded))) { change = { ...change, uncertain: true }; }
			if (data && known?.kinds.length && root && this.refine) {
				const revision = this.store.inventoryRevision(known.project.key);
				let kinds: readonly string[] | undefined, lookup: SliceLookup | undefined;
				try {
					if (!reverted && !created && root === id && active) {
						confirm = await this.store.rootConfirmation(root, known.project.key);
					}
					if (confirm) { kinds = confirm.kinds; }
					else if (change && await this.store.needsInventory(change)) {
						kinds = [change.kind];
						lookup = { name: change.name, key: change.key };
					}
				} catch (error) {
					// Store could not establish its readers. Continue with one conservative file fact.
					if (change) { change = { ...change, uncertain: true }; }
					log.warn('Store: не удалось уточнить зависимости изменения: ' + String(error));
				}
				if (kinds) {
					try {
						slice = await this.refine(known.project, data, revision, root === id ? version : undefined, kinds, lookup);
						if (await fileFingerprint(uri.fsPath) !== version || revision !== this.store.inventoryRevision(known.project.key) ||
							this.projects.owner(uri.fsPath) !== known ||
							this.store.sourceScope.snapshot(data.projectKey).generation(data.key) !== generation ||
							(root === id && slice.version !== version)) { slice = undefined; }
					} catch { slice = undefined; }
					if (change) { change = { ...change, current: slice, uncertain: !slice?.complete }; }
				}
				if (this.disposed || this.reads.get(id) !== read) { return; }
				active = stillActive();
			}
			if (selection && active) {
				await selection.resolve();
				owners = selection.result();
				if (this.disposed || this.reads.get(id) !== read) { return; }
				active = stillActive();
				if (!active || !known || !this.modes?.isChanges(known.project.key)) { owners = undefined; confirm = undefined; }
			}
			const sequence = ++this.sequence;
			this.versions.set(id, { version, sequence });
			const gitMode = known && this.modes?.isChanges(known.project.key);
			let dependents = this.store.applyFileChange(() => {
				if (known && active && kind && owner) {
					this.invalidateFileCoverage(known, owner, kind, role ?? id, 'changed');
					if (!role && kind === 'metadata' && (this.modes?.isChanges(known.project.key) && !descriptor || sameFile(owner.entry, uri.fsPath))) {
						this.store.invalidateSourceCoverage(known.project.key, [owner.key], [kind]);
					}
				}
				const affected = [...this.clearDirty(id), ...invalidate(active)].filter(item => item.targetUri !== id);
				return affected;
			});
			const update = known && kind === 'bsl' && active && owner && !gitMode && !created && !read.created && !wasDeleted
				? { projectKey: known.project.key, sourceKey: owner.key, generation,
					targetKey: targetKeyOf(owner, kind, uri.fsPath), version, sequence } : undefined;
			const scheduleBsl = (root: string, sourceKey: string, ids: readonly string[] | undefined) => {
				if (update && this.store.checkScope(update.projectKey).mode === 'all') {
					this.scheduler.scheduleBslFile(root, id, ids, sourceKey, { generation, version, sequence, written: read.written });
				} else { this.scheduler.schedule(root, id, ids, ['bsl'], [sourceKey]); }
			};
			const claimed = update && known && owner && kind === 'bsl'
				? this.scheduler.updateBsl?.(update, ids => {
					if (!this.disposed && this.versions.get(id)?.sequence === sequence && stillActive() && this.projects.auto(known, kind)) {
						scheduleBsl(known.project.root, owner.key, ids);
					}
				}) : undefined;
			const schedule = () => {
				if (stillActive() && this.versions.get(id)?.sequence === sequence) {
					dependents = [...this.scheduleLinkedForm(known, owner, linkedForm, dependents)];
				}
				if (!(known && kind && owner && stillActive() && this.projects.auto(known, kind))) {
					this.rescheduleAffected(dependents, known?.project.key); return;
				}
				if (role) {
					this.scheduler.schedule(known.project.root, role, undefined, [kind], [owner.key]);
					dependents = dependents.filter(item => item.targetUri !== role);
				} else if (kind === 'metadata' && (gitMode && !descriptor || sameFile(owner.entry, uri.fsPath))) {
					this.scheduler.scheduleSource(known.project.root, owner.key, kind);
					dependents = dependents.filter(item => item.sourceKind !== kind || item.sourceKey !== owner.key);
				} else {
					const scope = this.store.checkScope(known.project.key);
					if (scope.mode === 'all' || scope.changed?.allowsFile(owner, kind, uri.fsPath)) {
						const remaining = claimed?.size && known.settings ? this.rules.select(known.settings, { kinds: [kind] })
							.map(rule => rule.id).filter(ruleId => !claimed.has(ruleId)) : undefined;
						if (!remaining || remaining.length) {
							if (kind === 'bsl') { scheduleBsl(known.project.root, owner.key, remaining); }
							else { this.scheduler.schedule(known.project.root, id, remaining, [kind], [owner.key]); }
						}
					}
				}
				this.rescheduleAffected(dependents, known?.project.key);
			};
			if (!known || !this.modes?.signal(known.project.key, id, schedule, uri.fsPath)) { schedule(); }
		} catch (error) {
			if (this.disposed || this.reads.get(id) !== read) { return; }
			if (!readingSource) { throw error; }
			if (read.created && known && this.modes?.isChanges(known.project.key) &&
				error instanceof SourceDataError && error.code === 'unsupportedSource') {
				await this.changedDirectory(uri, known);
				return;
			}
			// An unreadable sidecar also invalidates proofs based on its owner.
			if (selection && stillActive()) {
				await selection.resolve();
				if (this.disposed || this.reads.get(id) !== read) { return; }
				if (known && this.modes?.isChanges(known.project.key)) { owners = selection.result(); }
			}
			const active = stillActive();
			if (!active && !data && !this.store.tracksUri(id)) { return; }
			this.versions.delete(id);
			if (data && !read.inventoryBumped) { this.store.bumpInventory(data.projectKey); }
			slice = undefined;
			confirm = undefined;
			if (change) { change = { ...change, current: undefined, uncertain: true }; }
			const message = error instanceof Error ? error.message : String(error);
			const failure = { code: 'sourceReadFailed', message, path: uri.fsPath };
			this.store.applyFileChange(() => {
				const affected = [...this.clearDirty(id), ...invalidate(active)];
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
			});
			log.warn('Изменённый файл недоступен: ' + uri.fsPath + ': ' + String(error));
		} finally {
			selection?.dispose();
			if (finish) { finish(); }
			if (this.reads.get(id) === read) { this.reads.delete(id); }
		}
	}
	private async deleted(uri: vscode.Uri): Promise<void> {
		if (this.disposed || uri.scheme !== 'file') { return; }
		const known = this.projects.owner(uri.fsPath);
		const release = 'hold' in this.store && this.store.hold(new Set(known ? [known.project.key] : []), uri.fsPath, true);
		const id = canonicalFileUri(uri.toString());
		if (this.deleting.has(id)) { if (release) { release(); } return; }
		const identity = new Set<string>();
		this.deleting.set(id, identity);
		try { await this.applyDeletion(uri, identity, () => this.deleting.get(id) === identity); }
		catch (error) { log.error('Не удалось обработать удаление Code Style: ' + String(error)); }
		finally { if (this.deleting.get(id) === identity) { this.deleting.delete(id); } if (release) { release(); } }
	}
	private async applyDeletion(uri: vscode.Uri, survivors: Set<string>, currentDeletion: () => boolean): Promise<void> {
		if (this.disposed || uri.scheme !== 'file') { return; }
		this.readInputChanged?.(uri.fsPath, true);
		const id = canonicalFileUri(uri.toString());
		if (!this.rules.size) { this.clearDirty(id); return; }
		const waiting = this.clearDirty(id);
		const known = this.projects.owner(uri.fsPath);
		if (known && this.projects.bindingChanged(known, uri.fsPath)) { return; }
		known?.directoryErrors.delete(id);
		const { data, target } = this.fileRoles(known, uri.fsPath);
		const change = data && inventoryChange(data, uri.fsPath);
		const { kind, source, role } = target ?? {};
		if (known && !known.paths.excludedDirectory(path.dirname(uri.fsPath))) {
			this.modes?.signal(known.project.key, undefined, undefined, uri.fsPath, !kind);
		}
		if (data || kind || waiting.length || this.store.tracksUri(id)) {
			if (this.existence.get(id) === false) { return; }
			this.existence.set(id, false);
			if (kind === 'bsl' && source) { this.scheduler.revokeBsl?.(targetKeyOf(source, kind, uri.fsPath), 'staleSource'); }
			const sequence = ++this.sequence;
			this.versions.set(id, { version: null, sequence });
			this.reads.delete(id);
			for (const work of this.fileWork) { if (work.uri === id) { this.fileWork.delete(work); } }
			let current: InventorySlice | undefined;
			const descriptor = source && kind === 'metadata' && isInventoryDescriptor(source, uri.fsPath);
			if (known && (data || kind && !role && (descriptor || this.modes?.inventoryIncludes(known.project.key, uri.fsPath) !== false))) {
				this.store.bumpInventory(known.project.key);
			}
			const selection = known && kind === 'metadata' && !descriptor && this.modes?.isChanges(known.project.key)
				? this.store.prepareSelection({ kind: 'metadata', project: known.project, file: uri.fsPath }) : undefined;
			try {
				const origin = source ?? data;
				const generation = origin && this.store.sourceScope.snapshot(origin.projectKey).generation(origin.key);
				let revision: number | undefined;
				if (known?.kinds.length && data && change && this.refine) {
					const key = known.project.key;
					revision = this.store.inventoryRevision(key);
					let needed = false;
					try { needed = await this.store.needsInventory(change); }
					catch (error) { log.warn('Store: не удалось уточнить зависимости удаления: ' + String(error)); }
					if (needed) {
						const work = { uri: id, path: uri.fsPath, projects: new Set([key]), layout: false, unresolved: false };
						this.fileWork.add(work);
						const finish = this.store.beginSourceRead(change.root);
						try { current = await this.refine(known.project, data, revision, undefined, [change.kind], { name: change.name, key: change.key }); }
						catch { current = undefined; }
						finally { finish(); this.fileWork.delete(work); }
					}
					if (this.disposed || this.existence.get(id) !== false || this.reads.has(id)) { return; }
				}
				const [linkedForm] = await Promise.all([this.formForModule(known, source, uri.fsPath), selection?.resolve()]);
				const owners = known && this.modes?.isChanges(known.project.key) ? selection?.result() : undefined;
				if (!currentDeletion() || this.disposed || this.existence.get(id) !== false || this.versions.get(id)?.sequence !== sequence || this.reads.has(id)) { return; }
				const outdated = !!(origin && (this.projects.owner(uri.fsPath) !== known ||
					this.store.sourceScope.snapshot(origin.projectKey).generation(origin.key) !== generation));
				if (outdated || data && revision !== undefined && this.store.inventoryRevision(data.projectKey) !== revision) { current = undefined; }
				let affected = this.store.applyFileChange(() => {
					if (known && kind && source && !outdated) {
						this.invalidateFileCoverage(known, source, kind, role ?? id, role ? 'changed' : 'deleted');
						if (kind === 'metadata' && !role) { this.store.invalidateSourceCoverage(known.project.key, [source.key], [kind]); }
					}
					if (!outdated) { this.scheduler.cancelForFile(id); }
					const affected = change ? this.store.invalidateDescriptor(id, { ...change, current, uncertain: !current?.complete },
						outdated ? 'dependencies' : 'remove', outdated ? undefined : owners) : this.store.removeUri(id, outdated ? undefined : owners);
					return [...waiting, ...affected];
				});
				const schedule = () => {
					if (!outdated && known && source && this.store.sourceScope.snapshot(known.project.key).enabled(source.key) &&
						this.existence.get(id) === false) { affected = [...this.scheduleLinkedForm(known, source, linkedForm, affected)]; }
					if (!outdated && known && source && kind === 'metadata' && this.projects.auto(known, kind) &&
						this.store.sourceScope.snapshot(known.project.key).enabled(source.key)) {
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
			} finally { selection?.dispose(); }
		} else {
			if (this.existence.get(id) === false) { return; }
			const selector = this.store.prepareSelection({ kind: 'directory', file: uri.fsPath });
			let found: Selection;
			try { await selector.resolve(); found = selector.result(); } finally { selector.dispose(); }
			if (this.disposed || !currentDeletion()) { return; }
			const live = [...survivors];
			if (live.length) { found = omitRecreated(found, candidate => live.some(path => sameOrUnder(vscode.Uri.parse(candidate).fsPath, path))); }
			const scheduled = new Map<KnownProject, string[]>();
			const affected = this.store.applyFileChange(() => {
				const removed = this.store.removeDirectory(id, found);
				const pairs = [...removed ?? []];
				for (const entry of this.projects.known.values()) {
					const owner = entry.paths.sourceForFile(uri.fsPath);
					const roots = entry.paths.roots.filter(source => sameOrUnder(source.root, uri.fsPath) ||
						source.key === owner?.key && (removed || isInventoryDirectory(source, uri.fsPath)));
					if (!roots.length) { continue; }
					const selection = this.store.sourceScope.snapshot(entry.project.key);
					const active = roots.filter(source => selection.enabled(source.key));
					const inputs = roots.filter(source => this.dataSource(entry, source.entry, entry.paths.sourceForFile(source.entry)));
					if (!active.length && !inputs.length) { continue; }
					pairs.push(...this.invalidateDirectory(entry, inputs, active));
					scheduled.set(entry, active.map(source => source.key));
				}
				return removed || scheduled.size ? pairs : undefined;
			});
			// A retained input received a version even when there was no result pair to reschedule.
			if (affected || found.uris.size) { this.existence.set(id, live.length > 0); }
			if (!affected) { return; }
			const covered = new Set<string>();
			for (const [entry, keys] of scheduled) {
				if (sameOrUnder(entry.project.root, uri.fsPath) && !live.some(file => sameOrUnder(file, entry.project.root))) { this.scheduler.cancelProject(entry.project.key); }
				if (!this.modes?.signal(entry.project.key, undefined, undefined, uri.fsPath, true) && keys.length && this.projects.auto(entry)) {
					this.scheduler.scheduleSources(entry.project.root, keys);
					for (const key of keys) { covered.add(key); }
				}
			}
			this.rescheduleAffected(affected.filter(pair => !covered.has(pair.sourceKey)));
		}
	}

	private invalidateDirectory(known: KnownProject, inputs: readonly SourceRef[], active: readonly SourceRef[], error?: CodeStyleError) {
		this.store.bumpInventory(known.project.key);
		const pairs = inputs.flatMap(source => this.store.invalidateInventory(vscode.Uri.file(source.entry).toString()));
		if (error) {
			const rules = known.settings && this.rules.select(known.settings);
			for (const source of active) {
				this.store.invalidateSourceCoverage(known.project.key, [source.key], undefined, { ...error, sourceKey: source.key }, rules);
			}
			for (const { projectKey, sourceKey, sourceKind, targetKey, ruleId, targetUri } of pairs) {
				this.store.invalidateFileCoverage(projectKey, sourceKey, sourceKind, targetUri, 'changed',
					{ ...error, projectKey, sourceKey, sourceKind, targetKey, ruleId }, [ruleId]);
			}
		} else { this.store.invalidateSourceCoverage(known.project.key, active.map(source => source.key)); }
		return pairs;
	}

	private async changedDirectory(uri: vscode.Uri, known: KnownProject): Promise<void> {
		if (known.paths.excludedDirectory(uri.fsPath)) { return; }
		const id = canonicalFileUri(uri.toString());
		const owner = known.paths.sourceForFile(uri.fsPath);
		const sources = known.paths.roots.filter(source => source.key === owner?.key || sameOrUnder(source.root, uri.fsPath));
		const before = this.store.sourceScope.snapshot(known.project.key);
		const inputs = sources.filter(source => this.dataSource(known, source.entry, known.paths.sourceForFile(source.entry)));
		if (!this.modes?.isChanges(known.project.key) && sources.length && !inputs.length && !sources.some(source => before.enabled(source.key))) { return; }
		const release = inputs.map(source => this.store.beginSourceRead(canonicalFileUri(vscode.Uri.file(source.entry).toString())));
		const activeSources = () => {
			const live = this.store.sourceScope.snapshot(known.project.key);
			return sources.filter(source => before.enabled(source.key) && live.current(source.key, before.generation(source.key)));
		};
		try {
			const stat = await vscode.workspace.fs.stat(uri);
			if (this.disposed || this.projects.owner(uri.fsPath) !== known) { return; }
			known.directoryErrors.delete(id);
			if (!(stat.type & vscode.FileType.Directory)) { return; }
			const version = JSON.stringify(['directory', stat.ctime, stat.mtime]);
			if (this.versions.get(id)?.version === version) { return; }
			this.versions.set(id, { version, sequence: ++this.sequence });
			this.existence.set(id, true);
			if (!sources.length) { this.projects.refresh([uri.fsPath]); return; }
			const active = activeSources();
			if (!active.length && !inputs.length) { return; }
			const pairs = this.store.applyFileChange(() => this.invalidateDirectory(known, inputs, active));
			if (this.modes?.topologyChanged(known.project.key)) { this.rescheduleAffected(pairs); return; }
			const dependents = pairs.filter(pair => !active.some(source => source.key === pair.sourceKey));
			if (dependents.length) { this.rescheduleAffected(dependents); }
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
			const active = activeSources();
			if (active.length || inputs.length) {
				this.store.applyFileChange(() => this.invalidateDirectory(known, inputs, active, failure));
			}
			log.warn('Создание каталога: ' + message);
		} finally { for (const finish of release) { finish(); } }
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.projects.dispose();
		for (const disposable of this.subscriptions) { disposable.dispose(); }
		for (const id of this.dirty.keys()) { this.clearDirty(id); }
		this.reads.clear(); this.fileWork.clear(); this.versions.clear(); this.existence.clear();
	}
}
