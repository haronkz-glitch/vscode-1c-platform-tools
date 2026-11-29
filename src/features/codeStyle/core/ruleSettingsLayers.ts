import { isDeepStrictEqual } from 'node:util';
import * as vscode from 'vscode';

export const inheritedRulesKey = 'codeStyle.rules';
export const projectRulesKey = 'codeStyle.projectRules';
const section = '1c-platform-tools';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

export function entry(record: Record<string, unknown>, key: string): unknown {
	// Configuration proxies interpret certain property accesses, including "toJSON".
	return Object.getOwnPropertyDescriptor(record, key)?.value;
}

export function members(record: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.keys(record).map(key => [key, entry(record, key)]));
}

export interface RulePatchChange {
	readonly projectKey?: string;
	readonly hadProject?: boolean;
	readonly before: unknown;
	readonly after: unknown;
}

type ScopeValue = 'globalValue' | 'workspaceValue' | 'workspaceFolderValue';

export class RuleSettingsLayer {
	readonly label: string;
	readonly initial: Record<string, unknown> | undefined;

	constructor(private readonly setting: string, private readonly scope: ScopeValue, private readonly folder?: vscode.Uri) {
		this.label = `${setting} (${scope}${folder ? ': ' + folder.fsPath : ''})`;
		this.initial = this.read();
	}

	private configuration() { return vscode.workspace.getConfiguration(section, this.folder ?? null); }

	private read(): Record<string, unknown> | undefined {
		const value = this.configuration().inspect<unknown>(this.setting)?.[this.scope];
		if (value !== undefined && !isRecord(value)) { throw new Error(`${this.label}: ожидается объект`); }
		return value;
	}

	private project(table: Record<string, unknown>, key: string): Record<string, unknown> {
		const value = entry(table, key);
		if (value !== undefined && !isRecord(value)) {
			throw new Error(`${this.label}[${key}]: ожидается объект`);
		}
		return value ?? {};
	}

	async write(id: string, changes: readonly RulePatchChange[], rollback = false): Promise<void> {
		const table = members(this.read() ?? {});
		let dirty = false;
		for (const change of changes) {
			const key = change.projectKey;
			const row = key === undefined ? table : members(this.project(table, key));
			const [previous, next] = rollback ? [change.after, change.before] : [change.before, change.after];
			const current = entry(row, id);
			if (rollback && isDeepStrictEqual(current, next)) { continue; }
			if (!isDeepStrictEqual(current, previous)) {
				if (rollback) { continue; }
				throw new Error(`Настройки правила ${id} изменились в ${this.label}${key === undefined ? '' : ' [' + key + ']'}.`);
			}
			if (next === undefined) { delete row[id]; } else { row[id] = next; }
			if (key !== undefined) {
				if (Object.keys(row).length || change.hadProject) {
					Object.defineProperty(table, key, { value: row, enumerable: true, configurable: true, writable: true });
				} else { delete table[key]; }
			}
			dirty = true;
		}
		if (dirty) {
			const targets = { globalValue: vscode.ConfigurationTarget.Global, workspaceValue: vscode.ConfigurationTarget.Workspace,
				workspaceFolderValue: vscode.ConfigurationTarget.WorkspaceFolder };
			const value = rollback && !this.initial && !Object.keys(table).length ? undefined : table;
			await this.configuration().update(this.setting, value, targets[this.scope]);
		}
		const saved = this.read() ?? {};
		for (const { projectKey, before, after } of changes) {
			const row = projectKey === undefined ? saved : this.project(saved, projectKey);
			if (!isDeepStrictEqual(entry(row, id), rollback ? before : after)) {
				const where = projectKey === undefined ? this.label : `${this.label} [${projectKey}]`;
				throw new Error(`Не удалось подтвердить ${rollback ? 'восстановление' : 'сохранение'} правила ${id} в ${where}.`);
			}
		}
	}
}
