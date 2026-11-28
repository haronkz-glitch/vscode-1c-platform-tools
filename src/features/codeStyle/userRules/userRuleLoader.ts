import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { inspect } from 'node:util';
import { isPromise } from 'node:util/types';
import type * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { isWorkspaceTrusted, WORKSPACE_TRUST_REQUIRED } from '../../../shared/workspaceTrust';
import type { RuleDefinition } from '../core/types';
import type { CodeStyleService } from '../service';
import type { UserRuleStorage } from './userRuleStorage';

const log = logger.scope('code-style');
const nativeRequire = createRequire(__filename);

interface RestoreResult {
	loaded: number;
	errors: string[];
}

function exportedRule(value: unknown): RuleDefinition {
	if (!value || typeof value !== 'object' || Array.isArray(value) || isPromise(value) ||
		!('apiVersion' in value) || value.apiVersion !== 1) {
		throw new Error('Скрипт должен экспортировать объект с apiVersion: 1 и одним правилом.');
	}
	if (!('rule' in value) || !value.rule || typeof value.rule !== 'object' || Array.isArray(value.rule)) {
		throw new Error('В экспорте скрипта ожидается объект rule.');
	}
	// Полное определение проверяет реестр при вызове addUserRule.
	return value.rule as RuleDefinition;
}

function logFailure(operation: string, uri: vscode.Uri, error: unknown): void {
	log.error(`${operation} ${uri.toString()}: ${error instanceof Error ? error.stack : error}`);
}

export class UserRuleLoader {
	private readonly installed = new Map<string, { uri: vscode.Uri; moduleId: string }>();
	private restoration?: Promise<RestoreResult>;
	private disposed = false;

	constructor(private readonly storage: UserRuleStorage, private readonly service: CodeStyleService) {}

	private ensureActive(): void {
		if (this.disposed) { throw new Error('Загрузчик скриптов Code Style закрыт.'); }
		if (!isWorkspaceTrusted()) { throw new Error(WORKSPACE_TRUST_REQUIRED); }
	}

	private register(uri: vscode.Uri): { ruleId: string; title: string } {
		this.ensureActive();
		const moduleId = nativeRequire.resolve(uri.fsPath);
		try {
			const rule = exportedRule(nativeRequire(moduleId));
			try {
				this.service.addUserRule(rule);
			} catch (error) {
				if (this.service.listRules().some(item => item.id === rule.id)) {
					throw new Error(`Правило ${rule.id} уже загружено или является встроенным. Обновление через импорт в этой версии не поддерживается.`);
				}
				throw error;
			}
			this.installed.set(rule.id, { uri, moduleId });
			return { ruleId: rule.id, title: rule.title };
		} catch (error) {
			delete nativeRequire.cache[moduleId];
			throw error instanceof Error ? error : new Error(inspect(error, { depth: 0, customInspect: false }));
		}
	}

	async importScript(source: vscode.Uri): Promise<{ ruleId: string; title: string }> {
		let copy: vscode.Uri | undefined;
		try {
			await this.restore();
			this.ensureActive();
			if (!['.js', '.cjs'].includes(extname(source.fsPath).toLowerCase())) {
				throw new Error('Выберите файл JavaScript с расширением .js или .cjs.');
			}
			copy = await this.storage.save(source);
			return this.register(copy);
		} catch (error) {
			logFailure(`Импорт скрипта${copy ? ' (копия ' + copy.fsPath + ')' : ''}`, source, error);
			if (copy) { await this.storage.removeFailedCopy(copy); }
			throw error;
		}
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
			try {
				this.register(file);
				result.loaded++;
			} catch (error) {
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
