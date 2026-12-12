import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { inspect } from 'node:util';
import { exportedRule, fingerprint } from './ruleModule';
import type * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';
import type { ModuleBinding } from '../core/ruleRegistry';
import type { RuleDefinition } from '../core/types';
import type { CodeStyleService } from '../service';
import type { UserRuleStorage } from './userRuleStorage';

const log = logger.scope('code-style');
const nativeRequire = createRequire(__filename);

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
	execution: 'worker' | 'host';
	binding?: ModuleBinding;
}

interface ImportRule {
	ruleId: string;
	title: string;
}

export type ImportScriptResult = (ImportRule & { status: 'added' | 'updated' }) | { status: 'cancelled' };

function logFailure(operation: string, uri: vscode.Uri, error: unknown): void {
	log.error(`${operation} ${uri.toString()}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
}

export class UserRuleLoader {
	private readonly installed = new Map<string, StoredRule>();
	private restoration?: Promise<RestoreResult>;
	private disposed = false;

	constructor(private readonly storage: UserRuleStorage, private readonly service: CodeStyleService) {}

	private ensureActive(): void {
		if (this.disposed) { throw new Error('Загрузчик скриптов Code Style закрыт.'); }
		if (!isWorkspaceTrusted()) { throw new Error(WORKSPACE_TRUST_REQUIRED); }
	}

	private prepare(uri: vscode.Uri): PreparedRule {
		this.ensureActive();
		const moduleId = nativeRequire.resolve(uri.fsPath);
		try {
			const hash = fingerprint(moduleId);
			const { rule, execution } = exportedRule(nativeRequire(moduleId));
			const binding = execution === 'worker' ? { kind: 'module' as const, path: moduleId, fingerprint: hash } : undefined;
			return { uri, moduleId, rule, execution, binding };
		} catch (error) {
			delete nativeRequire.cache[moduleId];
			throw error instanceof Error ? error : new Error(inspect(error, { depth: 0, customInspect: false }));
		}
	}

	private add({ rule, binding, uri, moduleId }: PreparedRule): void {
		this.ensureActive();
		this.service.addUserRule(rule, binding);
		this.installed.set(rule.id, { uri, moduleId });
	}

	async importScript(source: vscode.Uri, confirmReplace: (rule: ImportRule) => Promise<boolean> = async () => false): Promise<ImportScriptResult> {
		let copy: vscode.Uri | undefined;
		let prepared: PreparedRule | undefined, previous: StoredRule | undefined, retired: vscode.Uri | undefined;
		let result: ImportScriptResult;
		const removeCandidate = (uri: vscode.Uri) => {
			if (prepared) { delete nativeRequire.cache[prepared.moduleId]; }
			return this.storage.removeCopy(uri);
		};
		try {
			await this.restore();
			this.ensureActive();
			if (!['.js', '.cjs'].includes(extname(source.fsPath).toLowerCase())) {
				throw new Error('Выберите файл JavaScript с расширением .js или .cjs.');
			}
			copy = await this.storage.save(source);
			prepared = this.prepare(copy);
			const { rule, binding } = prepared;
			const { id: ruleId, title } = rule;
			const existing = this.service.userRuleImportTarget(ruleId);
			if (existing?.origin === 'builtin') { throw new Error(`Нельзя заменить встроенное правило Code Style: ${ruleId}`); }
			if (!existing) {
				this.add(prepared);
				return { status: 'added', ruleId, title };
			}
			previous = this.installed.get(ruleId);
			if (await confirmReplace({ ruleId, title: existing.title })) {
				this.ensureActive();
				await this.service.updateUserRule(rule, binding, () => {
					this.ensureActive();
					if (this.installed.get(ruleId) !== previous) { throw new Error(`Правило Code Style уже изменилось: ${ruleId}`); }
					if (previous) { retired = this.storage.retire(previous.uri); }
				});
				result = { status: 'updated', ruleId, title };
			} else { result = { status: 'cancelled' }; }
		} catch (error) {
			const failures: string[] = [];
			if (retired && previous) {
				try { this.storage.restoreRetired(previous.uri, retired); }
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
			else { delete nativeRequire.cache[moduleId]; }
			if (previous) { delete nativeRequire.cache[previous.moduleId]; }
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
		for (const file of files) {
			if (this.disposed || !isWorkspaceTrusted()) { break; }
			let prepared: PreparedRule | undefined;
			try {
				prepared = this.prepare(file);
				this.add(prepared);
				result.loaded++;
			} catch (error) {
				if (prepared) { delete nativeRequire.cache[prepared.moduleId]; }
				logFailure('Восстановление скрипта', file, error);
				result.errors.push(`${file.fsPath}: ${error instanceof Error ? error.message : error}`);
			}
		}
		return result;
	}

	dispose(): void {
		this.disposed = true;
		for (const { moduleId } of this.installed.values()) {
			delete nativeRequire.cache[moduleId];
		}
		this.installed.clear();
	}
}
