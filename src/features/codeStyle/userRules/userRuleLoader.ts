import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { inspect } from 'node:util';
import { exportedRule, fingerprint, forgetRuleModule, inactiveRuleIdentity } from './ruleModule';
import type * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';
import type { ModuleBinding } from '../core/requests/targetData';
import type { RuleDefinition } from '../contracts/rule';
import type { CodeStyleService } from '../service';
import type { UserRuleStorage } from './userRuleStorage';

const log = logger.scope('code-style');

interface RestoreResult {
	loaded: number;
	errors: string[];
	needsMigration?: boolean;
}

interface StoredRule {
	uri: vscode.Uri;
	moduleId: string;
}

interface PreparedRule extends StoredRule {
	rule: RuleDefinition;
	hash: string;
	binding: ModuleBinding;
}

interface InactiveRule {
	rule: NonNullable<ReturnType<typeof inactiveRuleIdentity>>;
	uri: vscode.Uri;
	hash: string;
}

interface ImportRule {
	ruleId: string;
	title: string;
}
type ConfirmReplace = (rule: ImportRule & { previousVersion: string; version: string; inactive?: true }) => Promise<boolean>;

export type ImportScriptResult = (ImportRule & { status: 'added' | 'updated' }) | { status: 'cancelled' };

function logFailure(operation: string, uri: vscode.Uri, error: unknown): void {
	log.error(`${operation} ${uri.toString()}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
}

export class UserRuleLoader {
	private readonly installed = new Map<string, StoredRule>();
	private readonly inactive = new Map<string, InactiveRule>();
	private readonly conflicts = new Map<string, string>();
	private restoration?: Promise<RestoreResult>;
	private disposed = false;

	constructor(private readonly storage: UserRuleStorage, private readonly service: CodeStyleService) {}

	private ensureActive(): void {
		if (this.disposed) { throw new Error('Загрузчик скриптов Code Style закрыт.'); }
		if (!isWorkspaceTrusted()) { throw new Error(WORKSPACE_TRUST_REQUIRED); }
	}

	private ensureUnique(id: string): void {
		const conflict = this.conflicts.get(id);
		if (conflict) { throw new Error(conflict); }
	}

	private prepare(file: vscode.Uri, importSource: vscode.Uri): PreparedRule;
	private prepare(file: vscode.Uri): PreparedRule | InactiveRule;
	private prepare(file: vscode.Uri, importSource?: vscode.Uri): PreparedRule | InactiveRule {
		this.ensureActive();
		// A shared require would retain replaced modules through its parent's children.
		const nativeRequire = createRequire(__filename);
		// Host keeps the original require.cache key even after the pending file is published.
		const moduleId = nativeRequire.resolve(file.fsPath);
		try {
			const hash = fingerprint(moduleId);
			const value: unknown = nativeRequire(moduleId);
			const inactive = !importSource && inactiveRuleIdentity(value);
			if (inactive) {
				forgetRuleModule(moduleId);
				return { rule: inactive, uri: file, hash };
			}
			const { rule } = exportedRule(value, (importSource ?? file).fsPath);
			const uri = importSource ? this.storage.activeUri(file) : file;
			const binding: ModuleBinding = { kind: 'module', path: uri.fsPath, fingerprint: hash };
			return { uri, moduleId, rule, hash, binding };
		} catch (error) {
			forgetRuleModule(moduleId);
			throw error instanceof Error ? error : new Error(inspect(error, { depth: 0, customInspect: false }));
		}
	}

	private add({ rule, binding, uri, moduleId }: PreparedRule): void {
		this.ensureActive();
		this.service.addUserRule(rule, binding);
		if (!this.disposed) { this.installed.set(rule.id, { uri, moduleId }); }
		else { forgetRuleModule(moduleId); }
	}

	async importScript(source: vscode.Uri, confirmReplace: ConfirmReplace = async () => false): Promise<ImportScriptResult> {
		let copy: vscode.Uri | undefined, active: vscode.Uri | undefined;
		let prepared: PreparedRule | undefined, previous: StoredRule | undefined;
		let retired: { uri: vscode.Uri; original: vscode.Uri } | undefined;
		let result: ImportScriptResult;
		const removeCandidate = (uri: vscode.Uri) => {
			if (prepared) { forgetRuleModule(prepared.moduleId); }
			return this.storage.removeCopy(uri);
		};
		try {
			await this.restore();
			this.ensureActive();
			if (!['.js', '.cjs'].includes(extname(source.fsPath).toLowerCase())) {
				throw new Error('Выберите файл JavaScript с расширением .js или .cjs.');
			}
			const pending = await this.storage.save(source);
			copy = pending;
			prepared = this.prepare(pending, source);
			const { rule, binding, uri, hash, moduleId } = prepared;
			const { id: ruleId, title } = rule;
			const existing = this.service.userRuleImportTarget(ruleId);
			if (existing?.origin === 'builtin') { throw new Error(`Нельзя заменить встроенное правило Code Style: ${ruleId}`); }
			this.ensureUnique(ruleId);
			const inactive = this.inactive.get(ruleId);
			const replaced = inactive?.rule ?? existing;
			const changed = () => new Error(`Правило Code Style уже изменилось: ${ruleId}`);
			if (existing && inactive) { throw changed(); }
			previous = existing && this.installed.get(ruleId);
			const ensureCurrent = () => {
				this.ensureActive();
				this.ensureUnique(ruleId);
				if ((existing && this.installed.get(ruleId) !== previous) || this.inactive.get(ruleId) !== inactive ||
					this.service.userRuleImportTarget(ruleId)?.definitionRevision !== existing?.definitionRevision) { throw changed(); }
			};
			const verifyFiles = () => {
				ensureCurrent();
				if (fingerprint(pending.fsPath) !== hash) {
					throw new Error(`Скрипт изменился во время импорта: ${rule.id}`);
				}
				if (inactive && fingerprint(inactive.uri.fsPath) !== inactive.hash) { throw changed(); }
			};
			const publish = () => {
				verifyFiles();
				const original = (inactive ?? previous)?.uri;
				if (original) { retired = { uri: this.storage.retire(original), original }; }
				this.storage.move(pending, uri);
				active = uri;
			};
			if (replaced && !await confirmReplace({ ruleId, title: replaced.title, previousVersion: replaced.version,
				version: rule.version, ...(inactive && { inactive: true }) })) {
				result = { status: 'cancelled' };
			} else if (inactive) {
				verifyFiles();
				await this.service.updateUserRule(rule, binding, publish, {
					settings: inactive.rule.settings!, ensureCurrent,
					installed: () => {
						this.installed.set(ruleId, { uri, moduleId });
						this.inactive.delete(ruleId);
					},
				});
				return { status: 'updated', ruleId, title };
			} else if (!existing) {
				publish();
				this.add(prepared);
				return { status: 'added', ruleId, title };
			} else {
				ensureCurrent();
				await this.service.updateUserRule(rule, binding, publish);
				result = { status: 'updated', ruleId, title };
			}
		} catch (error) {
			const failures: string[] = [];
			if (active && copy) {
				try { this.storage.move(active, copy); }
				catch (failure) {
					failures.push(`Не удалось отменить установку ${active.fsPath}: ${failure instanceof Error ? failure.message : String(failure)}`);
					copy = active;
				}
			}
			if (retired) {
				try { this.storage.move(retired.uri, retired.original); }
				catch (failure) { failures.push(`Не удалось восстановить ${retired.original.fsPath} из ${retired.uri.fsPath}: ${failure instanceof Error ? failure.message : String(failure)}`); }
			}
			if (copy) {
				try { await removeCandidate(copy); }
				catch (failure) { failures.push(`Не удалось удалить копию ${copy.fsPath}: ${failure instanceof Error ? failure.message : String(failure)}`); }
			}
			const reason = failures.length ? new Error(`${error instanceof Error ? error.message : String(error)} ${failures.join('; ')}`, { cause: error }) : error;
			logFailure(`Импорт скрипта${copy ? ' (копия ' + copy.fsPath + ')' : ''}`, source, reason);
			throw reason;
		}
		if (result.status === 'cancelled') {
			try { await removeCandidate(copy); }
			catch (error) {
				logFailure('Очистка отменённого импорта', copy, error);
				throw new Error(`Не удалось удалить копию ${copy.fsPath}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
			}
		} else {
			const { uri, moduleId } = prepared;
			if (!this.disposed) { this.installed.set(result.ruleId, { uri, moduleId }); }
			else { forgetRuleModule(moduleId); }
			if (previous) { forgetRuleModule(previous.moduleId); }
			if (retired) {
				try { await this.storage.removeCopy(retired.uri); }
				catch (error) { logFailure('Очистка заменённого скрипта', retired.uri, error); }
			}
		}
		return result;
	}

	restore(): Promise<RestoreResult> {
		if (this.disposed || !isWorkspaceTrusted()) {
			return Promise.resolve({ loaded: 0, errors: [] });
		}
		return this.restoration ??= this.restoreSaved();
	}

	private async restoreSaved(): Promise<RestoreResult> {
		let files: vscode.Uri[];
		try {
			files = await this.storage.list();
		} catch (error) {
			logFailure('Чтение каталога скриптов', this.storage.directory, error);
			throw error;
		}
		const result: RestoreResult = { loaded: 0, errors: [] };
		const failed = (file: vscode.Uri, error: unknown) => {
			logFailure('Восстановление скрипта', file, error);
			result.errors.push(`${file.fsPath}: ${error instanceof Error ? error.message : error}`);
		};
		const candidates = new Map<string, (PreparedRule | InactiveRule)[]>();
		for (const file of files) {
			if (this.disposed || !isWorkspaceTrusted()) { break; }
			try {
				const prepared = this.prepare(file);
				const id = prepared.rule.id;
				const copies = candidates.get(id);
				if (copies) { copies.push(prepared); }
				else { candidates.set(id, [prepared]); }
			} catch (error) { failed(file, error); }
		}
		for (const [id, copies] of candidates) {
			if (copies.length > 1) {
				const paths = copies.map(copy => copy.uri.fsPath).join(', ');
				const conflict = `Найдено несколько копий правила Code Style: ${id}. Оставьте одну копию и перезагрузите окно. Файлы: ${paths}`;
				if (!this.disposed) { this.conflicts.set(id, conflict); }
				for (const copy of copies) {
					if ('moduleId' in copy) { forgetRuleModule(copy.moduleId); }
					failed(copy.uri, 'moduleId' in copy || copy.rule.settings ? conflict : conflict + '. ' + copy.rule.reason);
				}
				continue;
			}
			const [prepared] = copies;
			try {
				this.ensureActive();
				if (!('binding' in prepared)) {
					if (this.service.userRuleImportTarget(id)?.origin === 'builtin') {
						throw new Error(`Нельзя заменить встроенное правило Code Style: ${id}`);
					}
					if (!prepared.rule.settings) {
						this.conflicts.set(id, `${prepared.uri.fsPath}: ${prepared.rule.reason}`);
						failed(prepared.uri, prepared.rule.reason);
						continue;
					}
					this.inactive.set(id, prepared);
					result.needsMigration = true;
					failed(prepared.uri, prepared.rule.reason);
					continue;
				}
				this.add(prepared);
				result.loaded++;
			} catch (error) {
				if ('moduleId' in prepared) { forgetRuleModule(prepared.moduleId); }
				failed(prepared.uri, error);
			}
		}
		return result;
	}

	dispose(): void {
		this.disposed = true;
		for (const { moduleId } of this.installed.values()) {
			forgetRuleModule(moduleId);
		}
		this.installed.clear();
		this.inactive.clear();
		this.conflicts.clear();
	}
}
