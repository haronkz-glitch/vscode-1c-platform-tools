import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { inspect } from 'node:util';
import { exportedRule, fingerprint, forgetRuleModule } from './ruleModule';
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
}

interface StoredRule {
	uri: vscode.Uri;
	moduleId: string;
}

interface PreparedRule extends StoredRule {
	rule: RuleDefinition;
	hash: string;
	binding?: ModuleBinding;
}

interface ImportRule {
	ruleId: string;
	title: string;
}
type ConfirmReplace = (rule: ImportRule & { previousVersion: string; version: string }) => Promise<boolean>;

export type ImportScriptResult = (ImportRule & { status: 'added' | 'updated' }) | { status: 'cancelled' };

function logFailure(operation: string, uri: vscode.Uri, error: unknown): void {
	log.error(`${operation} ${uri.toString()}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
}

export class UserRuleLoader {
	private readonly installed = new Map<string, StoredRule>();
	private readonly conflicts = new Set<string>();
	private restoration?: Promise<RestoreResult>;
	private disposed = false;

	constructor(private readonly storage: UserRuleStorage, private readonly service: CodeStyleService) {}

	private ensureActive(): void {
		if (this.disposed) { throw new Error('Загрузчик скриптов Code Style закрыт.'); }
		if (!isWorkspaceTrusted()) { throw new Error(WORKSPACE_TRUST_REQUIRED); }
	}

	private ensureUnique(id: string): void {
		if (this.conflicts.has(id)) {
			throw new Error(`Найдено несколько копий правила Code Style: ${id}. Устраните дубликаты и перезагрузите окно.`);
		}
	}

	private prepare(file: vscode.Uri, importSource?: vscode.Uri): PreparedRule {
		this.ensureActive();
		// A shared require would retain replaced modules through its parent's children.
		const nativeRequire = createRequire(__filename);
		// Host keeps the original require.cache key even after the pending file is published.
		const moduleId = nativeRequire.resolve(file.fsPath);
		try {
			const hash = fingerprint(moduleId);
			const { rule, execution } = exportedRule(nativeRequire(moduleId), (importSource ?? file).fsPath);
			const uri = importSource ? this.storage.activeUri(file) : file;
			const binding = execution === 'worker' ? { kind: 'module' as const, path: uri.fsPath, fingerprint: hash } : undefined;
			return { uri, moduleId, rule, hash, binding };
		} catch (error) {
			forgetRuleModule(moduleId);
			throw error instanceof Error ? error : new Error(inspect(error, { depth: 0, customInspect: false }));
		}
	}

	private add({ rule, binding, uri, moduleId }: PreparedRule): void {
		this.ensureActive();
		this.service.addUserRule(rule, binding);
		this.installed.set(rule.id, { uri, moduleId });
	}

	async importScript(source: vscode.Uri, confirmReplace: ConfirmReplace = async () => false): Promise<ImportScriptResult> {
		let copy: vscode.Uri | undefined, active: vscode.Uri | undefined;
		let prepared: PreparedRule | undefined, previous: StoredRule | undefined, retired: vscode.Uri | undefined;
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
			const { rule, binding, uri, hash } = prepared;
			const publish = () => {
				if (fingerprint(pending.fsPath) !== hash) {
					throw new Error(`Скрипт изменился во время импорта: ${rule.id}`);
				}
				if (previous) { retired = this.storage.retire(previous.uri); }
				this.storage.move(pending, uri);
				active = uri;
			};
			const { id: ruleId, title } = rule;
			const existing = this.service.userRuleImportTarget(ruleId);
			if (existing?.origin === 'builtin') { throw new Error(`Нельзя заменить встроенное правило Code Style: ${ruleId}`); }
			this.ensureUnique(ruleId);
			if (!existing) {
				publish();
				this.add(prepared);
				return { status: 'added', ruleId, title };
			}
			previous = this.installed.get(ruleId);
			if (await confirmReplace({ ruleId, title: existing.title, previousVersion: existing.version, version: rule.version })) {
				this.ensureActive();
				if (this.service.userRuleImportTarget(ruleId)?.definitionRevision !== existing.definitionRevision) {
					throw new Error(`Правило Code Style уже изменилось: ${ruleId}`);
				}
				await this.service.updateUserRule(rule, binding, () => {
					this.ensureActive();
					if (this.installed.get(ruleId) !== previous) { throw new Error(`Правило Code Style уже изменилось: ${ruleId}`); }
					publish();
				});
				result = { status: 'updated', ruleId, title };
			} else { result = { status: 'cancelled' }; }
		} catch (error) {
			const failures: string[] = [];
			if (active && copy) {
				try { this.storage.move(active, copy); }
				catch (failure) {
					failures.push(`Не удалось отменить установку ${active.fsPath}: ${failure instanceof Error ? failure.message : String(failure)}`);
					copy = active;
				}
			}
			if (retired && previous) {
				try { this.storage.move(retired, previous.uri); }
				catch (failure) { failures.push(`Не удалось восстановить ${previous.uri.fsPath} из ${retired.fsPath}: ${failure instanceof Error ? failure.message : String(failure)}`); }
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
				try { await this.storage.removeCopy(retired); }
				catch (error) { logFailure('Очистка заменённого скрипта', retired, error); }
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
		const candidates: PreparedRule[] = [];
		const ids = new Set<string>();
		for (const file of files) {
			if (this.disposed || !isWorkspaceTrusted()) { break; }
			try {
				const prepared = this.prepare(file);
				const id = prepared.rule.id;
				if (ids.has(id)) { this.conflicts.add(id); }
				ids.add(id);
				candidates.push(prepared);
			} catch (error) { failed(file, error); }
		}
		for (const prepared of candidates) {
			try {
				this.ensureUnique(prepared.rule.id);
				this.add(prepared);
				result.loaded++;
			} catch (error) {
				forgetRuleModule(prepared.moduleId);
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
	}
}
