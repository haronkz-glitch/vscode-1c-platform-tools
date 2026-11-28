import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';

const log = logger.scope('code-style');

export class UserRuleStorage {
	readonly directory: vscode.Uri;

	constructor(globalStorageUri: vscode.Uri) {
		// Настольный VS Code может адресовать каталог профиля через vscode-userdata.
		const location = globalStorageUri.scheme === 'vscode-userdata' ? globalStorageUri.with({ scheme: 'file' }) : globalStorageUri;
		this.directory = vscode.Uri.joinPath(location, 'code-style', 'user-rules');
	}

	private get directoryPath(): string {
		if (this.directory.scheme !== 'file') {
			throw new Error(`Для скриптов Code Style требуется дисковое хранилище (схема: ${this.directory.scheme}).`);
		}
		return this.directory.fsPath;
	}

	async list(): Promise<vscode.Uri[]> {
		try {
			const entries = await fs.readdir(this.directoryPath, { withFileTypes: true });
			return entries.filter(entry => entry.isFile() && entry.name.endsWith('.cjs'))
				.map(entry => entry.name).sort().map(name => vscode.Uri.joinPath(this.directory, name));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return []; }
			throw error;
		}
	}

	async save(source: vscode.Uri): Promise<vscode.Uri> {
		const directory = this.directoryPath;
		const bytes = await vscode.workspace.fs.readFile(source);
		await fs.mkdir(directory, { recursive: true });
		const copy = vscode.Uri.joinPath(this.directory, randomUUID() + '.cjs');
		const handle = await fs.open(copy.fsPath, 'wx');
		try {
			await handle.writeFile(bytes).finally(() => handle.close());
			return copy;
		} catch (error) {
			await this.removeFailedCopy(copy);
			throw error;
		}
	}

	async removeFailedCopy(copy: vscode.Uri): Promise<void> {
		try {
			await fs.unlink(copy.fsPath);
		} catch (error) {
			log.warn(`Не удалось удалить неудачную копию ${copy.fsPath}: ${error instanceof Error ? error.stack : error}`);
		}
	}
}
