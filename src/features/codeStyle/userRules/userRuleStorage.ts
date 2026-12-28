import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, linkSync, unlinkSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';

const pendingSuffix = '.pending.cjs';

export class UserRuleStorage {
	readonly directory: vscode.Uri;

	constructor(globalStorageUri: vscode.Uri) {
		// Настольный VS Code может адресовать каталог профиля через vscode-userdata.
		const location = globalStorageUri.scheme === 'vscode-userdata' ? globalStorageUri.with({ scheme: 'file' }) : globalStorageUri;
		this.directory = vscode.Uri.joinPath(location, 'code-style', 'user-rules', 'current');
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
			return entries.filter(entry => entry.isFile() && entry.name.endsWith('.cjs') && !entry.name.endsWith(pendingSuffix))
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
		const copy = vscode.Uri.joinPath(this.directory, randomUUID() + pendingSuffix);
		const handle = await fs.open(copy.fsPath, 'wx');
		try {
			await handle.writeFile(bytes).finally(() => handle.close());
			return copy;
		} catch (error) {
			try { await this.removeCopy(copy); }
			catch (cleanup) {
				throw new Error(`${error instanceof Error ? error.message : String(error)} Не удалось удалить копию ${copy.fsPath}: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`, { cause: error });
			}
			throw error;
		}
	}

	activeUri(pending: vscode.Uri): vscode.Uri {
		return pending.with({ path: pending.path.slice(0, -pendingSuffix.length) + '.cjs' });
	}

	move(from: vscode.Uri, to: vscode.Uri): void {
		// Обе копии в одном каталоге. Создание ссылки атомарно отказывает при занятом имени.
		try { linkSync(from.fsPath, to.fsPath); }
		catch (error) {
			// Каталог профиля может находиться на диске без поддержки жёстких ссылок.
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'ENOSYS') { throw error; }
			copyFileSync(from.fsPath, to.fsPath, constants.COPYFILE_EXCL);
		}
		try { unlinkSync(from.fsPath); }
		catch (error) {
			try { unlinkSync(to.fsPath); }
			catch (cleanup) {
				throw new Error(`${String(error)} Не удалось удалить копию ${to.fsPath}: ${String(cleanup)}`, { cause: error });
			}
			throw error;
		}
	}

	retire(copy: vscode.Uri): vscode.Uri {
		const retired = copy.with({ path: copy.path + '.replacing' });
		this.move(copy, retired);
		return retired;
	}

	removeCopy(copy: vscode.Uri): Promise<void> {
		return fs.unlink(copy.fsPath);
	}
}
